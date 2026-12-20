import Foundation
import LiveKitWakeWord

/// Hears the phrase "Hey Vesper" in 16 kHz mono audio, on this Mac. The model is tools/hey-vesper-model's.
/// Calls must not overlap.
public final class PhraseDetector {
    /// 0.5 is the score the model was calibrated at. The phrase-clip voice check (`VoiceCheck.phraseThreshold`, in `WakeFlow.phrase`)
    /// stops most other voices before a wake. Eval numbers: tools/hey-vesper-model/README.md.
    public static let threshold: Float = 0.5

    private let model: WakeWordModel
    private let name: String

    /// `model`: the .onnx file; its scores are keyed by the file name without the extension.
    public init(model: URL) throws {
        name = model.deletingPathExtension().lastPathComponent
        self.model = try WakeWordModel(models: [model], sampleRate: 16_000)
    }

    /// The highest score over the audio just fed in (0 until a full step of audio has arrived). `samples`: any length.
    public func score(_ samples: [Int16]) throws -> Float { try model.predict(samples)[name] ?? 0 }

    /// Forgets the audio heard so far: after a detection or a pause.
    public func reset() { model.reset() }
}
