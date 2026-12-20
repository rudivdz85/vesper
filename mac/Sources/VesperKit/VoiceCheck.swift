import Foundation

public struct RegisteredVoice: Codable, Equatable, Sendable {
    public let name: String
    public let fingerprint: [Float]
    public init(name: String, fingerprint: [Float]) { self.name = name; self.fingerprint = fingerprint }
}

/// The rules for deciding whether a voice print belongs to a registered voice. The prints themselves are made on the Mac
/// (VesperAudio); this file only compares and stores them. Prints live in the Keychain under `service`, never under
/// `app.vesper.secrets`, because everything under that service is handed to the core at launch.
public enum VoiceCheck {
    public static let service = "app.vesper.voices", account = "voices"
    // The three values below are tuned on LibriSpeech test-clean (40 speakers); tools/voice-check/README.md has the rates.
    // Re-run the tuning (VoiceTuning.swift) if FluidAudio or its models change.
    /// Shortest speech the check will judge; anything shorter scores nil and never passes. FluidAudio's own minimum is 1 s.
    public static let minimumSpeech: Duration = .seconds(1)
    /// Whether a 16 kHz clip of `count` samples is long enough to judge; a shorter one scores nil.
    public static func longEnough(samples count: Int) -> Bool { .seconds(Double(count) / 16_000) >= minimumSpeech }
    /// Loose: only rules out clearly other voices before the phrase is accepted.
    public static let phraseThreshold: Float = 0.26
    /// Strict: the voice must be a registered one before a question is answered.
    public static let questionThreshold: Float = 0.37

    /// Cosine similarity; 0 for empty, mismatched or silent (all-zero) prints.
    public static func similarity(_ a: [Float], _ b: [Float]) -> Float {
        guard !a.isEmpty, a.count == b.count else { return 0 }
        var dot: Float = 0, na: Float = 0, nb: Float = 0
        for i in a.indices { dot += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i] }
        guard na > 0, nb > 0 else { return 0 }
        return dot / (na.squareRoot() * nb.squareRoot())
    }

    public static func best(_ fingerprint: [Float], among voices: [RegisteredVoice]) -> Float {
        voices.map { similarity(fingerprint, $0.fingerprint) }.max() ?? 0
    }

    /// A nil score means the speech was too short to judge, which never passes.
    public static func passes(score: Float?, threshold: Float) -> Bool {
        guard let score else { return false }
        return score >= threshold
    }

    /// Element-wise mean of equal-length prints (registration averages its five sentences).
    public static func average(_ prints: [[Float]]) -> [Float] {
        guard let first = prints.first else { return [] }
        var sum = [Float](repeating: 0, count: first.count)
        for p in prints where p.count == first.count { for i in p.indices { sum[i] += p[i] } }
        return sum.map { $0 / Float(prints.count) }
    }

    /// JSON for the Keychain, or nil when it cannot be made (JSONEncoder throws on a NaN or infinite print). Callers must
    /// not save on nil: an empty list here would wipe the registered voices.
    public static func encode(_ voices: [RegisteredVoice]) -> String? {
        (try? JSONEncoder().encode(voices)).flatMap { String(data: $0, encoding: .utf8) }
    }

    public static func decode(_ s: String) -> [RegisteredVoice] {
        (try? JSONDecoder().decode([RegisteredVoice].self, from: Data(s.utf8))) ?? []
    }
}
