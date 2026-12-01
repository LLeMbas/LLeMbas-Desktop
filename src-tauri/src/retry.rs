//! When to try a lost connection again: the one schedule every LLeMbas product keeps. One second,
//! doubling to a minute, each wait moved by up to a fifth either way so that the clients of a
//! server that restarted do not all come back in the same second; and the waits start over only
//! once a connection has held for half a minute -- one that opens and drops at once is still
//! failing, however often it opens.

use std::time::Duration;

use crate::random;

/// The first wait.
pub const FIRST: Duration = Duration::from_secs(1);
/// The longest one.
pub const LONGEST: Duration = Duration::from_secs(60);
/// How long a connection must have held for the waits to start over.
pub const HEALTHY: Duration = Duration::from_secs(30);

/// The waits of one connection that is kept open: ask `after` each time it is lost.
pub struct Backoff {
    next: Duration,
}

impl Default for Backoff {
    fn default() -> Self {
        Backoff { next: FIRST }
    }
}

impl Backoff {
    /// How long to wait now, after a connection that held for `lived` (nothing: it never
    /// opened).
    pub fn after(&mut self, lived: Duration) -> Duration {
        jitter(self.plain(lived), random::unit())
    }

    /// The same before its jitter.
    fn plain(&mut self, lived: Duration) -> Duration {
        if lived >= HEALTHY {
            self.next = FIRST;
        }
        let wait = self.next;
        self.next = (wait * 2).min(LONGEST);
        wait
    }
}

/// `wait` moved by up to a fifth either way: `at`, from 0 to 1, is where in that span.
fn jitter(wait: Duration, at: f64) -> Duration {
    wait.mul_f64(0.8 + 0.4 * at.clamp(0.0, 1.0))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_waits_double_from_a_second_to_a_minute() {
        let mut b = Backoff::default();
        let waits: Vec<u64> = (0..8).map(|_| b.plain(Duration::ZERO).as_secs()).collect();
        assert_eq!(waits, [1, 2, 4, 8, 16, 32, 60, 60]);
    }

    #[test]
    fn only_a_connection_that_held_starts_the_waits_over() {
        let mut b = Backoff::default();
        for _ in 0..4 {
            b.plain(Duration::ZERO);
        }
        // It opened and dropped again within the half minute: still failing.
        assert_eq!(b.plain(Duration::from_secs(29)), Duration::from_secs(16));
        assert_eq!(b.plain(HEALTHY), FIRST);
        assert_eq!(b.plain(Duration::ZERO), Duration::from_secs(2));
    }

    #[test]
    fn a_wait_is_moved_by_at_most_a_fifth() {
        let ten = Duration::from_secs(10);
        // (To the millisecond: the arithmetic is in floating point.)
        let ms = |d: Duration| (d.as_secs_f64() * 1000.0).round() as u64;
        assert_eq!(ms(jitter(ten, 0.0)), 8_000);
        assert_eq!(ms(jitter(ten, 0.5)), 10_000);
        assert_eq!(ms(jitter(ten, 1.0)), 12_000);
        assert_eq!(ms(jitter(ten, 7.0)), 12_000);
        assert_eq!(ms(jitter(ten, -1.0)), 8_000);
        let mut b = Backoff::default();
        for _ in 0..64 {
            let wait = ms(b.after(Duration::ZERO));
            assert!((800..=72_000).contains(&wait), "{wait}");
        }
    }
}
