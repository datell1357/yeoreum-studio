//! Measurements on the verified result strip, independent of the director's notes.
use super::*;

pub(super) struct Grid {
    pixels: Vec<u8>,
    width: usize,
    height: usize,
}

// Each output point is the centre of a cell in a normalized 40 x 40 region.
// The same relative positions work across aspect ratios and differently sized crops.
const N: usize = 40;
const R: usize = 6;
type Pixel = [u8; 3];

impl Grid {
    pub(super) fn decode(data: &[u8]) -> Res<Self> {
        let frame = tauri::image::Image::from_bytes(data).map_err(|_| INVALID_PROOF)?;
        let width = frame.width() as usize;
        let height = frame.height() as usize;
        if !(1..=144).contains(&width)
            || !(1..=144).contains(&height)
            || frame.rgba().len() != width * height * 4
        {
            return Err(INVALID_PROOF.into());
        }
        Ok(Self {
            pixels: frame.rgba().to_vec(),
            width,
            height,
        })
    }

    fn crop(&self, [x, y, w, h]: Region) -> Vec<Pixel> {
        let at = |start, span, index, length| {
            (2 * N * start + (2 * index + 1) * span) * length / (200 * N)
        };
        (0..N * N)
            .map(|i| {
                let row = at(y, h, i / N, self.height);
                let col = at(x, w, i % N, self.width);
                let p = 4 * (row * self.width + col);
                [self.pixels[p], self.pixels[p + 1], self.pixels[p + 2]]
            })
            .collect()
    }
}

fn delta(a: Pixel, b: Pixel) -> u32 {
    u32::from(a[0].abs_diff(b[0])) + u32::from(a[1].abs_diff(b[1])) + u32::from(a[2].abs_diff(b[2]))
}

fn average(a: &[Pixel], b: &[Pixel]) -> f64 {
    let total: u32 = a.iter().zip(b).map(|(&l, &r)| delta(l, r)).sum();
    100.0 * f64::from(total) / (255 * 3 * a.len()) as f64
}

pub(super) fn color_difference(a: &Grid, left: Region, b: &Grid, right: Region) -> f64 {
    average(&a.crop(left), &b.crop(right))
}

#[derive(Clone, Copy, Serialize)]
pub(super) struct Travel {
    energy: f64,
    shift: Option<[f64; 2]>,
}

// Match the same interior pixels for every offset. A flat, ambiguous, or weak
// match supplies only change magnitude, never a fabricated direction.
pub(super) fn travel(from: &Grid, to: &Grid, region: Region) -> Res<Travel> {
    if (from.width, from.height) != (to.width, to.height) {
        return Err(INVALID_PROOF.into());
    }
    let a = from.crop(region);
    let b = to.crop(region);
    let energy = average(&a, &b);
    let cost = |x: usize, y: usize| {
        let mut sum = 0;
        for j in R..N - R {
            for i in R..N - R {
                sum += delta(a[j * N + i], b[(j + y - R) * N + i + x - R]);
            }
        }
        sum
    };
    let origin = cost(R, R);
    let mut best = origin;
    let mut shift = None;
    for y in 0..=2 * R {
        for x in 0..=2 * R {
            let residual = cost(x, y);
            if residual < best {
                best = residual;
                shift = Some([x, y].map(|v| (v as f64 - R as f64) * 100.0 / N as f64));
            } else if residual == best {
                shift = None;
            }
        }
    }
    if energy < 0.5 || best * 10 >= origin * 9 {
        shift = None;
    }
    Ok(Travel { energy, shift })
}

pub(super) fn difference(a: Travel, b: Travel) -> f64 {
    let amount = (a.energy - b.energy).abs();
    match (a.shift, b.shift) {
        (Some([x, y]), Some([u, v])) => amount.max((x - u).hypot(y - v)),
        _ => amount,
    }
}

#[test]
fn motion_uses_the_larger_difference_only_with_two_reliable_vectors() {
    let travel = |energy, shift| Travel { energy, shift };
    let left = travel(8., Some([5., 0.]));
    assert_eq!(difference(left, travel(8., Some([-5., 0.]))), 10.);
    assert_eq!(difference(left, travel(25., Some([-5., 0.]))), 17.);
    assert_eq!(difference(left, travel(6., None)), 2.);
}
