import Foundation

public enum SendSchedule {
    /// Seconds to the next calendar send. `failures` counts the sends that failed in a row, the latest included:
    /// 0 is a success (the 15-minute tick), n is the backoff delay for the n-th failure.
    public static func nextDelay(afterFailures failures: Int) -> TimeInterval {
        failures <= 0 ? 15 * 60 : Backoff.delay(afterFailures: failures - 1)
    }
}
