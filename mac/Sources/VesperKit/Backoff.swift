import Foundation

public enum Backoff {
    /// 1, 2, 4, 8, 16, then 30 seconds for every failure after that.
    public static func delay(afterFailures n: Int) -> TimeInterval { n >= 5 ? 30 : TimeInterval(1 << max(n, 0)) }

    /// A connection that stayed up 60 seconds or more starts the count over; a quicker drop keeps it, even if some data arrived.
    public static func failures(_ n: Int, afterConnectionLasting lasted: TimeInterval) -> Int { lasted >= 60 ? 0 : n }
}
