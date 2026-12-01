//! The agent: `lembas service run` as a child of the app, kept running while it is wanted.
//!
//! That one process is what makes this computer a device of the server — agent chats started in
//! the web UI run here, in this computer's projects. It is the CLI's own service loop, unchanged;
//! the app only starts it, restarts it when it fails, and stops it (SIGTERM first, so a turn in
//! progress ends cleanly) when the agent is switched off or the app quits.
//!
//! What it shows is the CLI's own word: a process that runs is not an agent that is linked. While
//! it runs, the state is what the service writes to its `service.json` (connecting, linked,
//! waiting and why, stopped and why); before that, the line it printed; when it ends, its last
//! line. A service the CLI says cannot go on (a refused token, no login) is not restarted every
//! second: it waits until linking again starts it.
//!
//! Where the CLI writes a machine word beside its sentence (`code` in `service.json`), the state
//! is decided by that word and the sentence is only shown. The sentence is read for its meaning
//! only for a CLI that writes no word yet.

use std::fs::{File, OpenOptions};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use serde::Serialize;

use crate::{cli, retry};

/// The CLI's "updated on disk, start me again" exit status.
const RESTART_FOR_UPDATE: i32 = 75;
/// How often to look whether this computer has been linked meanwhile.
const LOOK_AGAIN: Duration = Duration::from_secs(10);
const STOP_GRACE: Duration = Duration::from_secs(15);
/// How long to wait before trying again after the CLI said trying again will not help.
const REFUSED_WAIT: Duration = Duration::from_secs(300);

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "state", content = "detail", rename_all = "snake_case")]
pub enum State {
    /// Not wanted.
    Off,
    /// This computer is not signed in to the server yet.
    NotLinked,
    /// The process is started; the CLI has not said anything of its link yet.
    Starting,
    /// The CLI is dialling the server.
    Connecting,
    /// The CLI says it is linked: agent chats can use this computer.
    Running,
    /// Not linked right now, and trying again: the CLI's own reason (a terminal holds the link,
    /// the server cannot be reached, the link dropped).
    Waiting(String),
    /// The server refused this computer's link, in its words (a token it no longer takes, or a
    /// protocol it does not speak). The CLI will not try again by itself; linking again is the
    /// way out. Only the server's refusal: a missing login is `NotLinked`.
    Refused(String),
    /// Another `lembas service` on this computer holds the link.
    Elsewhere(Elsewhere),
    /// It ended with an error; trying again shortly. The CLI's last words, where it said any.
    Failed(String),
}

/// A `lembas service` this app did not start, and what it says of its link.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Elsewhere {
    pub pid: u32,
    /// It says it is linked.
    pub linked: bool,
    /// Why not, when it is not (its own words; empty while it has said nothing).
    pub why: String,
}

impl State {
    pub fn label(&self) -> String {
        match self {
            State::Off => "Agent: off".into(),
            State::NotLinked => "Agent: this computer is not linked".into(),
            State::Starting => "Agent: starting…".into(),
            State::Connecting => "Agent: connecting…".into(),
            State::Running => "Agent: running".into(),
            State::Waiting(why) => format!("Agent: waiting — {why}"),
            State::Refused(why) => format!("Agent: refused — {why}"),
            State::Elsewhere(e) if e.linked => {
                format!("Agent: running as a service (pid {})", e.pid)
            }
            State::Elsewhere(e) => format!("Agent: a service (pid {}) is not linked", e.pid),
            State::Failed(why) => format!("Agent: stopped — {why}"),
        }
    }

    /// Whether this is a state the CLI's own status file decides, while the process runs: what
    /// it says next replaces it. That holds for its "stopped" and "not logged in" too -- the
    /// process is about to end then, and until it has, its file is still the word.
    fn told_by_cli(&self) -> bool {
        matches!(
            self,
            State::Starting
                | State::Connecting
                | State::Running
                | State::Waiting(_)
                | State::Refused(_)
                | State::NotLinked
        )
    }
}

/// The CLI's machine words for a link that is not there *for now*: it goes on trying.
const TRANSIENT: &[&str] = &["unreachable", "timeout", "tls_untrusted", "not_lembas"];

/// The CLI's sentence for a stop, or -- where it gave none -- its machine word.
fn said_or(why: String, code: &str) -> String {
    if why.trim().is_empty() {
        code.to_string()
    } else {
        why
    }
}

/// What the CLI's status says, as a state of the app's. `before`: the state shown now, so that a
/// new dial after a failed one keeps the reason it is waiting (the CLI writes `connecting` at
/// every try, `waiting` between them) instead of flickering between the two.
///
/// With a machine word (`code`) the word decides: `linked`, `connecting`, `not_logged_in`; a
/// word for "not reachable for now" while the CLI goes on trying is waiting; and every other
/// word -- one this app does not know included -- is a stop shown in the CLI's sentence, unless
/// the CLI itself says it is still trying (`state: waiting`). Without one (an older CLI), its
/// `state` decides as it always did.
pub fn from_link(link: &cli::Link, before: &State) -> State {
    let why = link.detail.clone().unwrap_or_default();
    let dialling = || match before {
        State::Waiting(w) if link.attempts > 1 => State::Waiting(w.clone()),
        _ => State::Connecting,
    };
    if let Some(code) = link.code.as_deref() {
        let trying =
            link.state == "waiting" || (TRANSIENT.contains(&code) && link.state != "stopped");
        return match code {
            "linked" => State::Running,
            "connecting" => dialling(),
            "not_logged_in" => State::NotLinked,
            _ if trying => State::Waiting(said_or(why, code)),
            _ => State::Refused(said_or(why, code)),
        };
    }
    match link.state.as_str() {
        "linked" => State::Running,
        "connecting" => dialling(),
        "waiting" => State::Waiting(why),
        "stopped" => State::Refused(why),
        _ => State::Starting,
    }
}

/// What a service that ended cleanly (exit 0) said: the server's refusal (`stopped` in its status
/// file, with the server's reason) is `Refused`; no login for the server is `NotLinked`; any
/// other reason it gave (a configuration that cannot work) is `Failed` -- never "refused", which
/// is the server's word only. None when it said nothing.
///
/// A status with a machine word (`code`) is decided by the word alone: `not_logged_in` is
/// `NotLinked`, every other stop is shown in the CLI's sentence. The line it printed is read for
/// its meaning only where there is no word (an older CLI).
fn ended_cleanly(stopped: Option<&cli::Link>, said: Option<&str>) -> Option<State> {
    if let Some(link) = stopped {
        let why = link.detail.clone().unwrap_or_default();
        // The CLI's advice to its terminal user ("sign in again: lembas login") is the app's
        // Link button here: cut from what is shown, never read for what happened.
        let why = why
            .split(" — sign in again")
            .next()
            .unwrap_or("")
            .trim()
            .to_string();
        if let Some(code) = link.code.as_deref() {
            return Some(if code == "not_logged_in" {
                State::NotLinked
            } else {
                State::Refused(said_or(why, code))
            });
        }
        if !why.is_empty() && why != "stopped" {
            return Some(State::Refused(why));
        }
    }
    let said = strip_prefix(said?);
    if said.starts_with("not logged in") {
        return Some(State::NotLinked);
    }
    Some(State::Failed(said))
}

/// What a running process has said before its status file says anything: the one line the
/// CLI's service writes while a terminal on this computer holds the link for `/remote`.
fn from_output(line: &str) -> Option<State> {
    line.contains("holds the link")
        .then(|| State::Waiting(line.trim().to_string()))
}

type Notify = Arc<dyn Fn(&State) + Send + Sync>;

struct Inner {
    wanted: bool,
    /// Bumped by every start and stop, so an old supervisor notices it is no longer the one.
    generation: u64,
    child: Option<Child>,
    state: State,
    /// Since when the state is what it is.
    since: Instant,
}

#[derive(Clone)]
pub struct Agent {
    inner: Arc<Mutex<Inner>>,
    notify: Notify,
    log: PathBuf,
}

impl Agent {
    pub fn new(log: PathBuf, notify: impl Fn(&State) + Send + Sync + 'static) -> Self {
        Agent {
            inner: Arc::new(Mutex::new(Inner {
                wanted: false,
                generation: 0,
                child: None,
                state: State::Off,
                since: Instant::now(),
            })),
            notify: Arc::new(notify),
            log,
        }
    }

    pub fn state(&self) -> State {
        self.inner.lock().unwrap().state.clone()
    }

    pub fn wanted(&self) -> bool {
        self.inner.lock().unwrap().wanted
    }

    /// For how long the state has been what it is now: a link the CLI has only just called
    /// linked is not yet one that is known to work (the CLI may say so before the server has
    /// accepted it).
    pub fn steady(&self) -> Duration {
        self.inner.lock().unwrap().since.elapsed()
    }

    fn set(&self, generation: u64, state: State) -> bool {
        let mut g = self.inner.lock().unwrap();
        if g.generation != generation {
            return false;
        }
        if g.state != state {
            g.state = state.clone();
            g.since = Instant::now();
            drop(g);
            (self.notify)(&state);
        }
        true
    }

    /// Run the agent for `server`, and keep it running until `stop`.
    pub fn start(&self, server: String) {
        self.stop();
        let generation = {
            let mut g = self.inner.lock().unwrap();
            g.wanted = true;
            g.generation += 1;
            g.generation
        };
        let me = self.clone();
        thread::spawn(move || me.supervise(generation, server));
    }

    fn supervise(&self, generation: u64, server: String) {
        // A service that fails is started again on the one schedule every LLeMbas connection
        // keeps (`retry.rs`): sooner at first, a minute apart at most, and from the start again
        // only once a run has lasted.
        let mut backoff = retry::Backoff::default();
        loop {
            if !cli::linked_to(&server) {
                if !self.set(generation, State::NotLinked) {
                    return;
                }
                self.pause(generation, LOOK_AGAIN);
                continue;
            }
            if let Some(pid) = cli::running_service().filter(|p| Some(*p) != self.child_pid()) {
                // Not ours, but this computer's agent all the same: say what it says.
                let link = cli::link_of(pid);
                let linked = link.as_ref().is_some_and(|l| l.state == "linked");
                let why = link
                    .map(|l| match l.detail {
                        Some(d) if !d.is_empty() => d,
                        _ => l.state,
                    })
                    .unwrap_or_default();
                if !self.set(
                    generation,
                    State::Elsewhere(Elsewhere {
                        pid,
                        linked,
                        why: if linked { String::new() } else { why },
                    }),
                ) {
                    return;
                }
                self.pause(generation, Duration::from_secs(3));
                continue;
            }
            if !self.set(generation, State::Starting) {
                return;
            }
            // Where this run's output starts in the log: its last line is its reason.
            let from = std::fs::metadata(&self.log).map(|m| m.len()).unwrap_or(0);
            let child = match self.spawn() {
                Ok(c) => c,
                Err(e) => {
                    if !self.set(
                        generation,
                        State::Failed(format!("could not start {}: {e}", cli::binary().display())),
                    ) {
                        return;
                    }
                    self.pause(generation, backoff.after(Duration::ZERO));
                    continue;
                }
            };
            let pid = child.id();
            let began = Instant::now();
            {
                let mut g = self.inner.lock().unwrap();
                if g.generation != generation {
                    drop(g);
                    terminate(child);
                    return;
                }
                g.child = Some(child);
            }
            let code = self.wait_child(generation, pid, from);
            let mut g = self.inner.lock().unwrap();
            if g.generation != generation {
                return;
            }
            g.child = None;
            drop(g);
            let ran = began.elapsed();
            let said = last_line(&self.log, from);
            match code {
                Some(RESTART_FOR_UPDATE) => continue,
                Some(0) => {
                    // It ended by itself without an error: the CLI's word for "starting again
                    // will not help". Waiting a long while (linking again starts it at once).
                    let stopped = cli::link_of(pid).filter(|l| l.state == "stopped");
                    let next = ended_cleanly(stopped.as_ref(), said.as_deref());
                    match next {
                        Some(state) => {
                            if !self.set(generation, state) {
                                return;
                            }
                            self.pause(generation, REFUSED_WAIT);
                        }
                        None => self.pause(generation, backoff.after(ran)),
                    }
                }
                other => {
                    let why = said.map(|s| strip_prefix(&s)).unwrap_or_else(|| {
                        other.map_or("ended by a signal".to_string(), |c| {
                            format!("exit status {c}")
                        })
                    });
                    if !self.set(generation, State::Failed(why)) {
                        return;
                    }
                    self.pause(generation, backoff.after(ran));
                }
            }
        }
    }

    fn spawn(&self) -> std::io::Result<Child> {
        let (out, err) = self.log_handles();
        Command::new(cli::binary())
            .args(["service", "run"])
            .stdin(Stdio::null())
            .stdout(out)
            .stderr(err)
            .spawn()
    }

    fn log_handles(&self) -> (Stdio, Stdio) {
        let open = || -> Option<File> {
            if let Some(d) = self.log.parent() {
                std::fs::create_dir_all(d).ok()?;
            }
            OpenOptions::new()
                .create(true)
                .append(true)
                .open(&self.log)
                .ok()
        };
        match open() {
            Some(f) => match f.try_clone() {
                Ok(f2) => (Stdio::from(f), Stdio::from(f2)),
                Err(_) => (Stdio::from(f), Stdio::null()),
            },
            None => (Stdio::null(), Stdio::null()),
        }
    }

    fn child_pid(&self) -> Option<u32> {
        self.inner.lock().unwrap().child.as_ref().map(|c| c.id())
    }

    /// Poll the child until it exits (its exit code), or until this supervisor is replaced.
    /// Meanwhile the state shown is what the CLI says of its link: its status file once it has
    /// written one, before that the line it printed (a terminal holding the link).
    fn wait_child(&self, generation: u64, pid: u32, from: u64) -> Option<i32> {
        // Every other poll (once a second) the status is read again.
        let mut read = true;
        loop {
            {
                let mut g = self.inner.lock().unwrap();
                if g.generation != generation {
                    return None;
                }
                match g.child.as_mut().map(|c| c.try_wait()) {
                    Some(Ok(Some(status))) => return status.code(),
                    Some(Ok(None)) => {}
                    Some(Err(_)) | None => return None,
                }
            }
            if read {
                let now = self.state();
                if now.told_by_cli() {
                    let next = match cli::link_of(pid) {
                        Some(link) => from_link(&link, &now),
                        None => last_line(&self.log, from)
                            .and_then(|l| from_output(&l))
                            .unwrap_or(State::Starting),
                    };
                    if !self.set(generation, next) {
                        return None;
                    }
                }
            }
            read = !read;
            thread::sleep(Duration::from_millis(500));
        }
    }

    /// Sleep, waking early when this supervisor is replaced.
    fn pause(&self, generation: u64, d: Duration) {
        let until = Instant::now() + d;
        while Instant::now() < until {
            if self.inner.lock().unwrap().generation != generation {
                return;
            }
            thread::sleep(Duration::from_millis(250));
        }
    }

    /// Stop the agent, waiting for it to end its work (at most `STOP_GRACE`).
    pub fn stop(&self) {
        let child = {
            let mut g = self.inner.lock().unwrap();
            g.wanted = false;
            g.generation += 1;
            g.child.take()
        };
        if let Some(c) = child {
            terminate(c);
        }
        let mut g = self.inner.lock().unwrap();
        if g.state != State::Off {
            g.state = State::Off;
            g.since = Instant::now();
            drop(g);
            (self.notify)(&State::Off);
        }
    }
}

/// SIGTERM, then SIGKILL after the grace period. The service ends its own work in seconds.
fn terminate(mut child: Child) {
    #[cfg(unix)]
    unsafe {
        libc::kill(child.id() as libc::pid_t, libc::SIGTERM);
    }
    #[cfg(not(unix))]
    let _ = child.kill();
    let until = Instant::now() + STOP_GRACE;
    while Instant::now() < until {
        if let Ok(Some(_)) = child.try_wait() {
            return;
        }
        thread::sleep(Duration::from_millis(100));
    }
    let _ = child.kill();
    let _ = child.wait();
}

/// The last line the log holds after `from` (this run's output), if it wrote any. Only the end of
/// the file is read.
fn last_line(log: &std::path::Path, from: u64) -> Option<String> {
    use std::io::{Read, Seek, SeekFrom};
    let mut f = File::open(log).ok()?;
    let len = f.metadata().ok()?.len();
    let start = from.max(len.saturating_sub(4096));
    if start >= len {
        return None;
    }
    f.seek(SeekFrom::Start(start)).ok()?;
    let mut buf = Vec::new();
    f.take(len - start).read_to_end(&mut buf).ok()?;
    String::from_utf8_lossy(&buf)
        .lines()
        .rev()
        .map(str::trim)
        .find(|l| !l.is_empty())
        .map(String::from)
}

/// `lembas service: not logged in` → `not logged in`: the CLI's error line without its name.
fn strip_prefix(line: &str) -> String {
    line.strip_prefix("lembas service: ")
        .unwrap_or(line)
        .to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn refused_is_only_the_servers_word() {
        let refused = link(
            "stopped",
            Some("not allowed to link — sign in again: lembas login"),
            1,
        );
        assert_eq!(
            ended_cleanly(Some(&refused), None),
            Some(State::Refused("not allowed to link".into()))
        );
        assert_eq!(
            ended_cleanly(
                None,
                Some("lembas service: not logged in to any LLeMbas instance — lembas login <address>")
            ),
            Some(State::NotLinked)
        );
        assert_eq!(
            ended_cleanly(None, Some("lembas service: logged in to several instances")),
            Some(State::Failed("logged in to several instances".into()))
        );
        assert_eq!(ended_cleanly(None, None), None);
    }

    fn link(state: &str, detail: Option<&str>, attempts: u32) -> cli::Link {
        cli::Link {
            state: state.into(),
            detail: detail.map(String::from),
            code: None,
            pid: 1,
            attempts,
        }
    }

    /// The same from a CLI that writes its machine word beside the sentence.
    fn coded(state: &str, code: &str, detail: Option<&str>) -> cli::Link {
        cli::Link {
            code: Some(code.into()),
            ..link(state, detail, 1)
        }
    }

    #[test]
    fn with_a_machine_word_the_word_decides_and_the_sentence_is_only_shown() {
        let s = State::Starting;
        // The sentences here say the opposite of the words, on purpose: none is read.
        assert_eq!(
            from_link(&coded("linked", "linked", Some("not logged in")), &s),
            State::Running
        );
        assert_eq!(
            from_link(&coded("connecting", "connecting", None), &s),
            State::Connecting
        );
        assert_eq!(
            from_link(&coded("stopped", "not_logged_in", Some("linked")), &s),
            State::NotLinked
        );
        // Not reachable for now, while the CLI goes on trying: waiting, in its sentence.
        for code in ["unreachable", "timeout", "tls_untrusted", "not_lembas"] {
            assert_eq!(
                from_link(&coded("waiting", code, Some("no answer")), &s),
                State::Waiting("no answer".into()),
                "{code}"
            );
            assert_eq!(
                from_link(&coded("stopped", code, Some("gave up")), &s),
                State::Refused("gave up".into()),
                "{code}"
            );
        }
        // Stops that do not heal by themselves, and a word this app does not know: stopped,
        // showing the sentence -- or the word, where there is no sentence.
        for code in [
            "signed_out",
            "replaced",
            "not_allowed",
            "disabled",
            "server_too_old",
            "client_too_old",
            "a_word_of_tomorrow",
        ] {
            assert_eq!(
                from_link(&coded("stopped", code, Some("in words")), &s),
                State::Refused("in words".into()),
                "{code}"
            );
            assert_eq!(
                from_link(&coded("stopped", code, None), &s),
                State::Refused(code.into()),
                "{code}"
            );
        }
        // ...unless the CLI itself says it is still trying.
        assert_eq!(
            from_link(&coded("waiting", "a_word_of_tomorrow", Some("soon")), &s),
            State::Waiting("soon".into())
        );
        // Never running on anything but the word for it.
        for code in ["connecting", "unreachable", "signed_out", "?"] {
            assert_ne!(from_link(&coded("linked", code, None), &s), State::Running);
        }
    }

    #[test]
    fn a_service_that_ended_is_read_by_its_word_before_its_sentence() {
        let signed_out = coded(
            "stopped",
            "signed_out",
            Some("the server no longer accepts this sign-in — sign in again: lembas login"),
        );
        assert_eq!(
            ended_cleanly(Some(&signed_out), None),
            Some(State::Refused(
                "the server no longer accepts this sign-in".into()
            ))
        );
        // The word says no login, whatever the sentence and the last line say.
        let no_login = coded("stopped", "not_logged_in", Some("refused by the server"));
        assert_eq!(
            ended_cleanly(Some(&no_login), Some("lembas service: something else")),
            Some(State::NotLinked)
        );
        // A word and no sentence: the word is what is shown.
        assert_eq!(
            ended_cleanly(Some(&coded("stopped", "replaced", None)), None),
            Some(State::Refused("replaced".into()))
        );
    }

    #[test]
    fn what_the_cli_says_next_replaces_its_stop_while_it_still_runs() {
        assert!(State::Refused("x".into()).told_by_cli());
        assert!(State::NotLinked.told_by_cli());
        assert!(State::Waiting("x".into()).told_by_cli());
        assert!(!State::Off.told_by_cli());
        assert!(!State::Failed("x".into()).told_by_cli());
    }

    #[test]
    fn the_state_knows_since_when_it_is_what_it_is() {
        let a = Agent::new(
            std::env::temp_dir().join("llembas-agent-steady.log"),
            |_| {},
        );
        std::thread::sleep(Duration::from_millis(200));
        assert!(a.steady() >= Duration::from_millis(200));
        // The same state said again is not a change...
        assert!(a.set(0, State::Off));
        assert!(a.steady() >= Duration::from_millis(200));
        // ...another one is.
        assert!(a.set(0, State::Running));
        assert!(a.steady() < Duration::from_millis(200));
    }

    #[test]
    fn the_state_shown_is_the_clis_word_for_its_link() {
        let s = State::Starting;
        assert_eq!(from_link(&link("linked", None, 1), &s), State::Running);
        assert_eq!(
            from_link(&link("connecting", None, 1), &s),
            State::Connecting
        );
        let waiting = from_link(
            &link("waiting", Some("could not reach the instance"), 1),
            &s,
        );
        assert_eq!(
            waiting,
            State::Waiting("could not reach the instance".into())
        );
        // The next dial keeps the reason it is waiting, rather than flicker.
        assert_eq!(from_link(&link("connecting", None, 2), &waiting), waiting);
        assert_eq!(
            from_link(&link("stopped", Some("refused"), 2), &waiting),
            State::Refused("refused".into())
        );
        // Not running is never shown as running.
        for state in ["connecting", "waiting", "stopped", "?"] {
            assert_ne!(from_link(&link(state, None, 1), &s), State::Running);
        }
    }

    #[test]
    fn a_terminal_holding_the_link_is_said() {
        assert_eq!(
            from_output("a terminal here holds the link (/remote); waiting for it to close"),
            Some(State::Waiting(
                "a terminal here holds the link (/remote); waiting for it to close".into()
            ))
        );
        assert_eq!(from_output("linked"), None);
    }

    #[test]
    fn the_last_line_is_this_runs_own() {
        let p = std::env::temp_dir().join(format!("llembas-agent-log-{}", std::process::id()));
        std::fs::write(&p, "old run\nlinked\n").unwrap();
        let from = std::fs::metadata(&p).unwrap().len();
        assert_eq!(last_line(&p, from), None);
        let mut f = OpenOptions::new().append(true).open(&p).unwrap();
        std::io::Write::write_all(&mut f, b"connecting\nlembas service: not logged in\n\n")
            .unwrap();
        let said = last_line(&p, from).unwrap();
        assert_eq!(said, "lembas service: not logged in");
        assert_eq!(strip_prefix(&said), "not logged in");
        std::fs::remove_file(&p).unwrap();
    }
}
