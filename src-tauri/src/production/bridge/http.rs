//! A single local POST endpoint. Never accept headers, commands or paths from web pages.
use super::*;
use std::io::{BufRead, BufReader};
use std::net::TcpStream;
fn extension(s: &str) -> bool {
    s.strip_prefix("chrome-extension://")
        .is_some_and(|id| id.len() == 32 && id.bytes().all(|c| (b'a'..=b'p').contains(&c)))
}
fn parse(mut input: impl BufRead, port: u16) -> Res<(String, Message)> {
    let mut line = String::new();
    input.read_line(&mut line).map_err(msg)?;
    if line != "POST /transfer HTTP/1.1\r\n" {
        return Err(DENIED.into());
    }
    let mut values = std::collections::HashMap::new();
    let mut used = line.len();
    loop {
        line.clear();
        input.read_line(&mut line).map_err(msg)?;
        used += line.len();
        if used > 8192 || !line.ends_with("\r\n") {
            return Err(DENIED.into());
        }
        if line == "\r\n" {
            break;
        }
        let (key, val) = line.split_once(':').ok_or(DENIED)?;
        if key.is_empty()
            || !key.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
            || values
                .insert(key.to_ascii_lowercase(), val.trim().to_owned())
                .is_some()
        {
            return Err(DENIED.into());
        }
    }
    let header = |s: &str| values.get(s).map(String::as_str).unwrap_or_default();
    let origin = header("origin");
    if header("host") != format!("127.0.0.1:{port}")
        || !extension(origin)
        || header("content-type") != "application/json"
        || ["transfer-encoding", "content-encoding", "expect"]
            .iter()
            .any(|k| values.contains_key(*k))
    {
        return Err(DENIED.into());
    }
    let len = header("content-length")
        .parse::<usize>()
        .ok()
        .filter(|n| (2..=4096).contains(n))
        .ok_or(DENIED)?;
    let mut body = vec![0u8; len];
    input.read_exact(&mut body).map_err(msg)?;
    let request = serde_json::from_slice(&body).map_err(|_| DENIED)?;
    Ok((origin.into(), request))
}
pub(super) fn serve(
    mut conn: TcpStream,
    port: u16,
    handle: impl FnOnce(String, Message) -> Res<Value>,
) {
    let limit = Some(Duration::from_secs(3));
    // Darwin may inherit O_NONBLOCK from the listening socket. Large reference
    // payloads must wait for socket capacity on this dedicated thread.
    if conn.set_nonblocking(false).is_err()
        || conn.set_read_timeout(limit).is_err()
        || conn
            .set_write_timeout(Some(Duration::from_secs(8)))
            .is_err()
    {
        return;
    }
    let result = parse(BufReader::new((&mut conn).take(12_288)), port)
        .and_then(|(origin, req)| handle(origin, req));
    let (code, body) = match result {
        Ok(v) => ("200 OK", v.to_string()),
        Err(_) => ("403 Forbidden", "{}".into()),
    };
    let header=format!("HTTP/1.1 {code}\r\nContent-Type: application/json\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",body.len());
    if conn
        .write_all(header.as_bytes())
        .and_then(|_| conn.write_all(body.as_bytes()))
        .is_ok()
    {
        let _ = conn.shutdown(std::net::Shutdown::Write);
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn exact_local_endpoint_and_extension_only() {
        let from = "chrome-extension://abcdefghijklmnopabcdefghijklmnop";
        let body = r#"{"action":"pair","key":"example"}"#;
        let s=format!("POST /transfer HTTP/1.1\r\nHost: 127.0.0.1:47224\r\nOrigin: {from}\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{body}",body.len());
        assert!(parse(s.as_bytes(), 47224).is_ok());
        for bad in [
            s.replace(from, "https://example.org"),
            s.replace(from, "null"),
            s.replace("127.0.0.1", "localhost"),
            s.replace("POST", "GET"),
            s.replace("/transfer", "/other"),
            s.replace(
                "Content-Length:",
                "Transfer-Encoding: chunked\r\nContent-Length:",
            ),
            s.replace("Origin:", &format!("Origin: {from}\r\nOrigin:")),
            s.replace("application/json", "text/plain"),
        ] {
            assert!(parse(bad.as_bytes(), 47224).is_err())
        }
    }
}
