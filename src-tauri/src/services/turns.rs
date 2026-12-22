//! The agent turns that are running, so the user can stop one. Plain Rust, no Tauri types.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex, MutexGuard};
use std::time::Duration;

/// One stop flag per thread with a turn running; the turn checks it while it works.
#[derive(Default)]
pub struct TurnRegistry {
    running: Mutex<HashMap<String, Arc<AtomicBool>>>,
    ended: Condvar,
}

/// A registered turn. It is over when this is dropped, so keep it until its messages are saved.
pub struct Turn<'a> {
    registry: &'a TurnRegistry,
    thread_id: String,
    pub cancel: Arc<AtomicBool>,
}

impl Drop for Turn<'_> {
    /// Forgets the turn, unless a newer one has taken its place.
    fn drop(&mut self) {
        let mut running = self.registry.lock();
        if running
            .get(&self.thread_id)
            .is_some_and(|f| Arc::ptr_eq(f, &self.cancel))
        {
            running.remove(&self.thread_id);
        }
        self.registry.ended.notify_all();
    }
}

impl TurnRegistry {
    fn lock(&self) -> MutexGuard<'_, HashMap<String, Arc<AtomicBool>>> {
        // A flag map has no invariant a panic could break, so a poisoned lock is still usable.
        self.running.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Registers a turn for the thread. A turn the thread still had running is told to
    /// stop: one thread never works on two at once.
    pub fn begin(&self, thread_id: &str) -> Turn<'_> {
        let cancel = Arc::new(AtomicBool::new(false));
        if let Some(old) = self.lock().insert(thread_id.to_string(), cancel.clone()) {
            old.store(true, Ordering::SeqCst);
        }
        Turn {
            registry: self,
            thread_id: thread_id.to_string(),
            cancel,
        }
    }

    /// Tells the thread's running turn to stop. Nothing happens when none is running.
    pub fn stop(&self, thread_id: &str) {
        if let Some(flag) = self.lock().get(thread_id) {
            flag.store(true, Ordering::SeqCst);
        }
    }

    /// Stops every turn and waits until they are over, for `limit` at most: when the app
    /// quits, so no agent works on alone and what it did so far is saved.
    pub fn stop_all(&self, limit: Duration) {
        let running = self.lock();
        for flag in running.values() {
            flag.store(true, Ordering::SeqCst);
        }
        // Quitting goes on either way: there is nothing to do about a turn that did not end.
        let _ = self
            .ended
            .wait_timeout_while(running, limit, |running| !running.is_empty());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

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
}
