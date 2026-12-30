//! A small HTTP server for the table UI and multiplayer rooms. Listens on 127.0.0.1
//! unless told otherwise.

use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{IpAddr, TcpListener, TcpStream};
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use crate::card::*;
use crate::game::Move;
use crate::json::{self, Value};
use crate::rooms::{random_u64, Rooms};
use crate::table::{Event, Level, Table};
use crate::wire::{events_json, move_json, state_json};

const MAX_BODY: usize = 16 * 1024;
const MAX_GAMES: usize = 32;
const MAX_CONNECTIONS: usize = 128;
/// The whole request must arrive within this, however slowly it trickles.
const REQUEST_TIME: Duration = Duration::from_secs(10);
/// A solo game untouched this long may make way for a new one.
const GAME_IDLE: Duration = Duration::from_secs(10 * 60);
const SAFETY: &str = "X-Content-Type-Options: nosniff\r\nContent-Security-Policy: default-src 'self'; img-src 'self' data:; frame-ancestors 'none'\r\n";

const ASSETS: &[(&str, &str, &str)] = &[
    ("/", "text/html; charset=utf-8", include_str!("../ui/index.html")),
    ("/style.css", "text/css; charset=utf-8", include_str!("../ui/style.css")),
    ("/app.js", "text/javascript; charset=utf-8", include_str!("../ui/app.js")),
    ("/scene.js", "text/javascript; charset=utf-8", include_str!("../ui/scene.js")),
    ("/art.js", "text/javascript; charset=utf-8", include_str!("../ui/art.js")),
    ("/sound.js", "text/javascript; charset=utf-8", include_str!("../ui/sound.js")),
    ("/layout.js", "text/javascript; charset=utf-8", include_str!("../ui/layout.js")),
    ("/room.js", "text/javascript; charset=utf-8", include_str!("../ui/room.js")),
];

struct Games {
    /// By a random id, so nobody can play another person's game; with the last use.
    tables: HashMap<u64, (Instant, Arc<Mutex<Table>>)>,
}

struct Deadline {
    stream: TcpStream,
    until: Instant,
}

impl Read for Deadline {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        let left = self.until.saturating_duration_since(Instant::now());
        if left.is_zero() {
            return Err(std::io::ErrorKind::TimedOut.into());
        }
        self.stream.set_read_timeout(Some(left))?;
        self.stream.read(buf)
    }
}

struct Shared {
    games: Mutex<Games>,
    rooms: Rooms,
    ui_dir: Option<PathBuf>,
    /// Only this computer can reach us.
    local: bool,
    open: AtomicUsize,
}

pub fn run(host: IpAddr, port: u16, ui_dir: Option<PathBuf>) -> std::io::Result<()> {
    let listener = TcpListener::bind((host, port))?;
    let port = listener.local_addr()?.port();
    if host.is_loopback() {
        println!("Барва: http://127.0.0.1:{port}");
    } else {
        println!("Барва слухає {host}:{port}. Інші гравці відкривають http://<адреса цього комп'ютера>:{port}");
    }
    let shared = Arc::new(Shared {
        games: Mutex::new(Games { tables: HashMap::new() }),
        rooms: Rooms::default(),
        ui_dir,
        local: host.is_loopback(),
        open: AtomicUsize::new(0),
    });
    for stream in listener.incoming() {
        let Ok(stream) = stream else { continue };
        if shared.open.load(Ordering::Relaxed) >= MAX_CONNECTIONS {
            continue;
        }
        shared.open.fetch_add(1, Ordering::Relaxed);
        let shared = shared.clone();
        std::thread::spawn(move || {
            // Counted down even if the request panics.
            struct Done(Arc<Shared>);
            impl Drop for Done {
                fn drop(&mut self) {
                    self.0.open.fetch_sub(1, Ordering::Relaxed);
                }
            }
            let done = Done(shared);
            let _ = serve(stream, &done.0);
        });
    }
    Ok(())
}

fn serve(stream: TcpStream, shared: &Shared) -> std::io::Result<()> {
    stream.set_write_timeout(Some(Duration::from_secs(10)))?;
    let mut reader = BufReader::new(Deadline { stream: stream.try_clone()?, until: Instant::now() + REQUEST_TIME }).take((MAX_BODY * 2) as u64);
    let mut line = String::new();
    reader.read_line(&mut line)?;
    let mut parts = line.split_whitespace();
    let (method, path) = (parts.next().unwrap_or("").to_string(), parts.next().unwrap_or("").to_string());
    let path = path.split('?').next().unwrap_or("").to_string();

    let mut length = 0usize;
    let mut host_ok = false;
    let mut json_type = false;
    loop {
        let mut header = String::new();
        if reader.read_line(&mut header)? == 0 || header.trim().is_empty() {
            break;
        }
        if let Some((k, v)) = header.split_once(':') {
            let v = v.trim();
            if k.eq_ignore_ascii_case("content-length") {
                length = v.parse().unwrap_or(0);
            } else if k.eq_ignore_ascii_case("content-type") {
                json_type = v.to_ascii_lowercase().starts_with("application/json");
            } else if k.eq_ignore_ascii_case("host") {
                // A local server refuses other names pointing at it (DNS rebinding).
                let name = v.rsplit_once(':').map_or(v, |x| x.0);
                host_ok = name == "127.0.0.1" || name == "localhost" || name == "[::1]";
            }
        }
    }
    if shared.local && !host_ok {
        return reply(stream, "403 Forbidden", "text/plain", b"forbidden");
    }

    if method == "GET" {
        let Some(&(route, mime, built_in)) = ASSETS.iter().find(|a| a.0 == path) else {
            return reply(stream, "404 Not Found", "text/plain", b"not found");
        };
        // With --ui-dir the files are read from disk on every request, for development.
        let from_disk = shared.ui_dir.as_ref().and_then(|d| {
            let name = if route == "/" { "index.html" } else { &route[1..] };
            std::fs::read(d.join(name)).ok()
        });
        return reply(stream, "200 OK", mime, from_disk.as_deref().unwrap_or(built_in.as_bytes()));
    }
    if method != "POST" || length > MAX_BODY {
        return reply(stream, "400 Bad Request", "text/plain", b"bad request");
    }
    // Another site can post to us without asking the browser first, but not with this type.
    if !json_type {
        return reply(stream, "415 Unsupported Media Type", "text/plain", b"expected JSON");
    }
    let mut body = vec![0u8; length];
    reader.read_exact(&mut body)?;
    let request = std::str::from_utf8(&body).ok().and_then(|b| json::parse(b).ok());
    let result = match request {
        Some(req) if path.starts_with("/api/room/") => shared.rooms.api(&path, &req),
        Some(req) => api(&path, &req, shared),
        None => Err("malformed request"),
    };
    match result {
        Ok(out) => reply(stream, "200 OK", "application/json", out.as_bytes()),
        Err(e) => reply(stream, "409 Conflict", "application/json", format!(r#"{{"error":"{e}"}}"#).as_bytes()),
    }
}

fn reply(mut stream: TcpStream, status: &str, mime: &str, body: &[u8]) -> std::io::Result<()> {
    write!(
        stream,
        "HTTP/1.1 {status}\r\nContent-Type: {mime}\r\nContent-Length: {}\r\nCache-Control: no-store\r\n{SAFETY}Connection: close\r\n\r\n",
        body.len()
    )?;
    stream.write_all(body)?;
    stream.flush()
}

fn api(path: &str, req: &Value, shared: &Shared) -> Result<String, &'static str> {
    let text = |k: &str| req.get(k).and_then(Value::str).unwrap_or("");
    if path == "/api/new" {
        let players = req.get("players").and_then(Value::num).unwrap_or(4.0) as usize;
        let target = req.get("target").and_then(Value::num).unwrap_or(500.0).clamp(0.0, 10_000.0) as u32;
        let seed = req.get("seed").and_then(Value::num).map(|s| s as u64).unwrap_or_else(|| {
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos() as u64)
                .unwrap_or(1)
        });
        let (mut table, events) = Table::new(players, Level::parse(text("level")), target, seed);
        if !shared.local {
            table.threads = table.threads.min(2);
        }
        // Below 2^52, so a browser keeps every digit.
        let id = random_u64() >> 12;
        let mut g = shared.games.lock().unwrap_or_else(|e| e.into_inner());
        if g.tables.len() >= MAX_GAMES {
            g.tables.retain(|_, v| v.0.elapsed() < GAME_IDLE);
            if g.tables.len() >= MAX_GAMES {
                return Err("the server is full");
            }
        }
        let out = response(id, &table, &events);
        g.tables.insert(id, (Instant::now(), Arc::new(Mutex::new(table))));
        return Ok(out);
    }

    let id = req.get("game").and_then(Value::num).ok_or("missing game")? as u64;
    let table = {
        let mut g = shared.games.lock().unwrap_or_else(|e| e.into_inner());
        let entry = g.tables.get_mut(&id).ok_or("unknown game")?;
        entry.0 = Instant::now();
        entry.1.clone()
    };
    // A panic in an earlier request must not wedge the table.
    let mut t = table.lock().unwrap_or_else(|e| e.into_inner());
    let events = match path {
        "/api/state" => Vec::new(),
        "/api/step" => t.step()?,
        "/api/next" => t.next_round()?,
        "/api/act" => match text("action") {
            "draw" => t.act(0, Move::Draw)?,
            "pass" => t.act(0, Move::Pass)?,
            "call" => t.call(0)?,
            "color" => t.name_color(0, parse_color(text("color")).ok_or("unknown colour")?)?,
            "play" => {
                let card = parse(text("card")).ok_or("unknown card")?;
                let chosen = if is_wild(card) {
                    parse_color(text("color")).ok_or("pick a colour")?
                } else {
                    color(card)
                };
                t.act(0, Move::Play { card, color: chosen })?
            }
            _ => return Err("unknown action"),
        },
        "/api/hint" => {
            let stats = t.hint()?;
            let list: Vec<String> = stats
                .iter()
                .take(6)
                .map(|s| format!(r#"{{{},"win":{:.3},"samples":{}}}"#, move_json(s.mv), s.win_rate, s.samples))
                .collect();
            return Ok(format!(r#"{{"moves":[{}]}}"#, list.join(",")));
        }
        _ => return Err("unknown endpoint"),
    };
    Ok(response(id, &t, &events))
}

fn response(id: u64, t: &Table, events: &[Event]) -> String {
    format!(r#"{{"game":{id},"events":{},"state":{}}}"#, events_json(events, t.state.np, 0), state_json(t, 0, None))
}
