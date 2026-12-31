//! Project-local credit limits. Only a successful reserve authorizes dispatch.
//! Uncertain submissions keep their full reservation until a confirmed charge.
use crate::Res;
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

const PLACES: usize = 6;
const SCALE: i64 = 10_i64.pow(PLACES as u32);
const AMOUNT: &str = "크레딧 금액 확인 · 소수 6자리까지 입력하세요";
const DUPLICATE: &str = "이미 예약 또는 정산한 생성 요청입니다";
const LIMIT: &str = "프로젝트 크레딧 예산을 초과합니다";
const CONFLICT: &str = "크레딧 예약과 요청 정보가 일치하지 않습니다";

// Never round a quote down. Additional zeroes from a decimal serializer are exact.
fn units(text: &str) -> Res<i64> {
    let (whole, fraction) = text.split_once('.').unwrap_or((text, ""));
    let fraction = fraction.trim_end_matches('0');
    if whole.is_empty() || text.ends_with('.') || fraction.len() > PLACES {
        return Err(AMOUNT.into());
    }
    whole
        .bytes()
        .chain(fraction.bytes())
        .chain(std::iter::repeat_n(b'0', PLACES - fraction.len()))
        .try_fold(0_i64, |n, d| {
            if !d.is_ascii_digit() {
                return None;
            }
            n.checked_mul(10)?.checked_add(i64::from(d - b'0'))
        })
        .ok_or_else(|| AMOUNT.into())
}

pub(crate) fn covers(text: &str, ceiling: u64) -> Res<bool> {
    Ok(units(text)? >= units(&ceiling.to_string())?)
}

fn decimal(n: i64) -> String {
    let (whole, fraction) = (n / SCALE, n % SCALE);
    if fraction == 0 {
        whole.to_string()
    } else {
        format!("{whole}.{fraction:0PLACES$}")
            .trim_end_matches('0')
            .to_owned()
    }
}

type Key = [u8; 32];

fn key(kind: &str, value: &str) -> Res<Key> {
    if value.is_empty() || value.trim() != value || value.chars().any(char::is_control) {
        return Err(CONFLICT.into());
    }
    Ok(Sha256::new()
        .chain_update(b"ys-credit-v1\0")
        .chain_update(kind)
        .chain_update(b"\0")
        .chain_update(value)
        .finalize()
        .into())
}

fn storage_error(_: rusqlite::Error) -> String {
    "프로젝트 크레딧 원장을 확인할 수 없습니다".into()
}

fn ledger<T>(
    db: &mut Connection,
    project: &str,
    operation: impl FnOnce(&Connection, &Key) -> Res<T>,
) -> Res<T> {
    let project = key("project", project)?;
    // Lock before checking either ID or adding the outstanding amounts. Other
    // windows and processes may use independent connections to the same file.
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(storage_error)?;
    tx.execute_batch(include_str!("../migrations/credits.sql"))
        .map_err(storage_error)?;
    let value = operation(&tx, &project)?;
    tx.commit().map_err(storage_error)?;
    Ok(value)
}

struct Budget {
    limit: Option<i64>,
    spent: i64,
    reserved: i64,
    pending: i64,
}

impl Budget {
    fn read(db: &Connection, project: &Key) -> Res<Self> {
        db.query_row(
            "SELECT (SELECT cap FROM credit_limits WHERE project_key=?1),
                    COALESCE(SUM(actual), 0),
                    COALESCE(SUM(maximum) FILTER (WHERE actual IS NULL), 0),
                    COUNT(*) FILTER (WHERE actual IS NULL)
             FROM credit_reservations WHERE project_key=?1",
            [project],
            |r| {
                Ok(Self {
                    limit: r.get(0)?,
                    spent: r.get(1)?,
                    reserved: r.get(2)?,
                    pending: r.get(3)?,
                })
            },
        )
        .map_err(storage_error)
    }

    fn used(&self) -> Res<i64> {
        self.spent
            .checked_add(self.reserved)
            .ok_or_else(|| AMOUNT.into())
    }

    fn snapshot(self) -> Res<Value> {
        let used = self.used()?;
        Ok(json!({
            "limit": self.limit.map(decimal),
            "spent": decimal(self.spent),
            "reserved": decimal(self.reserved),
            "remaining": self.limit.map(|limit| decimal((limit - used).max(0))),
            "pending": self.pending,
        }))
    }
}

pub(crate) fn view(db: &mut Connection, project: &str) -> Res<Value> {
    ledger(db, project, |db, project| {
        Budget::read(db, project)?.snapshot()
    })
}

pub(crate) fn validate_cap(db: &mut Connection, project: &str, cap: &str) -> Res<()> {
    let cap = units(cap)?;
    ledger(db, project, |db, key| {
        if cap <= Budget::read(db, key)?.used()? {
            return Err("현재 지출과 예약을 넘는 양의 한도를 정하세요.".into());
        }
        Ok(())
    })
}

pub(crate) fn set_limit(db: &mut Connection, project: &str, limit: Option<&str>) -> Res<Value> {
    let cap = limit.map(units).transpose()?;
    ledger(db, project, |db, project| {
        db.execute(
            "INSERT INTO credit_limits(project_key,cap) VALUES(?1,?2)
             ON CONFLICT(project_key) DO UPDATE SET cap=excluded.cap",
            params![project, cap],
        )
        .map_err(storage_error)?;
        Budget::read(db, project)?.snapshot()
    })
}

struct Reservation {
    request: Key,
    server: Option<Key>,
    maximum: i64,
    actual: Option<i64>,
}

// Quote and server IDs share one namespace across all projects and owners.
// A foreign match must never be treated as unregistered history.
fn lookup(db: &Connection, project: &Key, owner: &Key, id: &Key) -> Res<Option<Reservation>> {
    let row = db
        .query_row(
            "SELECT project_key=?2 AND owner_key=?3, request_key, provider_ref, maximum, actual
         FROM credit_reservations WHERE request_key=?1 OR provider_ref=?1",
            params![id, project, owner],
            |r| {
                Ok((
                    r.get::<_, bool>(0)?,
                    Reservation {
                        request: r.get(1)?,
                        server: r.get(2)?,
                        maximum: r.get(3)?,
                        actual: r.get(4)?,
                    },
                ))
            },
        )
        .optional()
        .map_err(storage_error)?;
    match row {
        None => Ok(None),
        Some((true, entry)) => Ok(Some(entry)),
        Some((false, _)) => Err(CONFLICT.into()),
    }
}

#[cfg(test)]
fn reserve(
    db: &mut Connection,
    project: &str,
    owner: &str,
    request: &str,
    maximum: &str,
) -> Res<()> {
    reserve_with(db, project, owner, request, maximum, |_| Ok(()))
}

// The receipt and the hold must survive a restart together.
pub(crate) fn reserve_with(
    db: &mut Connection,
    project: &str,
    owner: &str,
    request: &str,
    maximum: &str,
    record: impl FnOnce(&Connection) -> Res<()>,
) -> Res<()> {
    let owner = key("owner", owner)?;
    let request = key("request", request)?;
    let maximum = units(maximum)?;
    ledger(db, project, |db, project| {
        if lookup(db, project, &owner, &request)?.is_some() {
            return Err(DUPLICATE.into());
        }
        let budget = Budget::read(db, project)?;
        let used = budget.used()?;
        if budget
            .limit
            .is_some_and(|cap| maximum > (cap - used).max(0))
        {
            return Err(LIMIT.into());
        }
        used.checked_add(maximum).ok_or(AMOUNT)?;
        db.execute(
            "INSERT INTO credit_reservations(request_key,project_key,owner_key,maximum) VALUES(?1,?2,?3,?4)",
            params![request, project, owner, maximum],
        )
        .map_err(storage_error)?;
        record(db)
    })
}

pub(crate) fn dispatch_ready(
    db: &Connection,
    project: &str,
    owner: &str,
    request: &str,
    maximum: &str,
) -> Res<()> {
    let project = key("project", project)?;
    let owner = key("owner", owner)?;
    let request = key("request", request)?;
    let entry = lookup(db, &project, &owner, &request)?.ok_or(CONFLICT)?;
    if entry.request != request
        || entry.server.is_some()
        || entry.actual.is_some()
        || entry.maximum != units(maximum)?
    {
        return Err(CONFLICT.into());
    }
    if entry.maximum > 0 {
        let budget = Budget::read(db, &project)?;
        let cap = budget
            .limit
            .ok_or("설정에서 작품 크레딧 한도를 정하세요.")?;
        if budget.used()? > cap {
            return Err(LIMIT.into());
        }
    }
    Ok(())
}

pub(crate) fn unresolved(db: &Connection, project: &str, owner: &str, request: &str) -> Res<bool> {
    let request = key("request", request)?;
    let entry = lookup(
        db,
        &key("project", project)?,
        &key("owner", owner)?,
        &request,
    )?
    .ok_or(CONFLICT)?;
    if entry.request != request {
        return Err(CONFLICT.into());
    }
    Ok(entry.actual.is_none())
}

pub(crate) fn accepted(
    db: &mut Connection,
    project: &str,
    owner: &str,
    request: &str,
    server: &str,
) -> Res<()> {
    let owner = key("owner", owner)?;
    let request = key("request", request)?;
    let server = key("request", server)?;
    ledger(db, project, |db, project| {
        let entry = lookup(db, project, &owner, &request)?.ok_or(CONFLICT)?;
        if entry.request != request {
            return Err(CONFLICT.into());
        }
        if entry.server == Some(server) {
            return Ok(());
        }
        if entry.server.is_some()
            || entry.actual.is_some()
            || (request != server && lookup(db, project, &owner, &server)?.is_some())
        {
            return Err(CONFLICT.into());
        }
        db.execute(
            "UPDATE credit_reservations SET provider_ref=?1, status='accepted' WHERE request_key=?2",
            params![server, request],
        )
        .map_err(storage_error)?;
        Ok(())
    })
}

#[cfg(any(test, feature = "app-qa"))]
pub(crate) fn settle(
    db: &mut Connection,
    project: &str,
    owner: &str,
    request: &str,
    actual: &str,
) -> Res<()> {
    settle_with(db, project, owner, request, actual, |_| Ok(()))
}
pub(crate) fn settle_with(
    db: &mut Connection,
    project: &str,
    owner: &str,
    request: &str,
    actual: &str,
    record: impl FnOnce(&Connection) -> Res<()>,
) -> Res<()> {
    let owner = key("owner", owner)?;
    let id = key("request", request)?;
    ledger(db, project, |db, project| {
        let Some(entry) = lookup(db, project, &owner, &id)? else {
            return Ok(()); // Historical generation outside this ledger.
        };
        let actual = units(actual)?;
        if entry.actual == Some(actual) {
            return record(db);
        }
        if entry.actual.is_some() || actual > entry.maximum {
            return Err(CONFLICT.into());
        }
        db.execute(
            "UPDATE credit_reservations SET actual=?1, status='settled' WHERE request_key=?2",
            params![actual, entry.request],
        )
        .map_err(storage_error)?;
        record(db)
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{path::PathBuf, sync::Barrier, thread, time::Duration};

    #[test]
    fn atomic_receipt_failure_does_not_consume_or_orphan_a_hold() {
        let mut db = memory();
        set_limit(&mut db, "p", Some("4")).unwrap();
        assert!(reserve_with(&mut db, "p", "a", "quote", "3", |_| Err("failed".into())).is_err());
        assert_eq!(view(&mut db, "p").unwrap()["pending"], 0);
        reserve_with(&mut db, "p", "a", "quote", "3", |tx| {
            dispatch_ready(tx, "p", "a", "quote", "3")
        })
        .unwrap();
        assert!(unresolved(&db, "p", "a", "quote").unwrap());
        assert!(dispatch_ready(&db, "p", "b", "quote", "3").is_err());
        assert!(dispatch_ready(&db, "p", "a", "quote", "2").is_err());
        set_limit(&mut db, "p", Some("2")).unwrap();
        assert!(dispatch_ready(&db, "p", "a", "quote", "3").is_err());
        set_limit(&mut db, "p", None).unwrap();
        assert!(dispatch_ready(&db, "p", "a", "quote", "3").is_err());
        set_limit(&mut db, "p", Some("3")).unwrap();
        accepted(&mut db, "p", "a", "quote", "server").unwrap();
        assert!(dispatch_ready(&db, "p", "a", "quote", "3").is_err());
        assert!(unresolved(&db, "p", "a", "quote").unwrap());
        settle(&mut db, "p", "a", "quote", "2").unwrap();
        assert!(!unresolved(&db, "p", "a", "quote").unwrap());
        assert!(dispatch_ready(&db, "p", "a", "quote", "3").is_err());
    }
    fn memory() -> Connection {
        Connection::open_in_memory().unwrap()
    }

    #[test]
    fn exact_decimals_and_one_unit_boundary() {
        let mut db = memory();
        assert_eq!(
            view(&mut db, "p").unwrap(),
            json!({
                "limit": null, "spent": "0", "reserved": "0", "remaining": null, "pending": 0
            })
        );
        set_limit(&mut db, "p", Some("00.3000000")).unwrap();
        reserve(&mut db, "p", "a", "one", "0.1").unwrap();
        reserve(&mut db, "p", "b", "two", "0.2").unwrap();
        assert_eq!(
            reserve(&mut db, "p", "a", "three", "0.000001").unwrap_err(),
            LIMIT
        );
        settle(&mut db, "p", "a", "one", "0.099999").unwrap();
        assert_eq!(
            view(&mut db, "p").unwrap(),
            json!({
                "limit":"0.3", "spent":"0.099999", "reserved":"0.2", "remaining":"0.000001", "pending":1
            })
        );
        reserve(&mut db, "p", "a", "three", "0.000001").unwrap();
        assert_eq!(view(&mut db, "p").unwrap()["remaining"], "0");
        assert_eq!(view(&mut db, "other").unwrap()["pending"], 0);
    }

    #[test]
    fn lowering_and_removing_a_limit_keep_pending_and_spent() {
        let mut db = memory();
        reserve(&mut db, "p", "a", "first", "5").unwrap();
        reserve(&mut db, "p", "a", "second", "4").unwrap();
        settle(&mut db, "p", "a", "first", "3.5").unwrap();
        let low = set_limit(&mut db, "p", Some("2")).unwrap();
        assert_eq!(
            low,
            json!({
                "limit":"2", "spent":"3.5", "reserved":"4", "remaining":"0", "pending":1
            })
        );
        assert_eq!(reserve(&mut db, "p", "a", "next", "1").unwrap_err(), LIMIT);
        settle(&mut db, "p", "a", "second", "3").unwrap();
        let unlimited = set_limit(&mut db, "p", None).unwrap();
        assert_eq!(
            unlimited,
            json!({
                "limit":null, "spent":"6.5", "reserved":"0", "remaining":null, "pending":0
            })
        );
        reserve(&mut db, "p", "a", "next", "1").unwrap();
        assert_eq!(
            set_limit(&mut db, "p", Some("8")).unwrap()["remaining"],
            "0.5"
        );
    }

    #[test]
    fn zero_is_a_real_limit_and_a_real_settlement() {
        let mut db = memory();
        assert_eq!(set_limit(&mut db, "p", Some("0")).unwrap()["limit"], "0");
        assert!(reserve(&mut db, "p", "a", "paid", "0.01").is_err());
        reserve(&mut db, "p", "a", "free", "0").unwrap();
        assert_eq!(view(&mut db, "p").unwrap()["pending"], 1);
        accepted(&mut db, "p", "a", "free", "free").unwrap();
        assert!(accepted(&mut db, "p", "a", "free", "changed").is_err());
        settle(&mut db, "p", "a", "free", "0").unwrap();
        assert_eq!(view(&mut db, "p").unwrap()["pending"], 0);
        assert!(reserve(&mut db, "p", "a", "free", "0").is_err());
    }

    #[test]
    fn invalid_amounts_and_total_overflow_never_change_the_ledger() {
        let mut db = memory();
        let before = set_limit(&mut db, "p", Some("1")).unwrap();
        for invalid in [
            "",
            " 1",
            "1 ",
            "+1",
            "-0",
            ".1",
            "1.",
            "1.2.3",
            "1e3",
            "NaN",
            "∞",
            "0.0000001",
            "9223372036854.775808",
            "92233720368547758080",
        ] {
            assert!(set_limit(&mut db, "p", Some(invalid)).is_err());
            assert!(reserve(&mut db, "p", "a", "test", invalid).is_err());
        }
        assert_eq!(view(&mut db, "p").unwrap(), before);
        let max = "9223372036854.775807";
        set_limit(&mut db, "p", None).unwrap();
        reserve(&mut db, "p", "a", "full", max).unwrap();
        assert!(reserve(&mut db, "p", "a", "extra", "0.000001").is_err());
        settle(&mut db, "p", "a", "full", max).unwrap();
        assert!(reserve(&mut db, "p", "a", "extra", "0.000001").is_err());
        assert_eq!(view(&mut db, "p").unwrap()["spent"], max);
    }

    #[test]
    fn either_receipt_settles_once_and_uncertainty_preserves_the_hold() {
        for (first, second) in [("quote", "job"), ("job", "quote")] {
            let mut db = memory();
            reserve(&mut db, "p", "a", "quote", "2").unwrap();
            accepted(&mut db, "p", "a", "quote", "job").unwrap();
            accepted(&mut db, "p", "a", "quote", "job").unwrap();
            let pending = view(&mut db, "p").unwrap();
            for unknown in ["", "-1", "0.0000009", "2.000001"] {
                assert!(settle(&mut db, "p", "a", first, unknown).is_err());
            }
            settle(&mut db, "p", "a", "historical", "17").unwrap();
            assert!(accepted(&mut db, "p", "a", "historical", "new").is_err());
            assert_eq!(view(&mut db, "p").unwrap(), pending);
            settle(&mut db, "p", "a", first, "1.25").unwrap();
            settle(&mut db, "p", "a", second, "1.2500").unwrap();
            assert!(settle(&mut db, "p", "a", first, "1.5").is_err());
            assert_eq!(
                view(&mut db, "p").unwrap(),
                json!({
                    "limit":null, "spent":"1.25", "reserved":"0", "remaining":null, "pending":0
                })
            );
        }
    }

    #[test]
    fn foreign_bindings_rebinding_and_cross_namespace_collisions_fail_closed() {
        let mut db = memory();
        reserve(&mut db, "p", "a", "q1", "1").unwrap();
        reserve(&mut db, "p", "a", "q2", "2").unwrap();
        assert!(accepted(&mut db, "p", "a", "q1", "q2").is_err());
        accepted(&mut db, "p", "a", "q1", "job").unwrap();
        assert!(accepted(&mut db, "p", "a", "q1", "another").is_err());
        assert!(accepted(&mut db, "p", "a", "q2", "job").is_err());
        assert!(accepted(&mut db, "p", "a", "job", "alias").is_err());
        for (project, owner) in [("other", "a"), ("p", "b")] {
            assert!(accepted(&mut db, project, owner, "q1", "job").is_err());
            for id in ["q1", "job"] {
                assert!(reserve(&mut db, project, owner, id, "1").is_err());
                assert!(settle(&mut db, project, owner, id, "1").is_err());
            }
        }
        assert_eq!(view(&mut db, "p").unwrap()["reserved"], "3");
        assert_eq!(view(&mut db, "other").unwrap()["reserved"], "0");
    }

    #[test]
    fn storage_and_errors_expose_no_raw_keys() {
        let mut db = memory();
        assert!(reserve(&mut db, "p", "", "q", "1").is_err());
        assert!(reserve(&mut db, "p", "a", " q", "1").is_err());
        set_limit(&mut db, "sample-project", Some("3")).unwrap();
        reserve(
            &mut db,
            "sample-project",
            "sample-owner",
            "sample-quote",
            "1",
        )
        .unwrap();
        accepted(
            &mut db,
            "sample-project",
            "sample-owner",
            "sample-quote",
            "sample-job",
        )
        .unwrap();
        let sizes = db.query_row(
            "SELECT length(l.project_key),length(r.project_key),length(r.owner_key),length(r.request_key),length(r.provider_ref)
             FROM credit_limits l JOIN credit_reservations r ON r.project_key=l.project_key",
            [],
            |r| Ok([r.get::<_, i64>(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?]),
        ).unwrap();
        assert_eq!(sizes, [32; 5]);
        assert_eq!(
            settle(&mut db, "sample-project", "other", "sample-job", "1").unwrap_err(),
            CONFLICT
        );
    }

    struct TestFile(PathBuf);

    impl TestFile {
        fn new() -> Self {
            Self(std::env::temp_dir().join(uuid::Uuid::new_v4().to_string()))
        }

        fn open(&self) -> Connection {
            let db = Connection::open(&self.0).unwrap();
            db.busy_timeout(Duration::from_secs(5)).unwrap();
            db
        }

        fn race(&self, job: impl Fn(&mut Connection, usize) -> Res<()> + Sync) -> [Res<()>; 2] {
            let gate = Barrier::new(2);
            let run = |index| {
                let mut db = self.open();
                gate.wait();
                job(&mut db, index)
            };
            thread::scope(|scope| {
                let first = scope.spawn(|| run(0));
                let second = run(1);
                [first.join().unwrap(), second]
            })
        }
    }

    impl Drop for TestFile {
        fn drop(&mut self) {
            let _ = std::fs::remove_file(&self.0);
        }
    }

    #[test]
    fn restart_preserves_ambiguous_submissions_and_both_receipt_ids() {
        let file = TestFile::new();
        set_limit(&mut file.open(), "p", Some("1")).unwrap();
        reserve(&mut file.open(), "p", "a", "quote", "1").unwrap();
        assert!(reserve(&mut file.open(), "p", "a", "quote", "0").is_err());
        assert_eq!(view(&mut file.open(), "p").unwrap()["remaining"], "0");
        accepted(&mut file.open(), "p", "a", "quote", "job").unwrap();
        settle(&mut file.open(), "p", "a", "job", "0.4").unwrap();
        for id in ["quote", "job"] {
            assert!(reserve(&mut file.open(), "p", "a", id, "0.1").is_err());
        }
        assert_eq!(view(&mut file.open(), "p").unwrap()["remaining"], "0.6");
    }

    #[test]
    fn independent_connections_admit_one_request_and_settle_once() {
        let file = TestFile::new();
        let attempts = file.race(|db, _| reserve(db, "p", "a", "quote", "1.2"));
        assert_eq!(attempts.iter().filter(|r| r.is_ok()).count(), 1);
        assert!(attempts.contains(&Err(DUPLICATE.into())));
        accepted(&mut file.open(), "p", "a", "quote", "job").unwrap();
        let results = file.race(|db, n| settle(db, "p", "a", ["quote", "job"][n], "1.1"));
        assert_eq!(results, [Ok(()), Ok(())]);
        assert_eq!(view(&mut file.open(), "p").unwrap()["spent"], "1.1");
    }

    #[test]
    fn concurrent_different_quotes_cannot_both_spend_the_same_remaining_credit() {
        let file = TestFile::new();
        set_limit(&mut file.open(), "p", Some("1")).unwrap();
        let attempts = file.race(|db, n| reserve(db, "p", "a", ["left", "right"][n], "0.6"));
        assert_eq!(attempts.iter().filter(|r| r.is_ok()).count(), 1);
        assert!(attempts.contains(&Err(LIMIT.into())));
        assert_eq!(view(&mut file.open(), "p").unwrap()["remaining"], "0.4");
    }
}
