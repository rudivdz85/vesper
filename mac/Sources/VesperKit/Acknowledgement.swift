import Foundation

/// The short line Vesper says once a question asked by voice ends (the owner's choice of words, 2026-12-18).
public enum Acknowledgement {
    public static let lines = ["On it.", "One moment.", "Let me check.", "Checking now.", "Give me a second.", "Let me look into that."]

    /// How long after the key-up she speaks.
    public static let wait = Duration.milliseconds(500)

    /// A line at random, never the one used last.
    public static func pick(after last: Int?) -> Int {
        lines.indices.filter { $0 != last }.randomElement()!
    }

    /// After `n` failed recordings, the wait before trying again, or nil to give up.
    public static func retryDelay(afterFailures n: Int) -> Duration? {
        n < 5 ? .seconds(Backoff.delay(afterFailures: n)) : nil
    }

    /// How long to wait from `now`: until `wait` after the key-up, or not at all if that has passed.
    public static func delay(keyUp: ContinuousClock.Instant, now: ContinuousClock.Instant) -> Duration {
        max(.zero, keyUp + wait - now)
    }
}
