//! Frame numbers are on the original 24 fps grid. All ends are exclusive.
use super::*;

const NO_END: &str = "결과의 마지막 프레임을 다시 확인하세요.";
pub(super) const NO_CHOICE: &str =
    "05 검수에서 끝부분 제외 또는 확인 후 포함을 선택하고 판정을 저장하세요.";

#[derive(Deserialize)]
#[serde(tag = "choice", rename_all = "snake_case", deny_unknown_fields)]
pub enum Tail {
    Exclude {},
    Include { frame: u32, receipt: String },
    Standalone { frame: u32, receipt: String },
}

#[derive(Clone, Copy)]
pub(super) struct Bounds {
    pub common: u32,
    pub right: u32,
}

impl Bounds {
    pub fn checked(meta: &Value, hashes: &Value) -> Res<Self> {
        let left = items(&hashes["a"])?.len();
        let right = items(&hashes["b"])?.len();
        // A result without a comparison still plays in full on the original grid.
        let common = left.min(right);
        let count = if left == 0 { right } else { common };
        if !(1..=14_400).contains(&right)
            || left > 14_400
            || items(&hashes["s"])?.len() != right
            || (left == 0) != meta["preview"].is_null()
            || meta["fps"] != 24
            || hashes["fps"] != 24
            || meta["count"] != count
            || meta["left"] != left
            || meta["right"] != right
        {
            return Err(INVALID_PROOF.into());
        }
        Ok(Self {
            common: common as u32,
            right: right as u32,
        })
    }

    pub fn last_request(self, frames: &[usize], strip: bool) -> bool {
        !strip && self.right > self.common && frames == [(self.right - 1) as usize]
    }

    // Never accept an end from the caller. Bind the decision and the actual last
    // decoded frame to the same proof in the verdict file, scores and lock.
    fn range(self, meta: &Value, hashes: &Value, id: &str, include: bool) -> Res<Value> {
        let choice = if self.common == 0 {
            if !include {
                return Err(INVALID_PROOF.into());
            }
            "standalone"
        } else if self.common == self.right {
            "common"
        } else if include {
            "include"
        } else {
            "exclude"
        };
        let mut value = json!({
            "id":id, "hash":meta["hash"], "version":meta["version"], "proof":meta["proof"],
            "common":self.common, "right":self.right, "choice":choice,
            "end":if include {self.right} else {self.common}
        });
        if include {
            let last = self.right - 1;
            let hash = string(&hashes["b"][last as usize])?;
            if self.right == self.common || !digest(hash) {
                return Err(INVALID_PROOF.into());
            }
            value["last"] = json!({"frame":last,"hash":hash});
        }
        Ok(value)
    }

    pub fn decide(
        self,
        db: &Connection,
        project: &str,
        meta: &Value,
        hashes: &Value,
        tail: Option<&Tail>,
    ) -> Res<Value> {
        let include = match (self.common == 0, self.common < self.right, tail) {
            (true, _, Some(Tail::Standalone { frame, receipt }))
            | (false, true, Some(Tail::Include { frame, receipt })) => {
                if *frame != self.right - 1 || !consume(db, project, meta, receipt)? {
                    return Err(NO_END.into());
                }
                true
            }
            (true, _, _) => return Err(NO_END.into()),
            (false, false, None) | (false, true, Some(Tail::Exclude {})) => false,
            _ => return Err(NO_CHOICE.into()),
        };
        self.range(meta, hashes, &uid(), include)
    }

    pub fn approved_end(self, meta: &Value, hashes: &Value, range: Option<&Value>) -> Res<u32> {
        // 0.3/0.4 saved proofs and locks had no independent tail decision.
        let Some(value) = range else {
            if self.common == 0 {
                return Err(NO_REVIEW.into());
            }
            return Ok(self.common);
        };
        let id = string(&value["id"])?;
        let included = value["choice"] == "include" || value["choice"] == "standalone";
        if id.is_empty() || *value != self.range(meta, hashes, id, included)? {
            return Err(INVALID_PROOF.into());
        }
        Ok(if included { self.right } else { self.common })
    }
}

// The full-size, single-frame read is the only issuer. The receipt stays on
// this connection and expires on re-extraction, a new verdict or a lock change.
fn context(db: &Connection, project: &str, meta: &Value) -> Res<String> {
    let last: i64 = db.query_row(
        "SELECT coalesce(max(id),0) FROM audit_events WHERE project_id=? AND target_id=? AND event_type IN ('take_reviewed','take_locked')",
        params![project, string(&meta["id"])?], |r| r.get(0)
    ).map_err(msg)?;
    Ok(json!([
        meta["folder"],
        meta["hash"],
        meta["version"],
        meta["proof"],
        last
    ])
    .to_string())
}

pub(super) fn issue(db: &Connection, project: &str, meta: &Value) -> Res<String> {
    db.execute_batch(
        "CREATE TEMP TABLE IF NOT EXISTS review_ends(
        project TEXT, take TEXT, context TEXT, receipt TEXT, PRIMARY KEY(project,take))",
    )
    .map_err(msg)?;
    db.query_row(
        "INSERT INTO temp.review_ends VALUES(?,?,?,?)
         ON CONFLICT(project,take) DO UPDATE SET
           receipt=CASE WHEN context=excluded.context THEN receipt ELSE excluded.receipt END,
           context=excluded.context RETURNING receipt",
        params![
            project,
            string(&meta["id"])?,
            context(db, project, meta)?,
            uid()
        ],
        |r| r.get(0),
    )
    .map_err(msg)
}

fn consume(db: &Connection, project: &str, meta: &Value, receipt: &str) -> Res<bool> {
    // Removed in the verdict transaction so a failed write can be retried.
    let n = db
        .execute(
            "DELETE FROM temp.review_ends WHERE project=? AND take=? AND context=? AND receipt=?",
            params![
                project,
                string(&meta["id"])?,
                context(db, project, meta)?,
                receipt
            ],
        )
        .map_err(|_| NO_END)?;
    Ok(n == 1)
}
