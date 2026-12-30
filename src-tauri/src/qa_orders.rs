//! Entirely local responses. No CLI, accounts, keychain or network access in this scenario.
use super::*;
use crate::{knowledge, workspace_sync::sha};
use std::{io::Write, path::Path, sync::Mutex};
const BAD: &str = "격리 응답의 범위를 확인하세요.";
static JOBS: Mutex<Vec<(String, String)>> = Mutex::new(Vec::new());
static STATE: Mutex<u8> = Mutex::new(0);

pub(super) fn fixture(value: &Value) -> Res<Value> {
    match value.as_str() {
        Some("scene") => {
            let input = knowledge::resolve(&folder().map_err(msg)?, "orders.json.input")?;
            serde_json::from_reader(knowledge::file(&input)?).map_err(msg)
        }
        Some("count") => Ok(json!(JOBS.lock().map_err(|_| BAD)?.len())),
        Some("empty" | "signed_out" | "normal" | "unknown") => {
            *STATE.lock().map_err(|_| BAD)? = match value.as_str() {
                Some("empty") => 1,
                Some("signed_out") => 2,
                Some("unknown") => 3,
                _ => 0,
            };
            Ok(Value::Null)
        }
        _ => Err(BAD.into()),
    }
}
pub fn official(args: &[&str]) -> Res<Value> {
    let state = *STATE.lock().map_err(|_| BAD)?;
    let mut jobs = JOBS.lock().map_err(|_| BAD)?;
    let option = |flag: &str| -> Res<&str> {
        args.windows(2)
            .find(|p| p[0] == flag)
            .map(|v| v[1])
            .ok_or(BAD.into())
    };
    let resource = |id: &str| format!("result-{id}");
    let node = || option("--node-id");
    let result = match args {
        ["auth", "status"] => {
            json!({"loggedIn":state!=2,"profile":"qa-local","expiresAt":"fixture"})
        }
        ["auth", "account"] => json!({"userId":1,"availableCredits":if state==1{"1.9"}else{"12"}}),
        ["version"] => json!({"edition":"public","version":"격리 시험"}),
        ["schema"] => {
            json!({"subcommands":[{"name":"auth"},{"name":"model"},{"name":"node"},{"name":"operation"}]})
        }
        ["model", "list", "--type", kind] => {
            json!({"items":[{"type":kind,"model":"local-fixture"}]})
        }
        ["node", "show", ..] => {
            let id = node()?;
            let rows = jobs
                .iter()
                .filter(|v| v.0 == id)
                .map(|j| json!({"submitId":j.1,"resourceId":resource(&j.1),"creditsAmount":2}))
                .collect::<Vec<_>>();
            let generation = json!({"model":"local-fixture","prompt":"격리 시험","ratio":"16:9","outputCount":1,"references":[],"promptParts":[]});
            json!({"draftVersion":1,"nodes":[{"node":{"nodeId":id,"type":"image","generation":generation,"resources":rows,"executionDependencyNodeIds":[],"upstreamNodeIds":[]}}]})
        }
        ["node", "quote", ..] => {
            json!({"draftVersion":1,"totalMaxCredits":2,"items":[{"nodeId":node()?,"maxCredits":2}],"consumptionSubject":"local","confirmationRequired":true,"confirmable":true})
        }
        ["node", "confirm", ..] if option("--credit-ceiling")? == "2" => {
            json!({"creditCeiling":2,"consumptionSubject":"local","creditConfirmationToken":"test-only"})
        }
        ["node", "run", ..] if option("--credit-token")? == "test-only" => {
            let id = node()?;
            let submit = option("--submit-id")?;
            if jobs.iter().any(|j| j.1 == submit)
                || jobs.len() >= 3
                || uuid::Uuid::parse_str(submit).is_err()
            {
                return Err(BAD.into());
            }
            jobs.push((id.into(), submit.into()));
            if state == 3 {
                return Err(BAD.into());
            }
            json!({"items":[{"nodeId":id,"submitId":submit,"state":"submitted"}],"consumptionSubject":"local"})
        }
        ["operation", "status", submit, ..] if jobs.iter().any(|j| &j.1 == submit) => {
            json!({"operationRef":submit,"state":"succeeded","resources":[{"resourceId":resource(submit),"state":"succeeded"}]})
        }
        ["resource", "download", id, ..] => {
            let name = &jobs.iter().find(|j| resource(&j.1) == *id).ok_or(BAD)?.0;
            let source = if name == "blank" {
                "blank.png"
            } else {
                "actual.png"
            };
            let input = knowledge::resolve(&folder().map_err(msg)?, source)?;
            let _ = knowledge::file(&input)?;
            let bytes = fs::read(input).map_err(msg)?;
            let target = Path::new(option("--output")?);
            let parent = target.parent().ok_or(BAD)?;
            if parent.parent() != Some(&env::temp_dir().canonicalize().map_err(msg)?)
                || !parent
                    .file_name()
                    .and_then(|s| s.to_str())
                    .is_some_and(|s| s.starts_with("ys-image-"))
                || target != parent.join("result")
                || parent.is_symlink()
            {
                return Err(BAD.into());
            }
            let mut file = fs::OpenOptions::new()
                .create_new(true)
                .write(true)
                .open(target)
                .map_err(msg)?;
            file.write_all(&bytes).map_err(msg)?;
            json!({"resourceId":id,"path":target,"size":bytes.len(),"sha256":sha(&bytes)})
        }
        _ => return Err(BAD.into()),
    };
    Ok(result)
}
