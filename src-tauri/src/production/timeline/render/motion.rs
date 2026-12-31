//! Map the selected 24 fps source frames to the local output clock. Motion,
//! video fades and overlays never move the audio track or extend a cut.
use super::plan::{Clip, Motion};
use std::fmt::Write as _;

// A balanced expression keeps even a ten-minute clip below FFmpeg's expression
// depth limit. The last entry sets the EOF timestamp, also evaluated by setpts.
pub(super) fn timestamps(pts: &[u32]) -> String {
    fn append(out: &mut String, base: usize, pts: &[u32]) {
        let mid = pts.len() / 2;
        if pts.first() == pts.last() {
            write!(out, "{}", pts[0]).expect("writing to String");
        } else if pts.iter().enumerate().all(|(i, &p)| p as usize == base + i) {
            out.push('N');
        } else {
            write!(out, "if(lt(N,{}),", base + mid).expect("writing to String");
            append(out, base, &pts[..mid]);
            out.push(',');
            append(out, base + mid, &pts[mid..]);
            out.push(')');
        }
    }
    let mut out = String::new();
    if !pts.is_empty() {
        append(&mut out, 0, pts);
    }
    out
}

// Integrate the linearly interpolated speed over output-frame intervals.
// A source frame's PTS is the first output index reaching it. Equal PTS drop
// frames, gaps hold them. Pin both endpoints and round ties towards the later
// frame. Twice the trapezoid area is integral, including the constant tails.
fn speed_pts(keys: &[Motion], frames: u32) -> Vec<u32> {
    let Some((first, last)) = keys.first().zip(keys.last()) else {
        return Vec::new();
    };
    if frames <= 2 || keys.iter().all(|k| k.speed == first.speed) {
        return Vec::new();
    }
    let mut knots = Vec::with_capacity(keys.len() + 2);
    knots.push((0, first.speed));
    knots.extend(keys.iter().map(|k| (k.at, k.speed)));
    knots.push((frames - 1, last.speed));
    let area = |p: &[(u32, u32)]| u64::from(p[1].0 - p[0].0) * u64::from(p[0].1 + p[1].1);
    let total: u64 = knots.windows(2).map(area).sum();
    let mut elapsed = 0;
    let mut pts = Vec::with_capacity(frames as usize + 1);
    for p in knots.windows(2) {
        let (at, a) = p[0];
        let (next, b) = p[1];
        let span = u64::from(next - at);
        // The validated limits (14,400 frames, 400%) bound this numerator
        // below 800 * 14,400^3. A coincident endpoint has no iterations.
        for frame in at..next {
            let d = u64::from(frame - at);
            let partial = d * (u64::from(a) * (2 * span - d) + u64::from(b) * d);
            let num = (elapsed * span + partial) * u64::from(frames - 1);
            let den = total * span;
            let source = (num + den / 2) / den;
            while pts.len() <= source as usize {
                pts.push(frame);
            }
        }
        elapsed += area(p);
    }
    pts.resize(frames as usize, frames - 1);
    pts.push(frames);
    pts
}

// A sum of clamped ramps holds the first and last values outside the keys.
fn curve(keys: &[Motion], clock: &str, value: impl Fn(&Motion) -> i64) -> String {
    let mut expr = value(&keys[0]).to_string();
    for pair in keys.windows(2) {
        let delta = value(&pair[1]) - value(&pair[0]);
        if delta != 0 {
            write!(
                expr,
                "{delta:+}*clip(({clock}-{})/{},0,1)",
                pair[0].at,
                pair[1].at - pair[0].at
            )
            .expect("writing to String");
        }
    }
    expr
}

pub(super) fn retime(clip: &Clip) -> String {
    let pts = speed_pts(&clip.motion, clip.len());
    if pts.is_empty() {
        String::new()
    } else {
        format!(",setpts='{}',fps=24", timestamps(&pts))
    }
}

pub(super) fn transform(filter: &mut String, clip: &Clip, id: usize, w: u32, h: u32) {
    let keys = &clip.motion;
    let frames = clip.len();
    let alpha = clip.fade_in > 0 || clip.fade_out > 0 || keys.iter().any(|k| k.opacity != 100);
    let rotate = keys.iter().any(|k| k.rotation != 0);
    let scale = keys.iter().any(|k| k.scale != 100);
    let move_xy = keys.iter().any(|k| k.x != 0 || k.y != 0);
    if !(alpha || rotate || scale || move_xy) {
        return;
    }

    if alpha {
        // Evaluate opacity on only four pixels per frame. Scaling a constant
        // mask and merging its plane avoids evaluating an expression per pixel.
        let mut opacity = if keys.is_empty() {
            "1".into()
        } else {
            format!("({})/100", curve(keys, "N", |k| k.opacity.into()))
        };
        if clip.fade_in != 0 {
            write!(opacity, "*min(1,N/{})", clip.fade_in).expect("writing to String");
        }
        if clip.fade_out != 0 {
            write!(opacity, "*min(1,({}-N)/{})", frames - 1, clip.fade_out)
                .expect("writing to String");
        }
        write!(
            filter,
            "[opaque{id}];color=black:s=2x2:r=24,trim=end_frame={frames},format=gray,\
            geq=lum='round(255*{opacity})',scale={w}:{h}:flags=neighbor[mask{id}];\
            [opaque{id}][mask{id}]alphamerge=shortest=1,format=yuva420p"
        )
        .expect("writing to String");
    }

    // Rotate on a fixed diagonal canvas before any variable-size filter so
    // neither the corners nor the original centre are lost when zooming out.
    let clock = "round(t*24)";
    if rotate {
        let angle = curve(keys, clock, |k| k.rotation.into());
        let side = f64::from(w).hypot(f64::from(h)).ceil() as u32;
        let side = side.next_multiple_of(2);
        write!(
            filter,
            ",rotate=angle='({angle})*PI/180':ow={side}:oh={side}:c=black@0"
        )
        .expect("writing to String");
    }
    if scale {
        let zoom = curve(keys, clock, |k| k.scale.into());
        write!(
            filter,
            ",scale=w='2*round(iw*({zoom})/200)':h='2*round(ih*({zoom})/200)':eval=frame"
        )
        .expect("writing to String");
    }
    let (x, y) = if move_xy {
        (
            curve(keys, clock, |k| k.x.into()),
            curve(keys, clock, |k| k.y.into()),
        )
    } else {
        ("0".into(), "0".into())
    };
    write!(filter, "[fg{id}];color=black:s={w}x{h}:r=24,trim=end_frame={frames}[bg{id}];\
        [bg{id}][fg{id}]overlay=x='(W-w)/2+W*({x})/100':y='(H-h)/2+H*({y})/100':shortest=1,format=yuv420p")
        .expect("writing to String");
}

#[cfg(test)]
mod tests {
    use super::*;

    fn key(at: u32, speed: u32) -> Motion {
        Motion {
            at,
            speed,
            x: 0,
            y: 0,
            scale: 100,
            opacity: 100,
            rotation: 0,
        }
    }

    #[test]
    fn uniform_speed_and_single_frames_keep_original_timestamps() {
        assert!(speed_pts(&[], 1).is_empty());
        assert!(speed_pts(&[key(0, 400)], 1).is_empty());
        assert!(speed_pts(&[key(0, 25), key(1, 400)], 2).is_empty());
        assert!(speed_pts(&[key(3, 400), key(50, 400)], 52).is_empty());
    }

    #[test]
    fn speed_changes_only_the_interior_of_the_selected_range() {
        // 25 -> 175 over four intervals advances 0, 0.4375, 1.25, 2.4375, 4.
        let pts = speed_pts(&[key(0, 25), key(4, 175)], 5);
        assert_eq!(pts, [0, 2, 3, 4, 4, 5]);
        let held = speed_pts(&[key(2, 25), key(3, 175)], 6);
        assert_eq!(held, [0, 2, 3, 4, 5, 5, 6]);
    }

    #[test]
    fn midpoint_integration_agrees_with_each_retimed_frame() {
        // Independent reference for rising and falling speeds, uneven key
        // spacing, and fixed tails on both sides.
        for split in 2..19 {
            for (a, b, c) in [(400, 25, 200), (25, 400, 25), (99, 100, 101)] {
                let keys = [key(1, a), key(split, b), key(19, c)];
                let pts = speed_pts(&keys, 22);
                let mut distance = vec![0.0];
                for i in 0..21 {
                    let x = f64::from(i) + 0.5;
                    let at = f64::from(split);
                    let interpolate = |a: u32, b: u32, t: f64| {
                        f64::from(a) + (f64::from(b) - f64::from(a)) * t.clamp(0., 1.)
                    };
                    let speed = if x < at {
                        interpolate(a, b, (x - 1.) / (at - 1.))
                    } else {
                        interpolate(b, c, (x - at) / (19. - at))
                    };
                    distance.push(distance[i as usize] + speed);
                }
                for (frame, value) in distance.iter().enumerate() {
                    let source = pts.partition_point(|&t| t <= frame as u32) - 1;
                    let expected = 21. * value / distance[21];
                    assert!((source as f64 - expected).abs() <= 0.5 + 1e-9);
                }
            }
        }
    }

    #[test]
    fn speed_bounds_are_monotonic_for_short_cuts_and_the_longest_source() {
        for frames in (3..=96).chain([14400]) {
            for (a, b) in [(25, 400), (400, 25), (99, 100), (100, 101)] {
                let pts = speed_pts(&[key(0, a), key(frames - 1, b)], frames);
                assert_eq!(pts.len(), frames as usize + 1);
                assert_eq!(pts[0], 0);
                assert!(pts[1] > 0);
                assert!(pts.windows(2).all(|p| p[0] <= p[1]));
                assert!(pts[frames as usize - 1] < frames);
                assert_eq!(pts[frames as usize], frames);
            }
        }
    }
}
