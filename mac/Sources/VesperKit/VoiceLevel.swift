import Foundation

/// Turns audio samples into the 0...1 level that moves the bubble's ring.
public enum VoiceLevel {
    public static let floorDb: Float = -50, ceilingDb: Float = -10   // normal speech (about -30 dBFS) lands near half

    /// Root mean square of the samples; 0 for none.
    public static func rms<C: Collection>(_ samples: C) -> Float where C.Element == Float {
        if samples.isEmpty { return 0 }
        return (samples.reduce(0) { $0 + $1 * $1 } / Float(samples.count)).squareRoot()
    }

    /// 0 at or below the floor, 1 at or above the ceiling, linear in dB between; NaN and negatives give 0.
    public static func level(rms: Float) -> Double {
        guard rms > 0 else { return 0 }   // false for NaN too
        let db = 20 * log10(rms)
        return Double(min(max((db - floorDb) / (ceilingDb - floorDb), 0), 1))
    }
}

/// Lets level updates through at most 30 a second.
public struct LevelThrottle: Sendable {
    public static let interval: Duration = .milliseconds(33)
    private var last: ContinuousClock.Instant?

    public init() {}

    /// True when at least `interval` has passed since the last true; `now` is any monotonic reading.
    public mutating func allow(at now: ContinuousClock.Instant) -> Bool {
        if let last, now - last < Self.interval { return false }
        last = now
        return true
    }
}
