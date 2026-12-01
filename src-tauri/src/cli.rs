//! The LLeMbas CLI this app carries, and what it keeps on disk. The app never writes the CLI's
//! files: it runs `lembas login --json` and `lembas service run`, and reads two files to know
//! where things stand — the logins (`lembas.json`) and the service's lock (`service.lock`).
//!
//! The directories are the CLI's own (XDG, `lembas` inside each), so the app and a `lembas`
//! installed by hand on the same computer are one device to the server, not two.

use std::path::{Path, PathBuf};
use std::sync::OnceLock;

use serde::Deserialize;

use crate::settings;

static BUNDLED: OnceLock<PathBuf> = OnceLock::new();

/// Where the bundle put the CLI: the app's resource directory (`/usr/lib/llembas-desktop/` from
/// the .deb, inside the AppImage otherwise) — the app's own copy, never on PATH, so it neither
/// shadows nor is shadowed by a `lembas` installed by hand. Set once at start.
pub fn set_bundled(resource_dir: &Path) {
    let _ = BUNDLED.set(resource_dir.join(exe_name()));
}

fn exe_name() -> &'static str {
    if cfg!(windows) {
        "lembas.exe"
    } else {
        "lembas"
    }
}

/// The CLI to run: `LLEMBAS_DESKTOP_CLI` (development), else the bundled one, else one beside
/// the app's executable (`cargo tauri dev`).
pub fn binary() -> PathBuf {
    if let Some(p) = std::env::var_os("LLEMBAS_DESKTOP_CLI") {
        return PathBuf::from(p);
    }
    if let Some(p) = BUNDLED.get().filter(|p| p.exists()) {
        return p.clone();
    }
    std::env::current_exe()
        .ok()
        .and_then(|e| e.parent().map(|d| d.join(exe_name())))
        .unwrap_or_else(|| PathBuf::from(exe_name()))
}

/// How a person starts the CLI in a terminal on this computer: `lembas` where one is on PATH
/// (installed by hand: it shares the app's sessions, the directories are the same), else the
/// bundled one by its full path, quoted for a POSIX shell. The bundled copy is never on PATH.
pub fn terminal_word() -> String {
    let path = std::env::var_os("PATH").unwrap_or_default();
    on_path(&path, exe_name()).map_or_else(
        || shell_quote(&binary().to_string_lossy()),
        |_| exe_name().to_string(),
    )
}

fn on_path(path: &std::ffi::OsStr, name: &str) -> Option<PathBuf> {
    std::env::split_paths(path)
        .map(|dir| dir.join(name))
        .find(|p| p.is_file())
}

/// A word for a POSIX shell: as it is when it is plainly safe, else in single quotes.
pub fn shell_quote(word: &str) -> String {
    let plain = !word.is_empty()
        && word.chars().all(|c| {
            c.is_ascii_alphanumeric()
                || matches!(c, '/' | '.' | '-' | '_' | '+' | ':' | '@' | '%' | '=')
        });
    if plain {
        word.to_string()
    } else {
        format!("'{}'", word.replace('\'', "'\\''"))
    }
}

fn home() -> PathBuf {
    std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .map(PathBuf::from)
        .unwrap_or_default()
}

/// `$XDG_X_HOME/lembas`, or `~/<fallback>/lembas`: the CLI's `paths` (a relative XDG value
/// is ignored, as the spec says). `LEMBAS_HOME` roots all three, as it does for the CLI.
fn dir(var: &str, fallback: &str) -> PathBuf {
    if let Some(root) = std::env::var_os("LEMBAS_HOME") {
        let last = fallback.rsplit('/').next().unwrap_or(fallback);
        return PathBuf::from(root).join(last).join("lembas");
    }
    match std::env::var_os(var).map(PathBuf::from) {
        Some(p) if p.is_absolute() => p.join("lembas"),
        _ => home().join(fallback).join("lembas"),
    }
}

pub fn config_dir() -> PathBuf {
    dir("XDG_CONFIG_HOME", ".config")
}

pub fn state_dir() -> PathBuf {
    dir("XDG_STATE_HOME", ".local/state")
}

/// Where the CLI keeps its data (sessions, memory): never written from here (`files.rs`).
pub fn data_dir() -> PathBuf {
    dir("XDG_DATA_HOME", ".local/share")
}

/// Whether this computer is signed in to `server`. Both addresses go through the one address
/// rule first (`settings::same_server`): the CLI keeps the address the server gave of itself,
/// the app the one that was typed, and the two may be spelled differently.
pub fn linked_to(server: &str) -> bool {
    linked_in(&config_dir(), server)
}

/// The single LLeMbas instance the CLI is currently signed in to, as `(base_url, email)`: the
/// address by the one address rule (`settings::base_of`), the email as the CLI wrote it (empty
/// where it wrote none). `None` when the CLI has no stored login.
pub fn linked_instance() -> Option<(String, String)> {
    linked_instance_in(&config_dir())
}

fn linked_instance_in(config: &Path) -> Option<(String, String)> {
    let text = std::fs::read_to_string(config.join("lembas.json")).ok()?;
    let v = serde_json::from_str::<serde_json::Value>(&text).ok()?;
    let all = v.get("instances")?.as_object()?;
    all.values().find_map(|i| {
        let base = i
            .get("base_url")
            .and_then(|b| b.as_str())
            .map(settings::base_of)
            .filter(|b| !b.is_empty())?;
        let email = i
            .get("email")
            .and_then(|e| e.as_str())
            .unwrap_or("")
            .to_string();
        Some((base, email))
    })
}

fn linked_in(config: &Path, server: &str) -> bool {
    let Ok(text) = std::fs::read_to_string(config.join("lembas.json")) else {
        return false;
    };
    let Ok(v) = serde_json::from_str::<serde_json::Value>(&text) else {
        return false;
    };
    v.get("instances")
        .and_then(|i| i.as_object())
        .map(|all| {
            all.values().any(|i| {
                i.get("base_url")
                    .and_then(|b| b.as_str())
                    .is_some_and(|b| settings::same_server(b, server))
            })
        })
        .unwrap_or(false)
}

/// How the CLI's login on this computer stands to one account of the app's.
#[derive(Clone, Debug, PartialEq)]
pub enum Login {
    /// The CLI has no login.
    Absent,
    /// The CLI is logged in to this account's server as this account -- or to this server
    /// without having written whose login it is, which cannot be told apart.
    Same,
    /// The CLI is logged in to the same server as somebody else: their email.
    OtherAccount(String),
    /// The CLI is logged in to another server: its address.
    OtherServer(String),
}

/// `login` (the CLI's, from `linked_instance`) against an account on `server`: `email` is whose
/// it is, or None where nobody is known yet (before a sign-in), which compares the server
/// alone. The server is compared by the one address rule; the email without regard to case.
///
/// `said`: the address that server gives of itself in discovery, where it is at hand. The app
/// names a server by the address that was typed, and so does the CLI for a new login; a login
/// the CLI made before that names it by the server's own word, which may differ (a proxy that
/// does not hand on the scheme or the host). Such a login is this server's all the same.
pub fn login_for(
    login: Option<&(String, String)>,
    server: &str,
    said: Option<&str>,
    email: Option<&str>,
) -> Login {
    let Some((base, theirs)) = login else {
        return Login::Absent;
    };
    let here = settings::same_server(base, server)
        || said.is_some_and(|said| settings::same_server(base, said));
    if !here {
        return Login::OtherServer(base.clone());
    }
    let theirs = theirs.trim();
    match email {
        Some(ours) if !theirs.is_empty() && !theirs.eq_ignore_ascii_case(ours.trim()) => {
            Login::OtherAccount(theirs.to_string())
        }
        _ => Login::Same,
    }
}

/// The pid of a `lembas service run` already going on this computer (installed as a service,
/// or started by hand), if any: then the app does not start another — one link per device.
pub fn running_service() -> Option<u32> {
    running_in(&state_dir())
}

fn running_in(state: &Path) -> Option<u32> {
    let pid: u32 = std::fs::read_to_string(state.join("service.lock"))
        .ok()?
        .trim()
        .parse()
        .ok()?;
    (pid != 0 && alive(pid)).then_some(pid)
}

/// What a running `lembas service run` says of its link to the server, as it writes it to
/// `service.json` in its state directory at every change: `connecting`, `linked`, `waiting`
/// (not linked now, trying again; `detail` says why) or `stopped` (it will not try again;
/// `detail` says why -- the server refused the token, or speaks another protocol). `pid` is the
/// process that wrote it: a file left by an earlier run is not this one's word. `code` is the
/// same in one machine word (`linked`, `unreachable`, `signed_out`…), from a CLI that writes
/// one: where it is there, the app decides by it and never by the sentence (`agent.rs`).
#[derive(Clone, Debug, PartialEq, Deserialize)]
pub struct Link {
    pub state: String,
    #[serde(default)]
    pub detail: Option<String>,
    #[serde(default)]
    pub code: Option<String>,
    #[serde(default)]
    pub pid: u32,
    #[serde(default)]
    pub attempts: u32,
}

/// The link status the CLI's service wrote last, if it was `pid` that wrote it.
pub fn link_of(pid: u32) -> Option<Link> {
    link_in(&state_dir()).filter(|l| l.pid == pid)
}

fn link_in(state: &Path) -> Option<Link> {
    let text = std::fs::read_to_string(state.join("service.json")).ok()?;
    serde_json::from_str(&text).ok()
}

/// This computer's host name: what the CLI sent the server as `device_host` at login
/// (`os.hostname()`, the kernel's node name), so the server can tell which device is this one.
#[cfg(unix)]
pub fn hostname() -> Option<String> {
    let mut buf = [0u8; 256];
    let r = unsafe { libc::gethostname(buf.as_mut_ptr().cast(), buf.len()) };
    if r != 0 {
        return None;
    }
    let end = buf.iter().position(|&b| b == 0).unwrap_or(buf.len());
    let name = String::from_utf8_lossy(&buf[..end]).trim().to_string();
    (!name.is_empty()).then_some(name)
}

#[cfg(not(unix))]
pub fn hostname() -> Option<String> {
    std::env::var("COMPUTERNAME").ok().filter(|s| !s.is_empty())
}

#[cfg(unix)]
pub fn alive(pid: u32) -> bool {
    // Signal 0 checks without sending; EPERM means it exists but is someone else's.
    let r = unsafe { libc::kill(pid as libc::pid_t, 0) };
    r == 0 || std::io::Error::last_os_error().raw_os_error() == Some(libc::EPERM)
}

#[cfg(not(unix))]
pub fn alive(_pid: u32) -> bool {
    false
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn scratch(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("llembas-cli-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn a_word_for_the_shell_is_quoted_only_when_it_must_be() {
        assert_eq!(
            shell_quote("/usr/lib/llembas-desktop/lembas"),
            "/usr/lib/llembas-desktop/lembas"
        );
        assert_eq!(shell_quote("/home/a b/lembas"), "'/home/a b/lembas'");
        assert_eq!(shell_quote("it's"), "'it'\\''s'");
        assert_eq!(shell_quote(""), "''");
    }

    #[test]
    fn the_cli_on_path_is_found_by_name() {
        let d = scratch("path");
        assert_eq!(on_path(d.as_os_str(), "lembas"), None);
        fs::write(d.join("lembas"), b"").unwrap();
        assert_eq!(on_path(d.as_os_str(), "lembas"), Some(d.join("lembas")));
        fs::remove_dir_all(&d).unwrap();
    }

    #[test]
    fn linked_reads_the_logins_the_cli_wrote() {
        let d = scratch("linked");
        assert!(!linked_in(&d, "https://ai.example"));
        fs::write(
            d.join("lembas.json"),
            r#"{"instances":{"example":{"base_url":"https://ai.example","connection":"example"}}}"#,
        )
        .unwrap();
        assert!(linked_in(&d, "https://ai.example"));
        assert!(linked_in(&d, "https://ai.example/"));
        assert!(!linked_in(&d, "https://other.example"));
        // The CLI keeps the address the server gave of itself: spelled differently, the same.
        assert!(linked_in(&d, "HTTPS://AI.Example:443/chat"));
        assert!(!linked_in(&d, "http://ai.example"));
        assert_eq!(
            linked_instance_in(&d),
            Some(("https://ai.example".to_string(), String::new()))
        );
        fs::write(
            d.join("lembas.json"),
            r#"{"instances":{"example":{"base_url":"https://AI.example/","email":"ada@example.org"}}}"#,
        )
        .unwrap();
        assert!(linked_in(&d, "https://ai.example"));
        assert_eq!(
            linked_instance_in(&d),
            Some((
                "https://ai.example".to_string(),
                "ada@example.org".to_string()
            ))
        );
        fs::remove_dir_all(&d).unwrap();
    }

    #[test]
    fn whose_login_the_cli_holds_is_told_by_server_and_account() {
        let ada = (
            "https://ai.example".to_string(),
            "ada@example.org".to_string(),
        );
        assert_eq!(
            login_for(None, "https://ai.example", None, Some("ada@example.org")),
            Login::Absent
        );
        assert_eq!(
            login_for(
                Some(&ada),
                "https://AI.example/",
                None,
                Some("Ada@Example.org")
            ),
            Login::Same
        );
        // The same server, another person: never "linked" for this account.
        assert_eq!(
            login_for(
                Some(&ada),
                "https://ai.example",
                None,
                Some("grace@example.org")
            ),
            Login::OtherAccount("ada@example.org".into())
        );
        assert_eq!(
            login_for(
                Some(&ada),
                "https://other.example",
                None,
                Some("ada@example.org")
            ),
            Login::OtherServer("https://ai.example".into())
        );
        // Before a sign-in nobody is known: the server alone is compared.
        assert_eq!(
            login_for(Some(&ada), "https://ai.example", None, None),
            Login::Same
        );
        assert_eq!(
            login_for(Some(&ada), "https://other.example", None, None),
            Login::OtherServer("https://ai.example".into())
        );
        // Filed under what the server calls itself (a login from before the CLI kept the typed
        // address): this server, where discovery said so, and still by account.
        let old = (
            "http://inner.example".to_string(),
            "ada@example.org".to_string(),
        );
        assert_eq!(
            login_for(
                Some(&old),
                "https://ai.example",
                Some("http://Inner.example/"),
                None
            ),
            Login::Same
        );
        assert_eq!(
            login_for(
                Some(&old),
                "https://ai.example",
                Some("http://inner.example"),
                Some("grace@example.org")
            ),
            Login::OtherAccount("ada@example.org".into())
        );
        assert_eq!(
            login_for(
                Some(&old),
                "https://ai.example",
                Some("https://ai.example"),
                None
            ),
            Login::OtherServer("http://inner.example".into())
        );
        // A login written without its email cannot be told from this account's.
        let unnamed = ("https://ai.example".to_string(), String::new());
        assert_eq!(
            login_for(
                Some(&unnamed),
                "https://ai.example",
                None,
                Some("grace@example.org")
            ),
            Login::Same
        );
    }

    #[test]
    fn the_link_status_is_read_as_the_service_writes_it() {
        let d = scratch("link");
        assert_eq!(link_in(&d), None);
        // As `lembas service run` writes it (src/service.ts): LinkStatus and its pid.
        fs::write(
            d.join("service.json"),
            r#"{"state":"waiting","instance":"https://ai.example","since":"2026-01-01T00:00:00.000Z","detail":"could not reach the instance; trying again in 4s","attempts":3,"pid":4242}"#,
        )
        .unwrap();
        let l = link_in(&d).unwrap();
        assert_eq!(l.state, "waiting");
        assert_eq!(l.pid, 4242);
        assert_eq!(l.attempts, 3);
        assert_eq!(l.code, None);
        assert!(l.detail.unwrap().starts_with("could not reach"));
        // `linked` carries no detail.
        fs::write(
            d.join("service.json"),
            r#"{"state":"linked","instance":"x","since":"y","attempts":1,"pid":7}"#,
        )
        .unwrap();
        assert_eq!(link_in(&d).unwrap().detail, None);
        // A CLI that writes the machine word beside the sentence.
        fs::write(
            d.join("service.json"),
            r#"{"state":"stopped","code":"signed_out","detail":"the server no longer accepts this sign-in","attempts":2,"pid":7}"#,
        )
        .unwrap();
        assert_eq!(link_in(&d).unwrap().code.as_deref(), Some("signed_out"));
        fs::write(d.join("service.json"), "not json").unwrap();
        assert_eq!(link_in(&d), None);
        fs::remove_dir_all(&d).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn a_lock_counts_only_while_its_process_lives() {
        let d = scratch("lock");
        assert_eq!(running_in(&d), None);
        fs::write(d.join("service.lock"), std::process::id().to_string()).unwrap();
        assert_eq!(running_in(&d), Some(std::process::id()));
        // A pid far above any pid_max: no such process.
        fs::write(d.join("service.lock"), "2147483000").unwrap();
        assert_eq!(running_in(&d), None);
        fs::remove_dir_all(&d).unwrap();
    }
}
