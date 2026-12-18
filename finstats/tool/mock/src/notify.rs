//! `qa-mock notify`: a pretend webhook, Discord, ntfy and Gotify on one port, and a pretend mail server
//! on the next one. It records every message so a check can prove what finstats did (and did not) send,
//! and what the body looked like. Local QA only; never part of the repository.
//!   /hook            takes anything, 200
//!   /refuse          always 401, for the retry ladder
//!   /busy            429 with Retry-After: 1
//!   /slow            answers after 400 ms
//!   /moved           a redirect finstats must not follow
//!   /api/webhooks/1/qa-token   pretends to be Discord (finstats insists on the shape, not the host)
//!   /message         Gotify
//!   /                ntfy (topic in the body)
//!   /ip              a what-is-my-address service: answers PUBLIC_IP (198.51.100.200) as plain text, and records every
//!                    header and the query, because that lookup is promised to carry nothing that identifies finstats
//!   /qa/seen         what arrived, newest last; DELETE empties it (letters too, as path "smtp")
//! On PORT+1: SMTP with STARTTLS and a self-signed certificate, which is what finstats insists on before it
//! says anything, and on the same port TLS from the first byte (`smtps://`) for a client that opens with a TLS hello. A letter is recorded with its envelope and its headers, so a check can hold the subject.
//! Environment: PORT (8194).
use crate::http::{self, Body, Req, now_ms};
use bytes::Bytes;
use hyper::body::Incoming;
use hyper::{Method, Request, Response};
use serde_json::{Value, json};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::net::TcpListener;
use tokio_rustls::TlsAcceptor;
use tokio_rustls::rustls::{self, pki_types};

/// What arrived, newest last.
#[derive(Clone, Default)]
struct Sink(Arc<Mutex<Vec<Value>>>);

impl Sink {
    fn seen(&self) -> MutexGuard<'_, Vec<Value>> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Records one message and says how many there are now.
    fn record(&self, message: Value) -> usize {
        let mut seen = self.seen();
        seen.push(message);
        seen.len()
    }
}

/// The first `n` characters.
fn cut(s: &str, n: usize) -> String {
    s.chars().take(n).collect()
}

async fn handle(sink: Sink, req: Request<Incoming>) -> Response<Body> {
    let r = Req::read(req).await;
    let path = r.path();
    if path == "/qa/seen" {
        if r.method == Method::DELETE {
            sink.seen().clear();
            return http::json(200, &json!({"ok": true}));
        }
        return http::json(200, &json!({"seen": *sink.seen()}));
    }
    if path == "/ip" {
        sink.record(json!({"at": now_ms(), "path": path, "method": r.method.as_str(), "target": r.target, "headers": r.all_headers()}));
        let ip = std::env::var("PUBLIC_IP").unwrap_or_else(|_| "198.51.100.200".into());
        return http::respond(200, &[("content-type", "text/plain")], format!("{ip}\n"));
    }
    // FinStats never asks a destination for its root with a GET (every channel posts): one that does is something else on
    // this machine knocking on local ports (an editor's probe, seen with `user-agent: node`), and recorded it read as
    // FinStats contacting the sink with nothing connected.
    if r.method == Method::GET && path == "/" {
        return http::json(200, &json!({"ok": true}));
    }
    // A body that is not JSON is recorded as text, the first 500 characters of it.
    let body = r.json();
    let raw = body.is_none().then(|| cut(&r.text(), 500));
    let header = |name| r.header(name).filter(|v| !v.is_empty());
    let count = sink.record(json!({"at": now_ms(), "path": path, "method": r.method.as_str(), "auth": header("authorization"),
        "gotify": header("x-gotify-key"), "type": header("content-type"), "body": body, "raw": raw}));
    match path {
        p if p.starts_with("/refuse") => http::json(401, &json!({"error": "no"})),
        p if p.starts_with("/busy") => http::respond(429, &[("retry-after", "1")], "{}"),
        p if p.starts_with("/slow") => {
            tokio::time::sleep(Duration::from_millis(400)).await;
            http::json(200, &json!({"ok": true}))
        }
        p if p.starts_with("/moved") => http::respond(307, &[("location", "http://127.0.0.1:1/elsewhere")], Bytes::new()),
        _ => http::json(200, &json!({"ok": true, "id": count})),
    }
}

// ---------------------------------------------------------------- the pretend mail server

// A certificate nobody trusts, which is the point: finstats must refuse it unless the destination says
// otherwise, and must still never send the letter in the clear.
fn self_signed() -> TlsAcceptor {
    let key = rcgen::KeyPair::generate().expect("a key pair");
    let mut params = rcgen::CertificateParams::new(vec!["127.0.0.1".to_string()]).expect("certificate parameters");
    params.distinguished_name = rcgen::DistinguishedName::new();
    params.distinguished_name.push(rcgen::DnType::CommonName, "127.0.0.1");
    let cert = params.self_signed(&key).expect("a self-signed certificate");
    // ring is what FinStats itself is built on; this is a pretend mail server on this machine.
    #[allow(deprecated)]
    let config = rustls::ServerConfig::builder_with_provider(Arc::new(rustls::crypto::ring::default_provider()))
        .with_safe_default_protocol_versions()
        .expect("TLS versions")
        .with_no_client_auth()
        .with_single_cert(vec![cert.der().clone()], pki_types::PrivateKeyDer::Pkcs8(key.serialize_der().into()))
        .expect("a TLS configuration");
    TlsAcceptor::from(Arc::new(config))
}

trait Io: AsyncRead + AsyncWrite + Unpin + Send {}
impl<T: AsyncRead + AsyncWrite + Unpin + Send> Io for T {}

/// One connection's conversation: what it has said about itself, and the letter it is writing.
#[derive(Default)]
struct Talk {
    tls: bool,
    auth: Option<String>,
    /// MAIL FROM and the RCPT TOs since: one transaction, which RSET or a sent letter ends.
    from: Option<String>,
    to: Vec<String>,
}

enum Then {
    /// The client asked for STARTTLS: carry on over TLS on the same socket.
    StartTls(Box<dyn Io>),
    Done,
}

/// A header's value in a letter, when it is there and not empty.
fn header(letter: &str, name: &str) -> Option<String> {
    letter.split('\n').find_map(|line| {
        let (key, value) = line.split_once(": ")?;
        (key.eq_ignore_ascii_case(name) && !value.is_empty()).then(|| value.to_string())
    })
}

/// The next CRLF-ended line in `buf`, taken out of it.
fn take_line(buf: &mut Vec<u8>) -> Option<String> {
    let end = buf.windows(2).position(|w| w == b"\r\n")?;
    let line = String::from_utf8_lossy(&buf[..end]).into_owned();
    buf.drain(..end + 2);
    Some(line)
}

/// `arg` without `prefix` (in any case), trimmed.
fn after<'a>(arg: &'a str, prefix: &str) -> &'a str {
    match arg.get(..prefix.len()) {
        Some(head) if head.eq_ignore_ascii_case(prefix) => arg[prefix.len()..].trim(),
        _ => arg.trim(),
    }
}

// One conversation, in whichever socket it is being held in. Plain until STARTTLS; what the client sent
// past the STARTTLS line is dropped, as a server must (it could be an injection in the clear).
async fn speak(mut sock: Box<dyn Io>, talk: &mut Talk, sink: &Sink) -> Then {
    let mut buf = Vec::new();
    let mut letter: Option<Vec<String>> = None; // after DATA, until the lone "."
    let mut chunk = vec![0u8; 16 * 1024];
    loop {
        let n = match sock.read(&mut chunk).await {
            Ok(0) | Err(_) => return Then::Done,
            Ok(n) => n,
        };
        buf.extend_from_slice(&chunk[..n]);
        while let Some(line) = take_line(&mut buf) {
            if let Some(lines) = letter.as_mut() {
                if line != "." {
                    lines.push(if line.starts_with("..") { line[1..].to_string() } else { line }); // dot-stuffing undone
                    continue;
                }
                let text = letter.take().unwrap_or_default().join("\n");
                sink.record(json!({"at": now_ms(), "path": "smtp", "method": "MAIL", "encrypted": talk.tls, "auth": talk.auth,
                    "envelope": {"from": talk.from.take(), "to": std::mem::take(&mut talk.to)}, "subject": header(&text, "Subject"),
                    "from": header(&text, "From"), "to": header(&text, "To"), "body": null, "raw": cut(&text, 1500)}));
                let _ = sock.write_all(b"250 2.0.0 Ok: queued\r\n").await;
                continue;
            }
            let (verb, arg) = line.split_once(' ').unwrap_or((&line, ""));
            let reply: &[u8] = match verb.to_ascii_uppercase().as_str() {
                "EHLO" if talk.tls => b"250-mock\r\n250-AUTH PLAIN LOGIN\r\n250 8BITMIME\r\n",
                "EHLO" => b"250-mock\r\n250-STARTTLS\r\n250-AUTH PLAIN LOGIN\r\n250 8BITMIME\r\n",
                "HELO" => b"250 mock\r\n",
                "STARTTLS" => {
                    let _ = sock.write_all(b"220 2.0.0 Ready to start TLS\r\n").await;
                    return Then::StartTls(sock);
                }
                "AUTH" => {
                    talk.auth = Some(cut(arg, 80));
                    b"235 2.7.0 Accepted\r\n"
                }
                "MAIL" => {
                    talk.from = Some(after(arg, "FROM:").to_string());
                    talk.to.clear();
                    b"250 2.1.0 Ok\r\n"
                }
                "RCPT" => {
                    talk.to.push(after(arg, "TO:").to_string());
                    b"250 2.1.5 Ok\r\n"
                }
                "DATA" => {
                    letter = Some(Vec::new());
                    b"354 End data with <CR><LF>.<CR><LF>\r\n"
                }
                "RSET" => {
                    (talk.from, talk.to) = (None, Vec::new());
                    b"250 2.0.0 Ok\r\n"
                }
                "QUIT" => {
                    let _ = sock.write_all(b"221 2.0.0 Bye\r\n").await;
                    let _ = sock.shutdown().await;
                    return Then::Done;
                }
                _ => b"250 2.0.0 Ok\r\n",
            };
            if sock.write_all(reply).await.is_err() {
                return Then::Done;
            }
        }
    }
}

async fn mail(listener: TcpListener, sink: Sink, tls: TlsAcceptor) {
    loop {
        let Ok((sock, _)) = listener.accept().await else { continue };
        let (sink, tls) = (sink.clone(), tls.clone());
        tokio::spawn(async move {
            // `smtps://` on the same port: such a client speaks first, with a TLS hello, where an SMTP client waits for
            // the greeting. A short wait tells them apart.
            let mut first = [0u8; 1];
            let hello = matches!(tokio::time::timeout(Duration::from_millis(300), sock.peek(&mut first)).await, Ok(Ok(1)) if first[0] == 0x16);
            let mut talk = Talk::default();
            let mut io: Box<dyn Io> = if hello {
                let Ok(encrypted) = tls.accept(sock).await else { return };
                talk.tls = true;
                Box::new(encrypted)
            } else {
                Box::new(sock)
            };
            if io.write_all(b"220 mock ESMTP finstats-qa\r\n").await.is_err() {
                return;
            }
            while let Then::StartTls(plain) = speak(io, &mut talk, &sink).await {
                let Ok(encrypted) = tls.accept(plain).await else { return }; // a client that refuses the certificate: nothing to say
                talk.tls = true;
                io = Box::new(encrypted);
            }
        });
    }
}

pub async fn run() {
    let port = http::port(8194);
    let sink = Sink::default();
    let tls = self_signed();
    let web = http::bind(port).await;
    println!("mock notification sink on {port}");
    let smtp = http::bind(port + 1).await;
    println!("mock mail server on {}", port + 1);
    tokio::spawn(mail(smtp, sink.clone(), tls));
    http::serve(web, move |req| handle(sink.clone(), req)).await;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_header_is_found_in_any_case() {
        let letter = "From: finstats <a@example.com>\nsubject: Hello there\nTo: \n\nbody";
        assert_eq!(header(letter, "Subject").as_deref(), Some("Hello there"));
        assert_eq!(header(letter, "To"), None, "an empty header is no header");
        assert_eq!(header(letter, "Cc"), None);
    }

    #[test]
    fn lines_end_at_crlf_only() {
        let mut buf = b"EHLO me\r\nhalf\nline".to_vec();
        assert_eq!(take_line(&mut buf).as_deref(), Some("EHLO me"));
        assert_eq!(take_line(&mut buf), None);
        assert_eq!(buf, b"half\nline");
    }
}
