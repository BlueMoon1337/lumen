//! Lumen Remote: lets Player (github.com/BlueMoon1337/Player), on this computer or another one on
//! the local network, play a random countdown or the outro, from boxes at either end of its song
//! list, and fade out the music.
//!
//! JSON over UDP on port 57312. Player asks `{"app":"lumen-remote","v":1,"cmd":"hello"}` (to
//! everyone on the network, or to this computer) and Lumen answers with its name and what it can
//! do; `{"app":"lumen-remote","v":1,"cmd":"play","what":"random-countdown","id":"…"}` does it
//! ("outro"; "fade-music" with "seconds"), and Lumen answers whether it did. Lumen only ever
//! answers: it sends nothing by itself. Which commands there are, whether each can be done now
//! (and whether Player may: Settings ▸ Player) is told by the interface (src/remote.ts),
//! which also does them, so a new command needs only the interface.
//!
//! Pairing: Player on another computer has to be paired before Lumen plays anything for it, so
//! nobody else on the network can. Its hello carries `"player"` (its own id, not a secret) and the
//! answer says `"paired"`. `{"cmd":"pair","player":…,"device":"Jason's iMac","id":…}` makes Lumen show
//! a six-digit code on its operator screen for two minutes; the same with `"code"` gets back
//! `"token"`, a secret Player then sends with every `play`. Lumen keeps only the token's SHA-256
//! (remote-pairing.json in its settings folder), and Settings ▸ Player lists and removes Players.
//! Player on this computer (asking on 127.0.0.1, which no other computer can send from) needs no
//! pairing.

use ring::rand::{SecureRandom, SystemRandom};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::collections::HashMap;
use std::net::{IpAddr, UdpSocket};
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Manager};

pub const PORT: u16 = 57312;
const APP: &str = "lumen-remote";
/** How long a pairing code works. */
const CODE_LIFE: Duration = Duration::from_secs(120);
/** Wrong codes before the code stops working. */
const CODE_TRIES: u32 = 5;
/** After the operator closes a code (or it's mistyped too often), new requests wait this long. */
const COOL_DOWN: Duration = Duration::from_secs(60);

/// What the interface says Player can play, kept for the answers.
#[derive(Default, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    /// Settings ▸ Player ▸ "Player can play the countdown and outro, and fade the music".
    pub allowed: bool,
    /// How many countdown videos there are.
    pub countdowns: u32,
    /// The active outro's name, if there is one.
    pub outro: Option<String>,
    /// The track on the Audio layer, if any.
    #[serde(default)]
    pub music: Option<String>,
    /// Each command: None when it can be done now, else why not.
    #[serde(default)]
    pub can: HashMap<String, Option<String>>,
    /// Anything more the interface tells Player (the logo's name…), passed on as it is.
    #[serde(default)]
    pub details: serde_json::Value,
}

/// What the interface is asked to do.
#[derive(Clone, Serialize)]
struct Play {
    what: String,
    seconds: Option<f64>,
}

#[derive(Default)]
pub struct Remote {
    /// None until the interface has said (it's still starting).
    status: Mutex<Option<Status>>,
    pairing: Mutex<Pairing>,
}

#[derive(Deserialize)]
struct Request {
    app: String,
    v: u32,
    cmd: String,
    what: Option<String>,
    id: Option<String>,
    seconds: Option<f64>,
    /// The asking Player's own id (pairing).
    player: Option<String>,
    /// The asking Player's computer, as its user knows it (pairing).
    device: Option<String>,
    code: Option<String>,
    token: Option<String>,
    /// Player closed its code box: take the code down.
    #[serde(default)]
    cancel: bool,
}

// ---- Pairing ------------------------------------------------------------------------------------

/// A Player that may play here.
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PairedPlayer {
    id: String,
    name: String,
    /// The SHA-256 of its token, in hex: the token itself is never kept.
    token: String,
    /// When, in milliseconds since 1970.
    paired_at: u64,
}

/// What's saved: this Lumen's own id (so Player knows it under any name) and the paired Players.
#[derive(Default, Clone, Serialize, Deserialize)]
struct Saved {
    #[serde(default)]
    id: String,
    #[serde(default)]
    players: Vec<PairedPlayer>,
}

/// A code shown on the operator screen, waiting for Player to send it back.
struct Waiting {
    player: String,
    /// The address that asked: only it can send the code back or cancel.
    from: IpAddr,
    name: String,
    code: String,
    until: Instant,
    tries: u32,
}

#[derive(Default)]
pub struct Pairing {
    saved: Saved,
    path: Option<PathBuf>,
    waiting: Option<Waiting>,
    /// No new codes until then: the operator turned one down.
    quiet_until: Option<Instant>,
}

/// What the operator window is told: show a code, or stop showing it.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct PairPrompt {
    /// None: take the code down (paired, cancelled, or too many wrong tries).
    code: Option<String>,
    name: String,
    seconds: u64,
    /// Set when it's taken down because the Player is now paired.
    paired: bool,
}

fn random_hex(bytes: usize) -> String {
    let mut buf = vec![0u8; bytes];
    // The system's generator; it doesn't fail on the systems Lumen runs on.
    SystemRandom::new().fill(&mut buf).expect("no random numbers");
    buf.iter().map(|b| format!("{b:02x}")).collect()
}

fn hash(token: &str) -> String {
    ring::digest::digest(&ring::digest::SHA256, token.as_bytes())
        .as_ref()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64)
}

/// Player's id and computer name, kept short.
fn clean(text: &str) -> String {
    text.trim().chars().filter(|c| !c.is_control()).take(80).collect()
}

impl Pairing {
    /// Reads what was saved (or starts afresh) and makes sure this Lumen has an id. A file that
    /// can't be read is put aside (remote-pairing.unreadable.json), not written over.
    fn load(path: PathBuf) -> Self {
        let read = match std::fs::read(&path) {
            Ok(bytes) => serde_json::from_slice::<Saved>(&bytes).ok(),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Some(Saved::default()),
            Err(_) => None,
        };
        let (mut saved, path) = match read {
            Some(saved) => (saved, Some(path)),
            None => {
                let aside = path.with_extension("unreadable.json");
                // If it can't be moved aside either, nothing is saved this time.
                let kept = std::fs::rename(&path, &aside).is_ok();
                (Saved::default(), kept.then_some(path))
            }
        };
        let fresh = saved.id.is_empty();
        if fresh {
            saved.id = random_hex(8);
        }
        let pairing = Pairing {
            saved,
            path,
            waiting: None,
            quiet_until: None,
        };
        if fresh {
            let _ = pairing.save();
        }
        pairing
    }

    fn save(&self) -> Result<(), String> {
        let Some(path) = &self.path else { return Ok(()) };
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
        }
        let part = path.with_extension("json.part");
        let json = serde_json::to_vec_pretty(&self.saved).map_err(|e| e.to_string())?;
        std::fs::write(&part, json)
            .and_then(|_| std::fs::rename(&part, path))
            .map_err(|e| format!("Couldn’t save the paired Players: {e}"))
    }

    fn knows(&self, player: &str) -> bool {
        !player.is_empty() && self.saved.players.iter().any(|p| p.id == player)
    }

    fn authorized(&self, token: &str) -> bool {
        if token.is_empty() {
            return false;
        }
        let h = hash(token);
        self.saved.players.iter().any(|p| p.token == h)
    }

    /// Player asks to pair: a code to show (the same one again if it asks twice), or why not.
    fn request(&mut self, player: &str, name: &str, from: IpAddr, now: Instant) -> Result<PairPrompt, String> {
        if player.is_empty() {
            return Err("Player didn’t say who it is; it may need updating.".into());
        }
        if self.waiting.as_ref().is_some_and(|w| now >= w.until) {
            self.waiting = None;
        }
        if self.waiting.is_none() && self.quiet_until.is_some_and(|t| now < t) {
            return Err("Lumen turned pairing down just now. Try again in a minute.".into());
        }
        if let Some(w) = &self.waiting {
            if w.player != player || w.from != from {
                return Err(format!(
                    "Lumen is pairing with “{}” right now. Try again in a minute, or cancel it in Lumen.",
                    w.name
                ));
            }
        } else {
            let mut n = [0u8; 4];
            SystemRandom::new().fill(&mut n).expect("no random numbers");
            self.waiting = Some(Waiting {
                player: player.into(),
                from,
                name: name.into(),
                code: format!("{:06}", u32::from_le_bytes(n) % 1_000_000),
                until: now + CODE_LIFE,
                tries: 0,
            });
        }
        let w = self.waiting.as_ref().unwrap();
        Ok(PairPrompt {
            code: Some(w.code.clone()),
            name: w.name.clone(),
            seconds: w.until.saturating_duration_since(now).as_secs(),
            paired: false,
        })
    }

    /// Player sends the code back: its token, or why not.
    fn confirm(&mut self, player: &str, code: &str, from: IpAddr, now: Instant) -> Result<String, Refused> {
        let refused = |why: &str, gone: bool, retry: bool| Refused {
            why: why.into(),
            gone,
            retry,
        };
        let Some(w) = self
            .waiting
            .as_mut()
            .filter(|w| w.player == player && w.from == from && now < w.until)
        else {
            return Err(refused(
                "That code isn’t waiting in Lumen any more. Ask for a new one.",
                false,
                false,
            ));
        };
        let typed: String = code.chars().filter(|c| c.is_ascii_digit()).collect();
        if typed != w.code {
            w.tries += 1;
            if w.tries >= CODE_TRIES {
                self.waiting = None;
                self.quiet_until = Some(now + COOL_DOWN);
                return Err(refused(
                    "That’s not the code, and it has stopped working. Ask for a new one.",
                    true,
                    false,
                ));
            }
            let left = CODE_TRIES - w.tries;
            let why = format!(
                "That’s not the code Lumen shows. {left} more tr{}.",
                if left == 1 { "y" } else { "ies" }
            );
            return Err(refused(&why, false, true));
        }
        let name = w.name.clone();
        self.waiting = None;
        let token = random_hex(32);
        let before = self.saved.players.clone();
        self.saved.players.retain(|p| p.id != player);
        self.saved.players.push(PairedPlayer {
            id: player.into(),
            name,
            token: hash(&token),
            paired_at: now_ms(),
        });
        // Not saved, not paired: Player is told so, and Lumen doesn't count it as paired either.
        if let Err(e) = self.save() {
            self.saved.players = before;
            return Err(refused(&e, true, false));
        }
        Ok(token)
    }

    /// Forgets a Player. If that can't be saved it stays paired, as Settings ▸ Player goes on showing it.
    fn unpair(&mut self, id: &str) -> Result<(), String> {
        let before = self.saved.players.clone();
        self.saved.players.retain(|p| p.id != id);
        if let Err(e) = self.save() {
            self.saved.players = before;
            return Err(e);
        }
        Ok(())
    }

    /// Player closed its code box; true if it was showing.
    fn cancel(&mut self, player: &str, from: IpAddr) -> bool {
        let mine = self.waiting.as_ref().is_some_and(|w| w.player == player && w.from == from);
        if mine {
            self.waiting = None;
        }
        mine
    }
}

/// Why a code didn't pair.
#[derive(Debug)]
struct Refused {
    why: String,
    /// The code has stopped working: take it down.
    gone: bool,
    /// Player can ask for the code again (it was mistyped).
    retry: bool,
}

/// The interface tells what can be played, whenever that changes.
#[tauri::command]
pub fn remote_status(remote: tauri::State<'_, Remote>, status: Status) {
    if let Ok(mut s) = remote.status.lock() {
        *s = Some(status);
    }
}

/// A paired Player, for Settings ▸ Player.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlayerInfo {
    id: String,
    name: String,
    paired_at: u64,
}

/// The Players that may play here.
#[tauri::command]
pub fn remote_players(remote: tauri::State<'_, Remote>) -> Result<Vec<PlayerInfo>, String> {
    let pairing = remote.pairing.lock().map_err(|e| e.to_string())?;
    Ok(pairing
        .saved
        .players
        .iter()
        .map(|p| PlayerInfo {
            id: p.id.clone(),
            name: p.name.clone(),
            paired_at: p.paired_at,
        })
        .collect())
}

/// Forgets a Player: it has to be paired again to play anything.
#[tauri::command]
pub fn remote_unpair(remote: tauri::State<'_, Remote>, id: String) -> Result<(), String> {
    let mut pairing = remote.pairing.lock().map_err(|e| e.to_string())?;
    pairing.unpair(&id)
}

/// The operator closed the code: it stops working.
#[tauri::command]
pub fn remote_cancel_pairing(remote: tauri::State<'_, Remote>) {
    if let Ok(mut pairing) = remote.pairing.lock() {
        if pairing.waiting.take().is_some() {
            pairing.quiet_until = Some(Instant::now() + COOL_DOWN);
        }
    }
}

/// This computer's name, as the user knows it ("Jason's MacBook Pro").
fn computer_name() -> String {
    #[cfg(target_os = "macos")]
    if let Some(name) = std::process::Command::new("scutil")
        .args(["--get", "ComputerName"])
        .output()
        .ok()
        .map(|out| String::from_utf8_lossy(&out.stdout).trim().to_string())
        .filter(|name| !name.is_empty())
    {
        return name;
    }
    if let Some(name) = std::env::var("COMPUTERNAME").ok().filter(|name| !name.is_empty()) {
        return name;
    }
    std::fs::read_to_string("/etc/hostname")
        .map(|s| s.trim().to_string())
        .ok()
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "Lumen".into())
}

/// Why `what` can't be done now, if it can't.
fn refusal(status: Option<&Status>, what: &str) -> Option<String> {
    let Some(s) = status else {
        return Some("Lumen is still starting.".into());
    };
    if !s.allowed {
        return Some("Lumen is set not to let Player play anything (Lumen's Settings ▸ Player).".into());
    }
    let unknown = || Some("Lumen doesn't know that command; it may need updating.".to_string());
    if s.can.is_empty() {
        // An interface from before the command list (1.0.17's, after Go Back): what it could do then.
        return match what {
            "random-countdown" if s.countdowns == 0 => Some("Lumen has no countdown videos (Media ▸ Countdowns).".into()),
            "outro" if s.outro.is_none() => Some("Lumen has no outro (Media ▸ Outro).".into()),
            "random-countdown" | "outro" => None,
            _ => unknown(),
        };
    }
    match s.can.get(what) {
        None => unknown(),
        Some(why) => why.clone(),
    }
}

/// Answers one request from `from`; None for anything that isn't one.
fn answer(app: &AppHandle, packet: &[u8], name: &str, from: IpAddr) -> Option<serde_json::Value> {
    // On this computer: no other computer can send from the loopback address.
    let local = from.is_loopback();
    let req: Request = serde_json::from_slice(packet).ok()?;
    if req.app != APP || req.v != 1 {
        return None;
    }
    let remote = app.state::<Remote>();
    let status = remote.status.lock().ok()?.clone();
    let player = clean(req.player.as_deref().unwrap_or_default());
    let (lumen, known) = {
        let pairing = remote.pairing.lock().ok()?;
        (pairing.saved.id.clone(), pairing.knows(&player))
    };
    match req.cmd.as_str() {
        "hello" => Some(json!({
            "app": APP, "v": 1, "type": "hello",
            "name": name,
            "id": lumen,
            "pairing": true,
            "paired": local || known,
            "version": app.package_info().version.to_string(),
            "ready": status.is_some(),
            "allowed": status.as_ref().is_some_and(|s| s.allowed),
            "countdowns": status.as_ref().map_or(0, |s| s.countdowns),
            "outro": status.as_ref().and_then(|s| s.outro.clone()),
            "music": status.as_ref().and_then(|s| s.music.clone()),
            "can": status.as_ref().map(|s| s.can.clone()).unwrap_or_default(),
            "details": status.as_ref().map(|s| s.details.clone()).unwrap_or_default(),
        })),
        "play" => {
            let what = req.what.unwrap_or_default();
            let paired = local || remote.pairing.lock().ok()?.authorized(req.token.as_deref().unwrap_or_default());
            if !paired {
                return Some(json!({
                    "app": APP, "v": 1, "type": "played", "id": req.id, "what": what, "ok": false, "pair": true,
                    "message": format!("Player isn’t paired with Lumen on “{name}”. Pair it in Player’s Settings ▸ Connections ▸ Lumen (update Player if it isn’t there)."),
                }));
            }
            let refused = refusal(status.as_ref(), &what);
            if refused.is_none() {
                let play = Play {
                    what: what.clone(),
                    seconds: req.seconds,
                };
                let _ = app.emit_to("main", "remote-play", &play);
            }
            Some(json!({ "app": APP, "v": 1, "type": "played", "id": req.id, "what": what, "ok": refused.is_none(), "message": refused }))
        }
        "pair" => {
            let mut pairing = remote.pairing.lock().ok()?;
            // `askCode`: Player asks its user for the code (again).
            let reply = |ok: bool, message: Option<String>, token: Option<String>, ask_code: bool| json!({ "app": APP, "v": 1, "type": "pair", "id": req.id, "lumen": lumen, "ok": ok, "message": message, "token": token, "askCode": ask_code });
            let now = Instant::now();
            if req.cancel {
                let shown = pairing.waiting.as_ref().map(|w| w.name.clone()).unwrap_or_default();
                if pairing.cancel(&player, from) {
                    let done = PairPrompt {
                        code: None,
                        name: shown,
                        seconds: 0,
                        paired: false,
                    };
                    let _ = app.emit_to("main", "remote-pair", &done);
                }
                return Some(reply(false, None, None, false));
            }
            // Player turned off in Settings ▸ Player: nothing to pair for, so don't show a code.
            if let Some(why) = match status.as_ref() {
                None => Some("Lumen is still starting.".to_string()),
                Some(s) if !s.allowed => refusal(Some(s), ""),
                Some(_) => None,
            } {
                return Some(reply(false, Some(why), None, false));
            }
            match req.code.as_deref() {
                None => match pairing.request(&player, &clean(req.device.as_deref().unwrap_or("Player")), from, now) {
                    Ok(prompt) => {
                        let _ = app.emit_to("main", "remote-pair", &prompt);
                        Some(reply(false, Some(format!("Type the code Lumen shows on “{name}”.")), None, true))
                    }
                    Err(why) => Some(reply(false, Some(why), None, false)),
                },
                Some(code) => {
                    let shown = pairing.waiting.as_ref().map(|w| w.name.clone()).unwrap_or_default();
                    match pairing.confirm(&player, code, from, now) {
                        Ok(token) => {
                            let done = PairPrompt {
                                code: None,
                                name: shown,
                                seconds: 0,
                                paired: true,
                            };
                            let _ = app.emit_to("main", "remote-pair", &done);
                            Some(reply(true, None, Some(token), false))
                        }
                        Err(refused) => {
                            if refused.gone {
                                let done = PairPrompt {
                                    code: None,
                                    name: shown,
                                    seconds: 0,
                                    paired: false,
                                };
                                let _ = app.emit_to("main", "remote-pair", &done);
                            }
                            Some(reply(false, Some(refused.why), None, refused.retry))
                        }
                    }
                }
            }
        }
        _ => None,
    }
}

/// Starts listening for Player (once, at launch). If the port is taken, Lumen goes on without it.
pub fn start(app: AppHandle) {
    if let Ok(dir) = app.path().app_config_dir() {
        if let Ok(mut pairing) = app.state::<Remote>().pairing.lock() {
            *pairing = Pairing::load(dir.join("remote-pairing.json"));
        }
    }
    std::thread::spawn(move || {
        let socket = match UdpSocket::bind(("0.0.0.0", PORT)) {
            Ok(s) => s,
            Err(e) => {
                eprintln!("Lumen Remote couldn’t listen on port {PORT}: {e}");
                return;
            }
        };
        let name = computer_name();
        let mut buf = [0u8; 2048];
        loop {
            let Ok((n, from)) = socket.recv_from(&mut buf) else {
                // An error that doesn't go away mustn't keep a processor busy.
                std::thread::sleep(Duration::from_millis(250));
                continue;
            };
            if let Some(reply) = answer(&app, &buf[..n], &name, from.ip()) {
                let _ = socket.send_to(reply.to_string().as_bytes(), from);
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn does_what_the_interface_says_it_can() {
        let can = |pairs: &[(&str, Option<&str>)]| pairs.iter().map(|(k, v)| (k.to_string(), v.map(String::from))).collect();
        let s = Status {
            allowed: true,
            countdowns: 2,
            outro: None,
            music: None,
            details: serde_json::Value::Null,
            can: can(&[
                ("random-countdown", None),
                ("outro", Some("Lumen has no outro.")),
                ("fade-music", None),
            ]),
        };
        assert_eq!(refusal(Some(&s), "random-countdown"), None);
        assert_eq!(refusal(Some(&s), "fade-music"), None);
        assert_eq!(refusal(Some(&s), "outro").as_deref(), Some("Lumen has no outro."));
        assert!(refusal(Some(&s), "shutdown").unwrap().contains("doesn't know"));
        let off = Status {
            allowed: false,
            ..s.clone()
        };
        assert!(refusal(Some(&off), "random-countdown").unwrap().contains("set not to"));
        assert!(refusal(None, "outro").unwrap().contains("starting"));
    }

    const HOME: [u8; 4] = [192, 168, 1, 20];
    const ELSEWHERE: [u8; 4] = [192, 168, 1, 99];

    #[test]
    fn pairs_a_player_with_the_code_it_shows() {
        let (ip, other) = (IpAddr::from(HOME), IpAddr::from(ELSEWHERE));
        let mut p = Pairing::default();
        let now = Instant::now();
        let shown = p.request("player-1", "Jason’s iMac", ip, now).unwrap();
        let code = shown.code.clone().unwrap();
        assert_eq!(code.len(), 6);
        // Asking again shows the same code; another Player has to wait.
        assert_eq!(p.request("player-1", "Jason’s iMac", ip, now).unwrap().code, Some(code.clone()));
        assert!(p.request("player-2", "Someone", ip, now).unwrap_err().contains("right now"));
        // Another computer using the same Player id can't ask, send the code or cancel it.
        assert!(p.request("player-1", "Jason’s iMac", other, now).is_err());
        assert!(p.confirm("player-1", &code, other, now).is_err());
        assert!(!p.cancel("player-1", other));
        assert_eq!(p.waiting.as_ref().unwrap().tries, 0, "its tries aren't used up");
        // A wrong code, then the right one (typed with a space) gets a token.
        let wrong = if code == "000000" { "111111" } else { "000000" };
        let mistyped = p.confirm("player-1", wrong, ip, now).unwrap_err();
        assert!(mistyped.why.contains("4 more tries") && mistyped.retry && !mistyped.gone);
        let token = p.confirm("player-1", &format!("{} {}", &code[..3], &code[3..]), ip, now).unwrap();
        assert!(p.authorized(&token));
        assert!(!p.authorized("guess"));
        assert!(!p.authorized(""));
        assert!(p.knows("player-1"));
        assert_ne!(p.saved.players[0].token, token, "only the hash is kept");
        // The code is used up.
        assert!(p.confirm("player-1", &code, ip, now).is_err());
        // Pairing again replaces the old token.
        let again = p.request("player-1", "Jason’s iMac", ip, now).unwrap().code.unwrap();
        let second = p.confirm("player-1", &again, ip, now).unwrap();
        assert!(!p.authorized(&token));
        assert!(p.authorized(&second));
        assert_eq!(p.saved.players.len(), 1);
    }

    #[test]
    fn a_code_stops_working() {
        let ip = IpAddr::from(HOME);
        let mut p = Pairing::default();
        let now = Instant::now();
        let code = p.request("player-1", "A", ip, now).unwrap().code.unwrap();
        let wrong = if code == "000000" { "111111" } else { "000000" };
        for _ in 0..CODE_TRIES - 1 {
            assert!(!p.confirm("player-1", wrong, ip, now).unwrap_err().gone);
        }
        let last = p.confirm("player-1", wrong, ip, now).unwrap_err();
        assert!(last.gone && !last.retry, "the last wrong try takes the code down");
        assert!(p.confirm("player-1", &code, ip, now).is_err());
        // No new code for a minute after that.
        assert!(p.request("player-1", "A", ip, now).unwrap_err().contains("turned pairing down"));
        let now = now + COOL_DOWN;
        // After two minutes, too, and then another Player can ask.
        let code = p.request("player-1", "A", ip, now).unwrap().code.unwrap();
        let later = now + CODE_LIFE;
        assert!(p.confirm("player-1", &code, ip, later).is_err());
        assert!(p.request("player-2", "B", ip, later).is_ok());
        // Only the Player that asked can use its code.
        let code = p.waiting.as_ref().unwrap().code.clone();
        assert!(p.confirm("player-1", &code, ip, later).is_err());
        assert!(p.request("", "C", ip, later).is_err());
        // Player closing its code box takes it down; another Player's can't.
        assert!(!p.cancel("player-1", ip));
        assert!(p.cancel("player-2", ip));
        assert!(p.waiting.is_none());
    }

    #[test]
    fn changes_nothing_it_cant_save() {
        let dir = std::env::temp_dir().join(format!("lumen-unpair-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        // A file where the settings folder should be: nothing can be saved.
        let blocker = dir.join("not-a-folder");
        std::fs::write(&blocker, b"").unwrap();
        let mut p = Pairing {
            path: Some(blocker.join("remote-pairing.json")),
            ..Default::default()
        };
        p.saved.players.push(PairedPlayer {
            id: "player-1".into(),
            name: "A".into(),
            token: hash("secret"),
            paired_at: 1,
        });
        assert!(p.unpair("player-1").is_err());
        assert!(p.authorized("secret"), "still paired, as Settings ▸ Player still shows it");
        let (ip, now) = (IpAddr::from(HOME), Instant::now());
        let code = p.request("player-2", "B", ip, now).unwrap().code.unwrap();
        assert!(p.confirm("player-2", &code, ip, now).is_err());
        assert!(!p.knows("player-2"), "Player was told it isn't paired");
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn puts_an_unreadable_pairing_file_aside() {
        let dir = std::env::temp_dir().join(format!("lumen-pairing-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("remote-pairing.json");
        std::fs::write(&path, b"{ not json").unwrap();
        let p = Pairing::load(path.clone());
        assert!(!p.saved.id.is_empty());
        assert_eq!(std::fs::read(dir.join("remote-pairing.unreadable.json")).unwrap(), b"{ not json");
        // The new file is saved where the old one was, and read back the same.
        assert_eq!(Pairing::load(path).saved.id, p.saved.id);
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn reads_the_status_an_older_interface_sends() {
        // Lumen 1.0.17's interface sends no "music" or "can": its two commands still work.
        let s: Status = serde_json::from_str(r#"{"allowed":true,"countdowns":1,"outro":null}"#).unwrap();
        assert_eq!(refusal(Some(&s), "random-countdown"), None);
        assert!(refusal(Some(&s), "outro").unwrap().contains("no outro"));
        assert!(refusal(Some(&s), "fade-music").unwrap().contains("doesn't know"));
    }
}
