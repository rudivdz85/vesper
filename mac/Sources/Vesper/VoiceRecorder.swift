import AVFoundation
import VesperAudio
import VesperKit

/// Records one registration sentence from the built-in microphone into memory, as 16 kHz mono (`MonoConverter`, as the phrase
/// listener does). The audio is never written, logged or sent; the caller turns it into a print and lets go of it.
@MainActor
final class VoiceRecorder {
    /// The sentence the page shows for a failure.
    struct Failure: Error { let sentence: String }
    static let notHeard = "I did not hear enough. Read the sentence again."
    /// A microphone that delivers nothing ends the recording at this, a little past the longest sentence.
    private static let giveUp: Duration = .seconds(12)

    private var recording = false

    func record() async throws -> [Float] {
        guard !recording else { throw Failure(sentence: Self.notHeard) }
        switch AVCaptureDevice.authorizationStatus(for: .audio) {
        case .authorized: break
        case .notDetermined: // macOS asks; this sentence cannot be recorded
            Task { _ = await AVCaptureDevice.requestAccess(for: .audio) }
            throw Failure(sentence: VoiceSentence.allowMicrophone)
        default: throw Failure(sentence: VoiceSentence.noMicrophone)
        }
        recording = true
        defer { recording = false }

        let engine = AVAudioEngine()
        let node: AVAudioInputNode
        do { node = try PhraseListener.useBuiltInMicrophone(engine) } catch { throw Failure(sentence: WakeRule.problem(.noBuiltInMicrophone)!) }
        let source = node.inputFormat(forBus: 0)
        guard let converter = MonoConverter(from: source) else { throw Failure(sentence: VoiceSentence.noMicrophone) }
        let (chunks, feed) = AsyncStream.makeStream(of: [Float].self)
        node.installTap(onBus: 0, bufferSize: 4096, format: source, block: Self.tap(converter, feed))
        do { try engine.start() } catch {
            node.removeTap(onBus: 0)
            throw Failure(sentence: VoiceSentence.noMicrophone)
        }
        let timeout = Task { try await Task.sleep(for: Self.giveUp); feed.finish() }
        var capture = VoiceCapture()
        for await chunk in chunks {
            capture.add(chunk)
            if capture.isDone { break }
        }
        timeout.cancel()
        feed.finish()
        node.removeTap(onBus: 0)
        engine.stop()
        guard capture.heardEnough else { throw Failure(sentence: Self.notHeard) }
        return capture.clip
    }

    /// Runs on the audio thread, so it is made outside the main actor.
    private nonisolated static func tap(_ converter: MonoConverter, _ feed: AsyncStream<[Float]>.Continuation) -> AVAudioNodeTapBlock {
        { buffer, _ in
            if let samples = converter.convert(buffer) { feed.yield(samples) }
        }
    }
}
