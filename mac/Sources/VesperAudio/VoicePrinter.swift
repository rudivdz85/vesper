import FluidAudio
import Foundation

/// Turns speech into a voice print: FluidAudio's 256-number WeSpeaker embedding, computed on this Mac.
public final class VoicePrinter: Sendable {
    /// FluidAudio's manager is not thread-safe; an actor makes calls run one at a time.
    private actor Worker {
        let manager = DiarizerManager()
        init(models: URL) throws {
            // Offline only: these two folders are the whole input, nothing is downloaded.
            manager.initialize(models: try DiarizerModels.load(
                localSegmentationModel: models.appendingPathComponent("pyannote_segmentation.mlmodelc"),
                localEmbeddingModel: models.appendingPathComponent("wespeaker_v2.mlmodelc")))
        }
        // shortcut: the model reads one 10 s window, so a longer clip is cut at 10 s; registration clips are 4 s.
        func print(_ samples: [Float]) throws -> [Float] { try manager.extractSpeakerEmbedding(from: samples) }
    }
    private let worker: Worker

    /// `models` holds `pyannote_segmentation.mlmodelc` and `wespeaker_v2.mlmodelc` (see mac/scripts/fetch-models.sh).
    public init(models: URL) async throws { worker = try Worker(models: models) }

    /// `samples`: 16 kHz mono. The embedding is L2-normalised, as FluidAudio gives it.
    public func fingerprint(_ samples: [Float]) async throws -> [Float] { try await worker.print(samples) }
}
