//! Use the signed-in MCP client. No account material or project payload is read
//! from the client's configuration. Only readiness and explicit target binding.
use super::*;
use std::{
    io::{BufRead, BufReader},
    process::{Child, ChildStdin, Command, Stdio},
    sync::mpsc::{self, Receiver},
    thread,
};
const MCP: &str = "https://mcp.newtake.ai/mcp";
const UNAVAILABLE: &str = "공식 Newtake MCP를 연결한 뒤 다시 확인하세요.";
const AUTH: &str = "공식 클라이언트에서 Newtake 로그인 후 다시 확인하세요.";
struct Rpc {
    child: Child,
    stdin: Option<ChildStdin>,
    messages: Receiver<Value>,
    seq: u32,
    direct: bool,
    _dir: tempfile::TempDir,
}
impl Drop for Rpc {
    fn drop(&mut self) {
        self.stdin.take();
        for _ in 0..25 {
            if !matches!(self.child.try_wait(), Ok(None)) {
                return;
            }
            thread::sleep(Duration::from_millis(40))
        }
        agents::terminate(&mut self.child);
    }
}
impl Rpc {
    fn new(p: &WorkspaceProfile) -> Res<Self> {
        let local = addon_probe::executable(p, "newtake");
        let direct = local.is_some();
        let exe = local
            .or_else(|| addon_probe::executable(p, "codex"))
            .ok_or(UNAVAILABLE)?;
        let dir = tempfile::tempdir().map_err(msg)?;
        let mut c = Command::new(exe);
        if !direct {
            c.args(["app-server", "--listen", "stdio://"]);
        }
        c.env_clear()
            .env(
                "PATH",
                "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin",
            )
            .env("LANG", "en_US.UTF-8");
        for k in ["HOME", "USER", "TMPDIR"] {
            if let Some(v) = std::env::var_os(k) {
                c.env(k, v);
            }
        }
        let mut child = c
            .current_dir(dir.path())
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|_| UNAVAILABLE)?;
        let stream = child.stdout.take().ok_or(UNAVAILABLE)?;
        let (tx, messages) = mpsc::sync_channel(8);
        thread::spawn(move || {
            for line in BufReader::new(stream.take(12 * 1024 * 1024))
                .lines()
                .map_while(Result::ok)
            {
                if let Ok(msg) = serde_json::from_str::<Value>(&line) {
                    if msg.get("id").is_some() && tx.send(msg).is_err() {
                        break;
                    }
                }
            }
        });
        let stdin = child.stdin.take();
        let mut rpc = Self {
            child,
            stdin,
            messages,
            seq: 0,
            direct,
            _dir: dir,
        };
        let client = json!({"name":"yeoreum_studio","version":env!("CARGO_PKG_VERSION")});
        let args = if direct {
            json!({"protocolVersion":"2025-06-18","clientInfo":client,"capabilities":{}})
        } else {
            json!({"clientInfo":client,"capabilities":{"experimentalApi":true}})
        };
        rpc.ask("initialize", args)?;
        rpc.send(if direct {
            json!({"jsonrpc":"2.0","method":"notifications/initialized"})
        } else {
            json!({"method":"initialized","params":{}})
        })?;
        Ok(rpc)
    }
    fn send(&mut self, msg: Value) -> Res<()> {
        let input = self.stdin.as_mut().ok_or(UNAVAILABLE)?;
        writeln!(input, "{msg}")
            .and_then(|_| input.flush())
            .map_err(|_| UNAVAILABLE.into())
    }
    fn ask(&mut self, method: &str, params: Value) -> Res<Value> {
        self.seq += 1;
        let mut req = json!({"id":self.seq,"method":method,"params":params});
        if self.direct {
            req["jsonrpc"] = json!("2.0")
        }
        self.send(req)?;
        let end = Instant::now() + Duration::from_secs(30);
        loop {
            let mut v = self
                .messages
                .recv_timeout(end.saturating_duration_since(Instant::now()))
                .map_err(|_| UNAVAILABLE)?;
            if v["method"].is_string() {
                return Err("클라이언트의 수동 승인이 필요합니다.".into());
            }
            if v["id"] != self.seq {
                continue;
            }
            if v.get("error").is_some() {
                return Err(UNAVAILABLE.into());
            }
            return Ok(v["result"].take());
        }
    }
    fn catalog(&mut self, thread: Option<&str>) -> Res<Value> {
        if self.direct {
            let result = self.ask("tools/list", json!({}))?;
            let mut map = json!({});
            for t in items(&result["tools"])? {
                map[string(&t["name"])?] = t.clone()
            }
            return Ok(map);
        }
        let v = self.ask(
            "mcpServerStatus/list",
            json!({"serverName":"newtake","threadId":thread,"detail":"toolsAndAuthOnly"}),
        )?;
        let server = items(&v["data"])?
            .iter()
            .find(|v| v["name"] == "newtake")
            .ok_or(UNAVAILABLE)?;
        if server["authStatus"] == "notLoggedIn" {
            return Err(AUTH.into());
        }
        if server["httpUrl"].as_str() != Some(MCP) {
            return Err(UNAVAILABLE.into());
        }
        Ok(server["tools"].clone())
    }
    fn tool(&mut self, thread: Option<&str>, name: &str, args: Value) -> Res<Value> {
        if !matches!(name, "doctor" | "target_project") {
            return Err(DENIED.into());
        }
        let v = if self.direct {
            self.ask("tools/call", json!({"name":name,"arguments":args}))?
        } else {
            self.ask(
                "mcpServer/tool/call",
                json!({"threadId":thread,"server":"newtake","tool":name,"arguments":args}),
            )?
        };
        if v["isError"] == true {
            return Err(UNAVAILABLE.into());
        }
        let data = if v["structuredContent"].is_object() {
            v["structuredContent"].clone()
        } else {
            serde_json::from_str::<Value>(string(&v["content"][0]["text"])?)
                .map_err(|_| UNAVAILABLE)?
        };
        if data["ok"] == false
            || data["authenticated"] == false
            || data["ready"] == false
            || !data["error"].is_null()
        {
            return Err(AUTH.into());
        }
        Ok(data)
    }
}
fn binding(tools: &Value, remote: &str) -> Res<Value> {
    if remote.is_empty()
        || remote.len() > 128
        || !remote
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
    {
        return Err("Newtake 프로젝트 ID를 확인하세요.".into());
    }
    let spec = &tools["target_project"];
    let inputs = spec
        .get("inputSchema")
        .or_else(|| spec.get("input_schema"))
        .ok_or(UNAVAILABLE)?;
    let key = ["projectId", "project_id"]
        .into_iter()
        .find(|k| inputs["properties"][k]["type"] == "string")
        .ok_or(UNAVAILABLE)?;
    if inputs["required"]
        .as_array()
        .is_some_and(|v| v.iter().any(|k| k != key))
    {
        return Err(UNAVAILABLE.into());
    }
    Ok(json!({(key):remote}))
}
fn check_inner(p: &WorkspaceProfile, remote: Option<&str>) -> Res<Value> {
    let mut rpc = Rpc::new(p)?;
    let mut tools = rpc.catalog(None)?;
    if !tools["doctor"].is_object() {
        return Err(UNAVAILABLE.into());
    }
    let thread = if rpc.direct {
        None
    } else {
        let result=rpc.ask("thread/start",json!({"ephemeral":true,"approvalPolicy":"never","sandbox":"read-only","cwd":rpc._dir.path(),"persistExtendedHistory":false}))?;
        let id = string(&result["thread"]["id"])?.to_owned();
        tools = rpc.catalog(Some(&id))?;
        if !tools["doctor"].is_object() {
            return Err(UNAVAILABLE.into());
        }
        Some(id)
    };
    rpc.tool(thread.as_deref(), "doctor", json!({}))?;
    let mut bound = false;
    if let Some(id) = remote {
        let result = rpc.tool(thread.as_deref(), "target_project", binding(&tools, id)?)?;
        bound = [
            "/projectId",
            "/project_id",
            "/project/id",
            "/data/projectId",
            "/data/project/id",
        ]
        .iter()
        .any(|k| result.pointer(k).is_some_and(|v| v == id));
        if !bound {
            return Err("Newtake에서 같은 프로젝트 ID를 확인할 수 없습니다.".into());
        }
    }
    Ok(
        json!({"ready":true,"tools":tools.as_object().map(|m|m.len()),"canBind":binding(&tools,"check").is_ok(),"bound":bound}),
    )
}
pub fn check(p: &WorkspaceProfile, remote: Option<&str>) -> Res<Value> {
    match check_inner(p, remote) {
        Err(reason) if remote.is_none() => {
            Ok(json!({"ready":false,"reason":reason,"tools":0,"bound":false}))
        }
        result => result,
    }
}
#[cfg(test)]
mod tests {
    #[test]
    fn allow_only_project_id() {
        let spec = serde_json::json!({"target_project":{"inputSchema":{"properties":{"projectId":{"type":"string"}},"required":["projectId"]}}});
        assert!(super::binding(&spec, "A01").is_ok());
        assert!(super::binding(&spec, "../other").is_err());
        assert!(super::binding(&serde_json::json!({}), "A01").is_err());
    }
}
