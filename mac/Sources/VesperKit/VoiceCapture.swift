import Foundation

/// One registration sentence's recording, in 16 kHz mono: waits for speech, and ends 2 s after the last of it, or at 8 s.
/// It decides only from loudness; the clip stays in memory and is never written or logged.
public struct VoiceCapture: Sendable {
    public static let rate = 16_000
    public static let silenceEnds = 2 * rate, longest = 8 * rate
    /// A chunk at or above this level (VoiceLevel's 0...1) counts as speech.
    public static let speechLevel = 0.3
    /// The print model reads one 10 s window (`VoicePrinter`).
    public static let printWindow = 10 * rate
    private static let margin = rate * 3 / 10
    /// About one microphone tap's buffer, the chunk `add` gets live.
    private static let chunk = rate / 10

    private var samples: [Float] = []
    private var spoken = 0
    private var first: Int?, last = 0

    public init() {}

    public var isDone: Bool {
        samples.count >= Self.longest || (first != nil && samples.count - last >= Self.silenceEnds)
    }

    /// Speech of at least the voice check's minimum length.
    public var heardEnough: Bool { VoiceCheck.longEnough(samples: spoken) }

    /// The speech with 0.3 s either side; empty when none was heard.
    public var clip: [Float] {
        guard let first else { return [] }
        return Array(samples[max(first - Self.margin, 0)..<min(last + Self.margin, samples.count)])
    }

    public mutating func add(_ chunk: [Float]) {
        guard !isDone, !chunk.isEmpty else { return }
        take(chunk[...])
    }

    /// A question's audio cut to its speech by the same rule, so its print is made like the registered one: 0.3 s either
    /// side, at most the print's 10 s, pauses inside kept. Nil when the speech is under the check's minimum, which never passes.
    public static func speech(in audio: [Float]) -> [Float]? {
        var capture = VoiceCapture()
        for start in stride(from: 0, to: audio.count, by: chunk) { capture.take(audio[start..<min(start + chunk, audio.count)]) }
        guard capture.heardEnough else { return nil }
        return Array(capture.clip.prefix(printWindow))
    }

    private mutating func take(_ chunk: ArraySlice<Float>) {
        samples += chunk
        guard VoiceLevel.level(rms: VoiceLevel.rms(chunk)) >= Self.speechLevel else { return }
        spoken += chunk.count
        first = first ?? samples.count - chunk.count
        last = samples.count
    }
}
