//! The agent turns that are running, so the user can stop or pause one. Plain Rust, no Tauri types.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex, MutexGuard};
use std::time::Duration;

use crate::services::process::Pause;

/// What a parallel run of a thread is registered under, so it and the thread's own turn never
/// stop each other.
pub fn run_key(thread_id: &str, run_id: &str) -> String {
    format!("{thread_id}/{run_id}")
}

/// What the user can ask of a running turn, which checks it while it works.
#[derive(Clone, Default)]
struct Controls {
    cancel: Arc<AtomicBool>,
    pause: Arc<Pause>,
}

/// The controls of each turn and parallel run that is running.
#[derive(Default)]
pub struct TurnRegistry {
    running: Mutex<HashMap<String, Controls>>,
    ended: Condvar,
    /// The app is quitting: nothing that runs by itself may start.
    closing: AtomicBool,
}

/// A registered turn. It is over when this is dropped, so keep it until its messages are saved.
pub struct Turn<'a> {
    registry: &'a TurnRegistry,
    thread_id: String,
    pub cancel: Arc<AtomicBool>,
    pub pause: Arc<Pause>,
}

impl Drop for Turn<'_> {
    /// Forgets the turn, unless a newer one has taken its place.
    fn drop(&mut self) {
        let mut running = self.registry.lock();
        self.pause.close();
        if running
            .get(&self.thread_id)
            .is_some_and(|c| Arc::ptr_eq(&c.cancel, &self.cancel))
        {
            running.remove(&self.thread_id);
        }
        self.registry.ended.notify_all();
    }
}

impl TurnRegistry {
    fn turn(&self, thread_id: &str, controls: Controls) -> Turn<'_> {
        Turn {
            registry: self,
            thread_id: thread_id.to_string(),
            cancel: controls.cancel,
            pause: controls.pause,
        }
    }

    fn lock(&self) -> MutexGuard<'_, HashMap<String, Controls>> {
        // A flag map has no invariant a panic could break, so a poisoned lock is still usable.
        self.running.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Registers a turn for the thread. A turn the thread still had running is told to
    /// stop: one thread never works on two at once.
    pub fn begin(&self, thread_id: &str) -> Turn<'_> {
        let controls = Controls::default();
        if let Some(old) = self.lock().insert(thread_id.to_string(), controls.clone()) {
            old.cancel.store(true, Ordering::SeqCst);
        }
        self.turn(thread_id, controls)
    }

    /// Registers a turn only when the thread has none, and not while quitting: a turn nobody
    /// asked for right now never stops one of the user's. Parallel runs don't count.
    pub fn try_begin(&self, thread_id: &str) -> Option<Turn<'_>> {
        let mut running = self.lock();
        if self.is_closing() || running.contains_key(thread_id) {
            return None;
        }
        let controls = Controls::default();
        running.insert(thread_id.to_string(), controls.clone());
        Some(self.turn(thread_id, controls))
    }

    pub fn is_closing(&self) -> bool {
        self.closing.load(Ordering::SeqCst)
    }

    /// Blocks until nothing runs under `key`. `false` once the app is closing.
    pub fn wait_free(&self, key: &str) -> bool {
        let busy = |running: &mut HashMap<String, Controls>| {
            !self.is_closing() && running.contains_key(key)
        };
        drop(self.ended.wait_while(self.lock(), busy));
        !self.is_closing()
    }

    /// Tells the thread's running turn to stop. Nothing happens when none is running.
    pub fn stop(&self, thread_id: &str) {
        if let Some(controls) = self.lock().get(thread_id) {
            controls.cancel.store(true, Ordering::SeqCst);
        }
    }

    /// What pauses the turn under `key`. `None` once it is over or told to stop.
    pub fn pause_of(&self, key: &str) -> Option<Arc<Pause>> {
        let running = self.lock();
        let controls = running.get(key)?;
        (!controls.cancel.load(Ordering::SeqCst)).then(|| controls.pause.clone())
    }

    /// Tells the thread's turn and all its parallel runs to stop.
    pub fn stop_thread(&self, thread_id: &str) {
        let runs = run_key(thread_id, "");
        for (key, controls) in self.lock().iter() {
            if key == thread_id || key.starts_with(&runs) {
                controls.cancel.store(true, Ordering::SeqCst);
            }
        }
    }

    pub fn is_running(&self, key: &str) -> bool {
        self.lock().contains_key(key)
    }

    /// How many agents work in the thread: its turn and its parallel runs.
    pub fn working(&self, thread_id: &str) -> usize {
        let runs = run_key(thread_id, "");
        let running = self.lock();
        let of_thread = |key: &&String| *key == thread_id || key.starts_with(&runs);
        running.keys().filter(of_thread).count()
    }

    /// Stops every turn and waits until they are over, for `limit` at most: when the app
    /// quits, so no agent works on alone and what it did so far is saved.
    pub fn stop_all(&self, limit: Duration) {
        let running = self.lock();
        // Set under the lock, so `try_begin` either is stopped here or sees it.
        self.closing.store(true, Ordering::SeqCst);
        for controls in running.values() {
            controls.cancel.store(true, Ordering::SeqCst);
        }
        // Those waiting for a thread give up.
        self.ended.notify_all();
        // Quitting goes on either way: there is nothing to do about a turn that did not end.
        let _ = self
            .ended
            .wait_timeout_while(running, limit, |running| !running.is_empty());
    }
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::AtomicUsize;
    use std::time::Instant;

    use super::*;
    use crate::services::process::{run_pausable, Deadline, RunError, TERMINATE};

    #[test]
    fn stop_and_replace_set_the_flag() {
        let turns = TurnRegistry::default();
        let stopped = |turn: &Turn<'_>| turn.cancel.load(Ordering::SeqCst);
        let first = turns.begin("t");
        turns.stop("t");
        assert!(stopped(&first));
        let second = turns.begin("t");
        let third = turns.begin("t");
        assert!(stopped(&second));
        assert!(!stopped(&third));
        drop(second);
        turns.stop("t");
        assert!(stopped(&third));
    }

    #[test]
    fn a_run_and_the_turn_of_its_thread_stop_apart() {
        let turns = TurnRegistry::default();
        let stopped = |turn: &Turn<'_>| turn.cancel.load(Ordering::SeqCst);
        let main = turns.begin("t");
        let one = turns.begin(&run_key("t", "1"));
        let two = turns.begin(&run_key("t", "2"));
        let other = turns.begin("t2");
        turns.stop(&run_key("t", "1"));
        assert!(stopped(&one) && !stopped(&main) && !stopped(&two));
        turns.stop_thread("t");
        assert!(stopped(&main) && stopped(&two) && !stopped(&other));
        drop(one);
        assert!(!turns.is_running(&run_key("t", "1")));
        assert!(turns.is_running("t"));
    }

    #[test]
    fn quitting_waits_for_the_turns_to_end() {
        let turns = TurnRegistry::default();
        let saved = AtomicBool::new(false);
        let turn = turns.begin("t");
        std::thread::scope(|scope| {
            scope.spawn(|| {
                while !turn.cancel.load(Ordering::SeqCst) {
                    std::thread::sleep(Duration::from_millis(5));
                }
                saved.store(true, Ordering::SeqCst);
                drop(turn);
            });
            turns.stop_all(Duration::from_secs(10));
            assert!(saved.load(Ordering::SeqCst));
        });
    }

    #[test]
    fn a_thread_is_waited_for_until_its_turn_ends() {
        let turns = TurnRegistry::default();
        let turn = turns.begin("t");
        let over = AtomicBool::new(false);
        std::thread::scope(|scope| {
            scope.spawn(|| {
                std::thread::sleep(Duration::from_millis(30));
                over.store(true, Ordering::SeqCst);
                drop(turn);
            });
            assert!(turns.wait_free("t"));
            assert!(over.load(Ordering::SeqCst));
        });
    }

    #[test]
    fn quitting_ends_the_wait_for_a_thread() {
        let turns = TurnRegistry::default();
        // Never ends, as one that hangs on quit.
        let _turn = turns.begin("t");
        std::thread::scope(|scope| {
            let waiting = scope.spawn(|| turns.wait_free("t"));
            std::thread::sleep(Duration::from_millis(30));
            turns.stop_all(Duration::ZERO);
            assert!(!waiting.join().expect("no panic"));
        });
    }

    #[test]
    fn only_a_turn_that_goes_on_can_be_paused() {
        let turns = TurnRegistry::default();
        assert!(turns.pause_of("t").is_none());
        let turn = turns.begin("t");
        let pause = turns.pause_of("t").expect("running");
        turns.stop("t");
        assert!(turns.pause_of("t").is_none());
        drop(turn);
        // Over: asking does nothing, at once.
        assert!(!pause.set(true, Duration::from_secs(5)));
    }

    /// A process that ticks, and one it starts in a group of its own, as the agents' commands are.
    /// It ends the second when asked to end, as they do.
    const TICKING: &str = r#"
        /usr/bin/perl -e 'setpgrp(0, 0); exec "/bin/sh", "-c", "while :; do echo x >> \"\$OUT\"; sleep 0.05; done"' &
        inner=$!
        echo "$inner"
        trap 'kill -KILL "$inner"; echo bye >> "$OUT.bye"; exit' TERM
        while :; do echo tick; sleep 0.05; done
    "#;

    /// Stops the run if a test fails, so it can't hang on a paused process.
    struct StopOnDrop<'a>(&'a TurnRegistry);

    impl Drop for StopOnDrop<'_> {
        fn drop(&mut self) {
            self.0.stop("t");
        }
    }

    #[test]
    fn a_run_is_paused_resumed_and_stopped_with_all_it_started() {
        let out = std::env::temp_dir().join(format!("tiny-coder-pause-{}", uuid::Uuid::new_v4()));
        let bye = out.with_file_name(format!(
            "{}.bye",
            out.file_name().unwrap().to_string_lossy()
        ));
        let turns = TurnRegistry::default();
        let ticks = AtomicUsize::new(0);
        let inner = AtomicUsize::new(0);
        let written = || std::fs::metadata(&out).map_or(0, |m| m.len());
        let wait = |until: &dyn Fn() -> bool| {
            let since = Instant::now();
            while !until() {
                assert!(since.elapsed() < Duration::from_secs(10), "never happened");
                std::thread::sleep(Duration::from_millis(10));
            }
        };
        let alive = |pid: usize| {
            std::process::Command::new("/bin/kill")
                .args(["-0", &pid.to_string()])
                .stderr(std::process::Stdio::null())
                .status()
                .is_ok_and(|s| s.success())
        };
        std::thread::scope(|scope| {
            let turn = turns.begin("t");
            let run = scope.spawn(|| {
                let turn = turn;
                let mut cmd = std::process::Command::new("/bin/sh");
                cmd.args(["-c", TICKING]).env("OUT", &out);
                let limit = Deadline::Silence(Duration::from_secs(1));
                run_pausable(
                    cmd,
                    None,
                    limit,
                    &turn.cancel,
                    &turn.pause,
                    TERMINATE,
                    |l| match l.trim().parse() {
                        Ok(pid) => inner.store(pid, Ordering::SeqCst),
                        Err(_) => {
                            ticks.fetch_add(1, Ordering::SeqCst);
                        }
                    },
                )
            });
            let _stop = StopOnDrop(&turns);
            let pause = turns.pause_of("t").expect("running");
            wait(&|| ticks.load(Ordering::SeqCst) > 0 && written() > 0);

            assert!(pause.set(true, Duration::from_secs(5)));
            // What it wrote before standing still may still be on its way.
            std::thread::sleep(Duration::from_millis(200));
            let still = (ticks.load(Ordering::SeqCst), written());
            // Longer than the silence it is allowed, which does not count while paused.
            std::thread::sleep(Duration::from_millis(1500));
            assert_eq!((ticks.load(Ordering::SeqCst), written()), still);
            assert!(!run.is_finished());

            assert!(!pause.set(false, Duration::from_secs(5)));
            wait(&|| ticks.load(Ordering::SeqCst) > still.0 && written() > still.1);

            assert!(pause.set(true, Duration::from_secs(5)));
            turns.stop("t");
            let end = run.join().expect("no panic");
            assert!(matches!(end, Err(RunError::Cancelled)));
            // It was let go on to hear the stop, and ended what it started.
            assert!(bye.exists());
            wait(&|| !alive(inner.load(Ordering::SeqCst)));
        });
        let _ = std::fs::remove_file(out);
        let _ = std::fs::remove_file(bye);
    }
}
