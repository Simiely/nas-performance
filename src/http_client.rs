// 轻量 HTTP/1.1 客户端：支持 TCP（Tools Center / Docker 只读代理）与 Unix socket（host sidecar）。
use std::io::{Read, Write};
use std::net::{TcpStream, ToSocketAddrs};
use std::path::Path;
use std::time::{Duration, Instant};

#[derive(Debug, Clone, PartialEq)]
pub enum HttpErrKind {
    Timeout,
    Dns,
    Refused,
    NotFound,
    TooLarge,
    Other,
}

#[derive(Debug, Clone)]
pub struct HttpErr {
    pub kind: HttpErrKind,
    pub message: String,
}

impl HttpErr {
    fn other(msg: impl Into<String>) -> HttpErr {
        HttpErr {
            kind: HttpErrKind::Other,
            message: msg.into(),
        }
    }
    fn timeout() -> HttpErr {
        HttpErr {
            kind: HttpErrKind::Timeout,
            message: "timeout".to_string(),
        }
    }
    fn too_large() -> HttpErr {
        HttpErr {
            kind: HttpErrKind::TooLarge,
            message: "response too large".to_string(),
        }
    }
}

#[derive(Debug, Clone)]
pub struct HttpResponse {
    pub status: u16,
    pub body: Vec<u8>,
}

struct ParsedUrl {
    host: String,
    port: u16,
    path: String,
}

fn parse_http_url(raw: &str) -> Result<ParsedUrl, HttpErr> {
    let rest = raw
        .strip_prefix("http://")
        .ok_or_else(|| HttpErr::other(format!("unsupported url: {}", raw)))?;
    let (authority, path) = match rest.find('/') {
        Some(idx) => (&rest[..idx], rest[idx..].to_string()),
        None => (rest, "/".to_string()),
    };
    let authority = match authority.rfind('@') {
        Some(idx) => &authority[idx + 1..],
        None => authority,
    };
    if authority.is_empty() {
        return Err(HttpErr::other("empty host"));
    }
    let (host, port) = if let Some(stripped) = authority.strip_prefix('[') {
        let end = stripped
            .find(']')
            .ok_or_else(|| HttpErr::other("invalid ipv6 host"))?;
        let host = stripped[..end].to_string();
        let after = &stripped[end + 1..];
        let port = if let Some(p) = after.strip_prefix(':') {
            p.parse::<u16>()
                .map_err(|_| HttpErr::other("invalid port"))?
        } else {
            80
        };
        (host, port)
    } else if let Some((h, p)) = authority.rsplit_once(':') {
        if p.chars().all(|c| c.is_ascii_digit()) && !p.is_empty() {
            (
                h.to_string(),
                p.parse::<u16>()
                    .map_err(|_| HttpErr::other("invalid port"))?,
            )
        } else {
            (authority.to_string(), 80)
        }
    } else {
        (authority.to_string(), 80)
    };
    Ok(ParsedUrl { host, port, path })
}

fn decode_chunked(raw: &[u8]) -> Vec<u8> {
    let mut out = Vec::new();
    let mut pos = 0usize;
    while pos < raw.len() {
        let line_end = match raw[pos..].windows(2).position(|w| w == b"\r\n") {
            Some(i) => pos + i,
            None => break,
        };
        let line = String::from_utf8_lossy(&raw[pos..line_end]);
        let size_str = line.split(';').next().unwrap_or("").trim();
        let size = match usize::from_str_radix(size_str, 16) {
            Ok(v) => v,
            Err(_) => break,
        };
        pos = line_end + 2;
        if size == 0 {
            break;
        }
        if pos + size > raw.len() {
            out.extend_from_slice(&raw[pos..]);
            break;
        }
        out.extend_from_slice(&raw[pos..pos + size]);
        pos += size;
        if pos + 2 <= raw.len() && &raw[pos..pos + 2] == b"\r\n" {
            pos += 2;
        }
    }
    out
}

fn parse_response_bytes(raw: Vec<u8>) -> Result<HttpResponse, HttpErr> {
    let head_end = raw
        .windows(4)
        .position(|w| w == b"\r\n\r\n")
        .ok_or_else(|| HttpErr::other("invalid http response"))?;
    let head = String::from_utf8_lossy(&raw[..head_end]);
    let mut lines = head.split("\r\n");
    let status_line = lines.next().unwrap_or("");
    let status = status_line
        .split_whitespace()
        .nth(1)
        .and_then(|s| s.parse::<u16>().ok())
        .ok_or_else(|| HttpErr::other("invalid status line"))?;
    let mut content_length: Option<usize> = None;
    let mut chunked = false;
    for line in lines {
        if let Some((k, v)) = line.split_once(':') {
            let key = k.trim().to_ascii_lowercase();
            let val = v.trim().to_ascii_lowercase();
            if key == "content-length" {
                content_length = val.parse::<usize>().ok();
            } else if key == "transfer-encoding" && val.contains("chunked") {
                chunked = true;
            }
        }
    }
    let mut body = raw[head_end + 4..].to_vec();
    if chunked {
        body = decode_chunked(&body);
    } else if let Some(len) = content_length {
        if body.len() > len {
            body.truncate(len);
        }
    }
    Ok(HttpResponse { status, body })
}

fn io_err_to_http(e: std::io::Error) -> HttpErr {
    match e.kind() {
        std::io::ErrorKind::TimedOut | std::io::ErrorKind::WouldBlock => HttpErr::timeout(),
        _ => HttpErr::other(e.to_string()),
    }
}

fn read_response_from<R: Read>(
    reader: &mut R,
    deadline: Instant,
    max_bytes: usize,
) -> Result<HttpResponse, HttpErr> {
    let mut buf: Vec<u8> = Vec::with_capacity(4096);
    let mut tmp = [0u8; 8192];
    loop {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return Err(HttpErr::timeout());
        }
        match reader.read(&mut tmp) {
            Ok(0) => break,
            Ok(n) => {
                buf.extend_from_slice(&tmp[..n]);
                if buf.len() > max_bytes {
                    return Err(HttpErr::too_large());
                }
            }
            Err(e) => return Err(io_err_to_http(e)),
        }
    }
    parse_response_bytes(buf)
}

fn set_timeouts(stream: &TcpStream, deadline: Instant) -> Result<(), HttpErr> {
    let remaining = deadline.saturating_duration_since(Instant::now());
    if remaining.is_zero() {
        return Err(HttpErr::timeout());
    }
    stream
        .set_read_timeout(Some(remaining))
        .map_err(io_err_to_http)?;
    stream
        .set_write_timeout(Some(remaining))
        .map_err(io_err_to_http)?;
    Ok(())
}

/// HTTP GET（TCP）；仅支持 http://（内网服务），带整体超时。
pub fn http_get_url(
    url: &str,
    timeout_ms: u64,
    max_bytes: usize,
) -> Result<HttpResponse, HttpErr> {
    let parsed = parse_http_url(url)?;
    let deadline = Instant::now() + Duration::from_millis(timeout_ms);
    let addrs: Vec<_> = match (parsed.host.as_str(), parsed.port).to_socket_addrs() {
        Ok(iter) => iter.collect(),
        Err(e) => {
            return Err(HttpErr {
                kind: HttpErrKind::Dns,
                message: e.to_string(),
            })
        }
    };
    if addrs.is_empty() {
        return Err(HttpErr {
            kind: HttpErrKind::Dns,
            message: "no address".to_string(),
        });
    }
    let mut last_err: Option<HttpErr> = None;
    let mut stream_opt: Option<TcpStream> = None;
    for addr in addrs {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            last_err = Some(HttpErr::timeout());
            break;
        }
        match TcpStream::connect_timeout(&addr, remaining) {
            Ok(s) => {
                stream_opt = Some(s);
                break;
            }
            Err(e) => {
                let err = match e.kind() {
                    std::io::ErrorKind::ConnectionRefused => HttpErr {
                        kind: HttpErrKind::Refused,
                        message: e.to_string(),
                    },
                    std::io::ErrorKind::TimedOut => HttpErr::timeout(),
                    _ => HttpErr::other(e.to_string()),
                };
                last_err = Some(err);
            }
        }
    }
    let mut stream = match stream_opt {
        Some(s) => s,
        None => return Err(last_err.unwrap_or_else(|| HttpErr::other("connect failed"))),
    };
    set_timeouts(&stream, deadline)?;
    let host_header = if parsed.port == 80 {
        parsed.host.clone()
    } else {
        format!("{}:{}", parsed.host, parsed.port)
    };
    let req = format!(
        "GET {} HTTP/1.1\r\nHost: {}\r\nAccept: application/json\r\nConnection: close\r\n\r\n",
        parsed.path, host_header
    );
    stream
        .write_all(req.as_bytes())
        .map_err(io_err_to_http)?;
    stream.flush().map_err(io_err_to_http)?;
    read_response_from(&mut stream, deadline, max_bytes)
}

/// Unix socket HTTP GET（host sidecar）；Windows 上返回 NotFound 以等价于采集器未连接。
#[cfg(unix)]
pub fn unix_http_get(
    socket: &Path,
    path: &str,
    timeout_ms: u64,
    max_bytes: usize,
) -> Result<HttpResponse, HttpErr> {
    use std::os::unix::net::UnixStream;
    let deadline = Instant::now() + Duration::from_millis(timeout_ms);
    let mut stream = match UnixStream::connect(socket) {
        Ok(s) => s,
        Err(e) => {
            return Err(match e.kind() {
                std::io::ErrorKind::NotFound => HttpErr {
                    kind: HttpErrKind::NotFound,
                    message: e.to_string(),
                },
                std::io::ErrorKind::ConnectionRefused => HttpErr {
                    kind: HttpErrKind::Refused,
                    message: e.to_string(),
                },
                std::io::ErrorKind::TimedOut | std::io::ErrorKind::WouldBlock => HttpErr::timeout(),
                _ => HttpErr::other(e.to_string()),
            })
        }
    };
    let remaining = deadline.saturating_duration_since(Instant::now());
    if remaining.is_zero() {
        return Err(HttpErr::timeout());
    }
    stream
        .set_read_timeout(Some(remaining))
        .map_err(io_err_to_http)?;
    stream
        .set_write_timeout(Some(remaining))
        .map_err(io_err_to_http)?;
    let req = format!(
        "GET {} HTTP/1.1\r\nHost: localhost\r\nAccept: application/json\r\nConnection: close\r\n\r\n",
        path
    );
    stream
        .write_all(req.as_bytes())
        .map_err(io_err_to_http)?;
    stream.flush().map_err(io_err_to_http)?;
    read_response_from(&mut stream, deadline, max_bytes)
}

#[cfg(not(unix))]
pub fn unix_http_get(
    _socket: &Path,
    _path: &str,
    _timeout_ms: u64,
    _max_bytes: usize,
) -> Result<HttpResponse, HttpErr> {
    Err(HttpErr {
        kind: HttpErrKind::NotFound,
        message: "unix socket unavailable on this platform".to_string(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_urls() {
        let u = parse_http_url("http://127.0.0.1:8080/api/tools").unwrap();
        assert_eq!(u.host, "127.0.0.1");
        assert_eq!(u.port, 8080);
        assert_eq!(u.path, "/api/tools");
        let u2 = parse_http_url("http://docker-proxy:2375").unwrap();
        assert_eq!(u2.host, "docker-proxy");
        assert_eq!(u2.port, 2375);
        assert_eq!(u2.path, "/");
        assert!(parse_http_url("https://example.com").is_err());
    }

    #[test]
    fn chunked_decode() {
        let raw = b"5\r\nhello\r\n6\r\n world\r\n0\r\n\r\n";
        assert_eq!(decode_chunked(raw), b"hello world");
    }

    #[test]
    fn parse_response_with_content_length() {
        let raw = b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 2\r\n\r\n{}extra";
        let r = parse_response_bytes(raw.to_vec()).unwrap();
        assert_eq!(r.status, 200);
        assert_eq!(r.body, b"{}");
    }
}
