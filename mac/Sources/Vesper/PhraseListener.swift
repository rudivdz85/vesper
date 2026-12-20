import AVFoundation
import VesperAudio
import VesperKit

/// What `Listener` reads from instead of opening its own engine.
@MainActor
protocol MicrophoneFeed: AnyObject {
    var format: AVAudioFormat { get }
    func attach(_ tap: @escaping AVAudioNodeTapBlock)   // replays everything since the question's mark first, then live buffers
    func detach()
}

/// Listens for "Hey Vesper" on this Mac's own microphone: one engine, one tap, audio in memory only. A question the
/// phrase starts reads the same audio through `MicrophoneFeed`, so the microphone is never opened twice.
@MainActor
final class PhraseListener: MicrophoneFeed {
    let format = MonoConverter.format
    private let model: URL
    private let onPhrase: (_ clip: [Float]) -> Void
    private let onFailure: () -> Void
    private let audio = PhraseAudio()
    private var engine: AVAudioEngine?
    private var engineChange: NSObjectProtocol?
    /// Moves on at every start, a restart included: a notice or buffer from before then does nothing to the current engine.
    private var session = 0
    private var changes = MicrophoneChanges()

    /// False while a question or speech is in progress: frames still flow to the attached tap.
    var detecting = true {
        didSet {
            guard detecting != oldValue else { return } // set at every rule check: the detector keeps its place
            let on = detecting
            audio.queue.sync { audio.detecting = on; audio.detector?.reset() } // a pause either way: forget the audio before it
        }
    }

    var isOpen: Bool { engine != nil }

    init(model: URL, onPhrase: @escaping (_ clip: [Float]) -> Void, onFailure: @escaping () -> Void) {
        self.model = model
        self.onPhrase = onPhrase
        self.onFailure = onFailure
        audio.listener = self
    }

    /// The built-in microphone's engine, the detector on. Throws when the model, the microphone or the engine will not start.
    func open() throws {
        guard engine == nil else { return }
        let model = model
        try audio.queue.sync { if audio.detector == nil { audio.detector = try PhraseDetector(model: model) } }
        engine = AVAudioEngine()
        changes = MicrophoneChanges()
        do { try start() } catch { close(); throw error }
    }

    /// Starts the engine on the built-in microphone under a new session. Shared by `open` and the restart after a
    /// microphone change, which keeps the ring, any attached tap and the question audio.
    private func start() throws {
        guard let engine else { throw Unavailable() }
        let node = try Self.useBuiltInMicrophone(engine)
        let source = node.inputFormat(forBus: 0) // the hardware's own format: a tap at another rate is refused
        guard let converter = MonoConverter(from: source) else { throw Unavailable() }
        session += 1
        let session = self.session
        node.installTap(onBus: 0, bufferSize: 4096, format: source, block: Self.tap(converter, audio, session))
        if let engineChange { NotificationCenter.default.removeObserver(engineChange) }
        // The notice comes on the engine's own queue, where it must not be torn down.
        engineChange = NotificationCenter.default.addObserver(forName: .AVAudioEngineConfigurationChange, object: engine, queue: nil) { [weak self] _ in
            Task { @MainActor in self?.changed(session: session) }
        }
        audio.queue.sync {
            audio.buffers.resume(session: session)
            audio.lastBuffer = .now
        }
        try engine.start()
    }

    /// An open engine that has delivered nothing for 10 s stopped without a notice: closed and reported as a failure, after
    /// which the rule opens it again.
    func checkDelivering() {
        guard engine != nil, WakeRule.microphoneSilent(lastBuffer: audio.queue.sync { audio.lastBuffer }, now: .now) else { return }
        logLine("the microphone delivered nothing for 10 seconds")
        failNow()
    }

    /// The engine stopped itself for a new microphone configuration (a device, its format, sleep): Apple's contract is to
    /// read the format again and start again. Only a restart that fails, or changes that keep coming, count as a failure.
    private func changed(session: Int) {
        guard current(session), let engine else { return } // a second notice for a change already handled
        guard changes.restarts(at: .now) else { return failNow() }
        engine.stop()
        engine.inputNode.removeTap(onBus: 0)
        do {
            try start()
            logLine(#"listening for "Hey Vesper" again after the microphone changed"#)
        } catch {
            failNow()
        }
    }

    /// Engine stopped, buffers emptied, any attached tap let go.
    func close() {
        guard let engine else { return }
        if let engineChange { NotificationCenter.default.removeObserver(engineChange) }
        engineChange = nil
        engine.inputNode.removeTap(onBus: 0)
        engine.stop()
        self.engine = nil
        audio.queue.sync { audio.close() }
    }

    func attach(_ tap: @escaping AVAudioNodeTapBlock) { audio.queue.sync { audio.attach(tap) } }

    func detach() { audio.queue.sync { audio.buffers.detach() } }

    /// 16 kHz mono from the question's mark on, never the phrase; emptied by the call.
    func takeQuestionAudio() -> [Float] { audio.queue.sync { audio.buffers.takeQuestion() } }

    /// The question's last `count` samples at 16 kHz mono, left in place for `takeQuestionAudio`.
    func peekQuestionAudio(last count: Int) -> [Float] { audio.queue.sync { audio.buffers.peekQuestion(last: count) } }

    /// Forgets the audio heard so far, so nothing from before now is replayed (her own voice, for a follow-up).
    func forget() { audio.queue.sync { audio.buffers.forget() } }

    /// A follow-up starts here: what is said while the Listener starts is kept for it. The phrase marks its own question.
    func startQuestion() { audio.queue.sync { audio.buffers.mark(phrase: false) } }

    /// Drops a question no Listener took: the phrase did not wake her, or the question ended before the Listener started.
    func dropQuestion() { audio.queue.sync { audio.buffers.unmark() } }

    /// Only from the engine that is open now: nothing after a close, nothing from an engine since replaced.
    private func current(_ session: Int) -> Bool { engine != nil && session == self.session }

    /// A detection from an engine since restarted wakes nothing, and its marked question is dropped (closing empties it).
    fileprivate func heard(_ clip: [Float], session: Int) { if current(session) { onPhrase(clip) } else { dropQuestion() } }

    fileprivate func fail(session: Int) {
        guard current(session) else { return } // from an engine since closed or restarted
        failNow()
    }

    private func failNow() {
        close()
        onFailure()
    }

    struct Unavailable: Error {}

    /// Points `engine`'s input at the built-in microphone and returns it. Also how voice registration records, because a
    /// voice print mostly reflects the microphone it was made on.
    static func useBuiltInMicrophone(_ engine: AVAudioEngine) throws -> AVAudioInputNode {
        guard let device = Surroundings.builtInMicrophone() else { throw Unavailable() }
        let node = engine.inputNode
        // Moved only when it is on another input, and not when that input is the built-in one: moving the engine off its
        // device makes macOS post a configuration change right after it starts, so a restart that moved it again would
        // loop (headphones as the default input). Never another input: a Bluetooth headset would drop to call quality.
        if node.auAudioUnit.deviceID != device, (try? AudioHardwareSystem.shared.defaultInputDevice?.id) != device {
            try node.auAudioUnit.setDeviceID(device)
        }
        return node
    }

    /// Runs on the audio thread, so it is made outside the main actor: it converts, then hands over to the queue.
    private nonisolated static func tap(_ converter: MonoConverter, _ audio: PhraseAudio, _ session: Int) -> AVAudioNodeTapBlock {
        { buffer, _ in
            let samples = converter.convert(buffer)
            audio.queue.async { audio.take(samples, session: session) }
        }
    }
}

/// Everything the tap hands over, touched only on `queue`: `PhraseDetector` is not Sendable and its calls must not overlap.
/// The bookkeeping (the ring, the replay, the question audio, which engine counts) is `PhraseBuffers`, tested in VesperKit.
private final class PhraseAudio: @unchecked Sendable {
    let queue = DispatchQueue(label: "app.vesper.phrase")
    weak var listener: PhraseListener?
    var detector: PhraseDetector?
    var detecting = true
    var buffers = PhraseBuffers<AVAudioNodeTapBlock>()
    /// When the current engine started or last delivered a buffer.
    var lastBuffer = ContinuousClock.now

    /// Takes nothing more; buffers emptied, any attached tap let go.
    func close() {
        buffers.close()
        detector?.reset()
    }

    /// The tap hears everything since the question's mark first, then live buffers.
    func attach(_ tap: @escaping AVAudioNodeTapBlock) { play(buffers.attach(tap), to: tap) }

    /// One tap buffer at 16 kHz mono from `session`'s engine; nil when its conversion failed.
    func take(_ samples: [Float]?, session: Int) {
        guard buffers.takes(from: session) else { return } // from an engine already closed or replaced
        lastBuffer = .now
        guard let samples else { return failed(session) }
        if let tap = buffers.take(samples) { play(samples, to: tap) }
        guard detecting, let detector else { return }
        do {
            guard try detector.score(MonoConverter.int16(samples)) >= PhraseDetector.threshold else { return }
            detector.reset()
            // The question starts now, before the voice check and the Listener's start, so nothing said after the
            // phrase is lost however long they take. Dropped by the app if she does not wake.
            buffers.mark(phrase: true)
            let clip = buffers.lastTwoSeconds
            Task { @MainActor [listener] in listener?.heard(clip, session: session) }
        } catch {
            failed(session)
        }
    }

    private func failed(_ session: Int) {
        buffers.stop() // nothing more until the app closes and opens it again
        Task { @MainActor [listener] in listener?.fail(session: session) }
    }

    private func play(_ samples: [Float], to tap: AVAudioNodeTapBlock) {
        guard let buffer = MonoConverter.buffer(samples) else { return }
        tap(buffer, AVAudioTime(hostTime: mach_absolute_time()))
    }
}
