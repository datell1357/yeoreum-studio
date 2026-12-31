use super::*;

const GRID: &[usize] = &[0, 2, 5, 7, 10, 12, 14, 17, 19, 22];

#[test]
fn controlled_intervals_count_hits_misses_and_false_alarms_separately() {
    // Fixed before detection: one strong change, one below the threshold.
    // Frame 17 is an unlabelled distractor. Frame 19 only changes outside the ROI.
    let truth = [[5, 10], [12, 15]];
    let read = |frame| {
        let v = match frame {
            5 => 120,
            7 => 180,
            12 => 20, // Frame 14 returns to the reference before the distractor.
            17 => 255,
            _ => 0,
        };
        let other = if frame == 19 { 255 } else { 0 };
        crop(
            &[v, v, v, 255, other, other, other, 255],
            2,
            1,
            [0, 0, 50, 100],
        )
    };
    let (peak, alerts) = detect(GRID, Basis::Reference(0), 25, read).unwrap();
    assert_eq!((peak.frame, peak.score), (17, 100.0));
    assert_eq!((alerts[0].start, alerts[0].end, alerts[0].frame), (5, 8, 7));
    assert_eq!(alerts.len(), 2);
    assert_eq!(accuracy(GRID, &alerts, &truth), (1, 1, 1));
    assert_eq!(accuracy(GRID, &alerts, &[]), (0, 0, 2));
    assert_eq!(
        accuracy(GRID, &alerts, &[[5, 6], [7, 8], [17, 18]]),
        (2, 1, 0)
    );
    assert_eq!(accuracy(GRID, &alerts, &[[6, 7]]), (0, 1, 2));
    assert_eq!(accuracy(GRID, &alerts, &[[0, 22]]), (1, 0, 1));
    let (_, low) = detect(GRID, Basis::Reference(0), 5, read).unwrap();
    assert_eq!(accuracy(GRID, &low, &truth), (2, 0, 1));
}

#[test]
fn timing_uses_adjacent_samples_and_signed_offset_with_inclusive_tolerance() {
    let read = |i| Ok(vec![if i < 12 { 0 } else { 204 }; 3]);
    for (expected, tolerance, count) in [(5, 2, 1), (17, 2, 1), (10, 2, 0), (12, 0, 0)] {
        let basis = Basis::Motion {
            expected,
            tolerance,
        };
        let (peak, alerts) = detect(GRID, basis, 80, read).unwrap();
        assert_eq!((peak.reference, peak.frame, peak.score), (10, 12, 80.0));
        assert_eq!(alerts.len(), count);
        assert_eq!(accuracy(GRID, &alerts, &[[12, 13]]), (count, 1 - count, 0));
    }
    let basis = Basis::Motion {
        expected: 12,
        tolerance: 1,
    };
    let (peak, alerts) = detect(GRID, basis, 5, |_| Ok(vec![18; 3])).unwrap();
    assert_eq!(peak.score, 0.0);
    assert!(alerts.is_empty());
    assert!(detect(&[10], basis, 5, read).is_err());
}

#[test]
fn invalid_regions_or_incomplete_evidence_cannot_produce_a_report() {
    for r in [
        [0, 0, 0, 1],
        [1, 1, 100, 10],
        [0, usize::MAX, 1, 1],
        [0, 0, 1, usize::MAX],
    ] {
        assert!(crop(&[0; 4], 1, 1, r).is_err());
    }
    assert_eq!(
        crop(&[0, 1, 2, 3, 4, 5, 6, 7], 1, 2, [99, 99, 1, 1]).unwrap(),
        vec![4, 5, 6]
    );
    assert!(detect(GRID, Basis::Reference(0), 0, |_| Ok(vec![1])).is_err());
    assert!(detect(GRID, Basis::Reference(0), 5, |i| {
        if i == 12 {
            Err("누락".into())
        } else {
            Ok(vec![1])
        }
    })
    .is_err());
}
