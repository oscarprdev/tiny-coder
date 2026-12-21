//! The agent turns that are running, so the user can stop one. Plain Rust, no Tauri types.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};

/// One stop flag per thread with a turn running; the turn checks it while it works.
#[derive(Default)]
pub struct TurnRegistry {
    running: Mutex<HashMap<String, Arc<AtomicBool>>>,
}

impl TurnRegistry {
    fn lock(&self) -> MutexGuard<'_, HashMap<String, Arc<AtomicBool>>> {
        // A flag map has no invariant a panic could break, so a poisoned lock is still usable.
        self.running.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Registers a turn for the thread and returns its stop flag. A turn the thread
    /// still had running is told to stop: one thread never works on two at once.
    pub fn begin(&self, thread_id: &str) -> Arc<AtomicBool> {
        let flag = Arc::new(AtomicBool::new(false));
        if let Some(old) = self.lock().insert(thread_id.to_string(), flag.clone()) {
            old.store(true, Ordering::SeqCst);
        }
        flag
    }

    /// Tells the thread's running turn to stop. Nothing happens when none is running.
    pub fn stop(&self, thread_id: &str) {
        if let Some(flag) = self.lock().get(thread_id) {
            flag.store(true, Ordering::SeqCst);
        }
    }

    /// Forgets a finished turn, unless a newer one has taken its place.
    pub fn finish(&self, thread_id: &str, flag: &Arc<AtomicBool>) {
        let mut running = self.lock();
        if running.get(thread_id).is_some_and(|f| Arc::ptr_eq(f, flag)) {
            running.remove(thread_id);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stop_and_replace_set_the_flag() {
        let turns = TurnRegistry::default();
        let first = turns.begin("t");
        turns.stop("t");
        assert!(first.load(Ordering::SeqCst));
        let second = turns.begin("t");
        let third = turns.begin("t");
        assert!(second.load(Ordering::SeqCst));
        assert!(!third.load(Ordering::SeqCst));
        turns.finish("t", &second);
        turns.stop("t");
        assert!(third.load(Ordering::SeqCst));
    }
}
