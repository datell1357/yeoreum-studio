//! Fixed regions in the result strip. No identity inference or object tracking.
#[derive(Clone, Copy)]
pub enum Basis {
    Reference(usize),
    Motion { expected: usize, tolerance: usize },
}

#[derive(Clone, Copy, Debug)]
pub struct Event {
    pub start: usize,
    pub end: usize,
    pub frame: usize,
    pub reference: usize,
    pub score: f64,
}

pub fn valid_region([x, y, w, h]: [usize; 4]) -> bool {
    x < 100 && y < 100 && (1..=100 - x).contains(&w) && (1..=100 - y).contains(&h)
}

pub fn crop(
    rgba: &[u8],
    width: usize,
    height: usize,
    region: [usize; 4],
) -> Result<Vec<u8>, String> {
    if !(1..=144).contains(&width)
        || !(1..=144).contains(&height)
        || rgba.len() != width * height * 4
        || !valid_region(region)
    {
        return Err("검사 영역과 표본 크기를 확인하세요.".into());
    }
    let [x, y, w, h] = region;
    let left = width * x / 100;
    let right = (width * (x + w)).div_ceil(100);
    let top = height * y / 100;
    let bottom = (height * (y + h)).div_ceil(100);
    let mut rgb = Vec::with_capacity((right - left) * (bottom - top) * 3);
    for row in top..bottom {
        let offset = row * width;
        for p in rgba[(offset + left) * 4..(offset + right) * 4]
            .as_chunks::<4>()
            .0
        {
            rgb.extend_from_slice(&p[..3]);
        }
    }
    Ok(rgb)
}

// Keep just a reference and a current crop. A continuous change is one alert,
// with its strongest actual sample as the seek target. Ties keep the earlier frame.
pub fn detect(
    frames: &[usize],
    basis: Basis,
    threshold: u8,
    mut read: impl FnMut(usize) -> Result<Vec<u8>, String>,
) -> Result<(Event, Vec<Event>), String> {
    let (mut reference, targets) = match basis {
        Basis::Reference(f) => (f, frames),
        Basis::Motion { .. } => {
            let (first, rest) = frames.split_first().ok_or("검사할 표본이 없습니다.")?;
            (*first, rest)
        }
    };
    if targets.is_empty() || !(1..=100).contains(&threshold) {
        return Err("검사 범위를 늘리거나 차이 기준을 확인하세요.".into());
    }
    let mut base = read(reference)?;
    let mut peak: Option<Event> = None;
    let mut alerts: Vec<Event> = Vec::new();
    let mut continuing = false;
    for &frame in targets {
        let pixels = read(frame)?;
        if base.is_empty() || pixels.len() != base.len() {
            return Err("표본의 검사 영역 크기가 달라졌습니다.".into());
        }
        let sum: u64 = base
            .iter()
            .zip(&pixels)
            .map(|(a, b)| u64::from(a.abs_diff(*b)))
            .sum();
        let score = sum as f64 * 100.0 / (255.0 * base.len() as f64);
        let event = Event {
            start: frame,
            end: frame + 1,
            frame,
            reference,
            score,
        };
        if peak.is_none_or(|p| score > p.score) {
            peak = Some(event);
        }
        if matches!(basis, Basis::Motion { .. }) {
            reference = frame;
            base = pixels;
        } else if score >= f64::from(threshold) {
            if let Some(last) = alerts.last_mut().filter(|_| continuing) {
                if score > last.score {
                    *last = Event {
                        start: last.start,
                        ..event
                    };
                }
                last.end = frame + 1;
            } else {
                alerts.push(event);
            }
            continuing = true;
        } else {
            continuing = false;
        }
    }
    let peak = peak.ok_or("검사할 표본이 없습니다.")?;
    if let Basis::Motion {
        expected,
        tolerance,
    } = basis
    {
        if peak.score >= f64::from(threshold) && peak.frame.abs_diff(expected) > tolerance {
            alerts.push(peak);
        }
    }
    Ok((peak, alerts))
}

// Both lists are ordered and disjoint. Match once, only at an observed sample.
// A label entirely between two samples must count as a miss.
pub fn accuracy(frames: &[usize], alerts: &[Event], truth: &[[usize; 2]]) -> (usize, usize, usize) {
    let (mut hits, mut i) = (0, 0);
    for &[start, end] in truth {
        let Some(&first) = frames.get(frames.partition_point(|&f| f < start)) else {
            break;
        };
        while i < alerts.len() && alerts[i].end <= first {
            i += 1;
        }
        if i < alerts.len() && first < end && alerts[i].start < end {
            hits += 1;
            i += 1;
        }
    }
    (hits, truth.len() - hits, alerts.len() - hits)
}

#[cfg(test)]
#[path = "../../../tests/changes.rs"]
mod tests;
