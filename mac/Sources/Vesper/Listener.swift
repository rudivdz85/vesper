import AVFoundation
import Speech
import VesperKit

/// Hears one question while the key is held, or from a `MicrophoneFeed` (the phrase listener's microphone), on this Mac,
/// with Apple's SpeechAnalyzer. Each `start` ends in exactly one ending event (`.final` or `.failed`), in the order the runs started;
/// after its ending, a run says nothing more.
@MainActor
final class Listener {
    private enum Phase { case idle, starting, listening }
    /// How long a stopped run may take to finish its text. Every later ending, and the next `.listening`, waits behind it.
    private static let endingLimit: Duration = .seconds(5)

    private let onEvent: (VoiceEvent) -> Void
    /// The owner's loudness, 0...1, for the voice bubble. On the main actor, at most 30 a second.
    private let onLevel: (Double) -> Void
    private var throttle = LevelThrottle()
    /// A new one for each hold (made in `begin`), so a changed input device is never read through an old engine.
    private var engine = AVAudioEngine()
    /// The run's shared microphone instead of `engine`; it ends only through `stopAndSend` or a failure, like a hold.
    private var feed: MicrophoneFeed?
    private var phase = Phase.idle
    /// The current run. It moves on at every start, every ending and every hand-off, so an older run goes quiet.
    private var run = 0
    private var input: AsyncStream<AnalyzerInput>.Continuation?
    private var analyzer: SpeechAnalyzer?
    /// The run's transcript once its results end; nil if they failed.
    private var results: Task<Transcript?, Never>?
    /// The last ending decided. Each ending waits for the one before it; a new `.listening` waits for them all.
    private var endings: Task<Void, Never>?
    /// The last run whose microphone delivered sound to the analyzer.
    private var sounded = 0
    private var downloading = false
    private var downloadFailed = false

    var isListening: Bool { phase == .listening }

    init(onEvent: @escaping (VoiceEvent) -> Void, onLevel: @escaping (Double) -> Void = { _ in }) {
        self.onEvent = onEvent
        self.onLevel = onLevel
    }

    func start(feed: MicrophoneFeed? = nil) {
        stopAndSend() // never drop a run without its ending
        run += 1
        phase = .starting
        let id = run
        switch AVCaptureDevice.authorizationStatus(for: .audio) {
        case .authorized: Task { await begin(id, feed) }
        case .notDetermined: // macOS asks; this hold cannot listen, so it ends now and says what to do
            end(.failed(VoiceSentence.allowMicrophone), id)
            Task { _ = await AVCaptureDevice.requestAccess(for: .audio) }
        default: end(.failed(VoiceSentence.noMicrophone), id)
        }
    }

    func stopAndSend() {
        switch phase {
        case .idle: return
        case .starting: end(.failed(VoiceSentence.nothingHeard), run)
        case .listening:
            // Let go before any sound arrived: the analyzer has nothing to finish and would only wait out the limit.
            guard sounded == run else { return end(.failed(VoiceSentence.nothingHeard), run) }
            guard let analyzer, let results else { return end(.failed(VoiceSentence.unavailable), run) } // both are set before `.listening`
            silence()
            self.analyzer = nil
            // Handed to its ending, which still goes out if she holds again meanwhile; its later `.heard` do not.
            run += 1
            phase = .idle
            send {
                // Two plain tasks race: the finished text (nil if it failed) and the time limit (nil). The first value wins;
                // the loser's yield is dropped, never a second resume. A task group would wait for a stuck engine.
                let (first, answer) = AsyncStream.makeStream(of: VoiceEvent?.self)
                Task {
                    let finished = (try? await analyzer.finalizeAndFinishThroughEndOfInput()) != nil
                    answer.yield(finished ? await results.value?.ending : nil) // the last results land first
                }
                let timer = Task {
                    try await Task.sleep(for: Self.endingLimit)
                    answer.yield(nil)
                }
                for await winner in first {
                    timer.cancel()
                    answer.finish()
                    if let winner { return winner }
                    break
                }
                Task { await analyzer.cancelAndFinishNow() } // not awaited: it could be stuck too
                logLine("speech to text failed")
                return .failed(VoiceSentence.unavailable)
            }
        }
    }

    private func begin(_ id: Int, _ feed: MicrophoneFeed?) async {
        do {
            if downloadFailed { downloadFailed = false; return end(.failed(VoiceSentence.unavailable), id) }
            var found: Locale?
            for locale in speechLocales where found == nil { found = await SpeechTranscriber.supportedLocale(equivalentTo: locale) }
            guard let locale = found else { return end(.failed(VoiceSentence.unavailable), id) }
            let transcriber = SpeechTranscriber(locale: locale, transcriptionOptions: [], reportingOptions: [.volatileResults], attributeOptions: [])
            // The Mac's installed list, as Apple's sample checks it. The app's own status and installation request are
            // not to be trusted on macOS 26: both said "not installed" for a model on the Mac, and the analyzer runs on it.
            let installed = await SpeechTranscriber.installedLocales.map { $0.identifier(.bcp47) }
            if !installed.contains(locale.identifier(.bcp47)),
               let request = try await AssetInventory.assetInstallationRequest(supporting: [transcriber]) {
                if !downloading { download(request) }
                return end(.failed(VoiceSentence.gettingReady), id)
            }
            guard let format = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [transcriber]) else {
                return end(.failed(VoiceSentence.unavailable), id)
            }
            let (stream, input) = AsyncStream.makeStream(of: AnalyzerInput.self)
            let analyzer = SpeechAnalyzer(modules: [transcriber])
            try await analyzer.start(inputSequence: stream)
            await endings?.value // the last question's ending reaches the page before this run's `.listening`
            // Let go while it was getting ready: the release already ended this run, from `.starting`.
            guard run == id else { return await analyzer.cancelAndFinishNow() }
            self.analyzer = analyzer
            engine = AVAudioEngine() // in the same step as `input`, so `silence()` acts on the engine or feed the tap goes on
            self.feed = feed
            self.input = input
            results = Task {
                var transcript = Transcript()
                do {
                    for try await result in transcriber.results {
                        transcript.apply(String(result.text.characters), isFinal: result.isFinal)
                        if run == id { onEvent(.heard(transcript.text)) }
                    }
                    return transcript
                } catch {
                    fail(id) // still listening: ends it now; handed off: its ending reports it
                    return nil
                }
            }
            let source = feed?.format ?? engine.inputNode.outputFormat(forBus: 0)
            guard let tap = Self.tap(from: source, to: format, into: input, failing: self, run: id) else { return fail(id) }
            if let feed {
                feed.attach(tap)
            } else {
                engine.inputNode.installTap(onBus: 0, bufferSize: 4096, format: source, block: tap)
                try engine.start()
            }
            phase = .listening
            onEvent(.listening)
        } catch {
            fail(id)
        }
    }

    private func download(_ request: AssetInstallationRequest) {
        downloading = true
        Task.detached {
            let failed = (try? await request.downloadAndInstall()) == nil
            await MainActor.run {
                self.downloading = false
                self.downloadFailed = failed
            }
        }
    }

    private func fail(_ id: Int) {
        guard run == id, phase != .idle else { return }
        logLine("speech to text failed")
        end(.failed(VoiceSentence.unavailable), id)
    }

    /// The one ending of run `id`; nothing once that run is over.
    private func end(_ event: VoiceEvent, _ id: Int) {
        guard run == id, phase != .idle else { return }
        silence()
        if let analyzer { Task { await analyzer.cancelAndFinishNow() } }
        analyzer = nil
        run += 1
        phase = .idle
        send { event }
    }

    /// Emits endings in the order they were decided, even when one takes a while to work out.
    private func send(_ ending: @escaping () async -> VoiceEvent) {
        let previous = endings
        endings = Task {
            let event = await ending()
            await previous?.value
            onEvent(event)
        }
    }

    /// Microphone off (or the feed let go), input closed. The analyzer then finishes what it already has.
    private func silence() {
        guard let input else { return }
        if let feed {
            feed.detach()
        } else {
            engine.inputNode.removeTap(onBus: 0)
            engine.stop()
        }
        feed = nil
        input.finish()
        self.input = nil
    }

    /// The tap runs on the audio thread, so it is made outside the main actor and touches only what it captures.
    /// It converts each buffer to the analyzer's format, as `bestAvailableAudioFormat` asks; a failed conversion
    /// ends the run through `fail`. Nil when there is no usable input.
    private nonisolated static func tap(from source: AVAudioFormat, to target: AVAudioFormat,
                                        into input: AsyncStream<AnalyzerInput>.Continuation,
                                        failing listener: Listener, run id: Int) -> AVAudioNodeTapBlock? {
        guard source.sampleRate > 0, source.channelCount > 0, let converter = AVAudioConverter(from: source, to: target) else { return nil }
        converter.primeMethod = .none // live input: no leading silence, no drift
        let ratio = target.sampleRate / source.sampleRate
        nonisolated(unsafe) var first = true // only the audio thread touches it, one buffer at a time
        return { buffer, _ in
            let capacity = AVAudioFrameCount((Double(buffer.frameLength) * ratio).rounded(.up))
            guard let converted = AVAudioPCMBuffer(pcmFormat: target, frameCapacity: capacity) else { return }
            nonisolated(unsafe) let buffer = buffer
            nonisolated(unsafe) var given = false
            // The converter may ask more than once; it gets this one buffer, then "no data now" until the next tap.
            let status = converter.convert(to: converted, error: nil) { _, status in
                status.pointee = given ? .noDataNow : .haveData
                defer { given = true }
                return given ? nil : buffer
            }
            if status == .error {
                Task { @MainActor in listener.fail(id) } // guarded by run: repeats do nothing
            } else if converted.frameLength > 0 {
                input.yield(AnalyzerInput(buffer: converted))
                if let samples = buffer.floatChannelData { // only the 0...1 level leaves the audio thread
                    let level = VoiceLevel.level(rms: VoiceLevel.rms(UnsafeBufferPointer(start: samples[0], count: Int(buffer.frameLength))))
                    Task { @MainActor in if listener.run == id, listener.throttle.allow(at: .now) { listener.onLevel(level) } }
                }
                if first {
                    first = false
                    Task { @MainActor in if listener.run == id { listener.sounded = id } }
                }
            }
        }
    }
}
