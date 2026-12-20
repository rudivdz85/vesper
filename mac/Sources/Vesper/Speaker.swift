import AVFoundation
import VesperKit

/// Vesper's one voice: answers and notifications, one at a time, in a Genesis voice or the Mac's.
/// Spoken text is never logged, and audio is only ever in memory.
@MainActor
final class Speaker {
    private let token: String
    private let genesis: GenesisSpeech
    private let surroundings: Surroundings
    private let session = URLSession(configuration: .ephemeral)
    private var queue = SpeechQueue()
    /// Moves on whenever an item starts or stops: an older item's awaits and callbacks then do nothing,
    /// because `SpeechQueue.finished()` cannot tell which item finished.
    private var turn = 0
    private var task: Task<Void, Never>?
    private var engine: AVAudioEngine?
    private var engineChange: NSObjectProtocol?
    private var synthesizer: AVSpeechSynthesizer?
    private var synthesizerEnd: SpeechEnd?
    /// The acknowledgement lines, recorded in one voice and kept in memory only.
    private var acknowledgements: (voice: String, sampleRate: Double, lines: [[Float]])?
    private var lastLine: Int?
    private var acknowledgementWait: Task<Void, Never>?
    private var recording = false
    /// A line was skipped for want of lines in the current voice: record them once the speaker is idle, when Genesis is free.
    private var recordWhenIdle = false
    private var throttle = LevelThrottle()

    /// What the voice bubble needs: an answer's first sound, refusals, levels, and the speaker going idle. On the main actor.
    var onEvent: (SpeakerEvent) -> Void = { _ in }

    /// From the gate's yes until the speech ends or is stopped, the wait for Genesis's first audio included.
    private(set) var isSpeaking = false { didSet { if isSpeaking != oldValue { onSpeakingChanged() } } }
    /// Every change of `isSpeaking`, the Mac's voice included, which sends no levels. Must not call back into the speaker.
    var onSpeakingChanged: () -> Void = {}

    var listening = false {
        didSet { if listening { stop() } }
    }

    /// Set by the app from a wake question's send until its answer's speech ends or is refused: that answer and its
    /// acknowledgement follow a passed voice check, so a locked screen does not silence them (spec 5.8).
    var answeringCheckedVoice = false

    init(token: String, genesis: GenesisSpeech, surroundings: Surroundings) {
        self.token = token
        self.genesis = genesis
        self.surroundings = surroundings
    }

    func say(_ text: String, kind: SpeechKind) {
        if kind == .answer { acknowledgementWait?.cancel() } // the answer is here: no line after it
        guard !listening else { // what arrives while she listens is never spoken, even if the key is let go meanwhile
            if kind == .answer { onEvent(.answerRefused(.listening)) }
            return logRefusal(.listening)
        }
        if queue.add(SpeechItem(text: text, kind: kind)) { start(queue.current) }
    }

    /// Says one acknowledgement after `delay`, unless the answer, a new hold or a stop comes first.
    func acknowledge(after delay: Duration) {
        acknowledgementWait?.cancel()
        acknowledgementWait = Task { [weak self] in
            try? await Task.sleep(for: delay)
            guard !Task.isCancelled, let self else { return }
            let i = Acknowledgement.pick(after: lastLine)
            lastLine = i
            say(Acknowledgement.lines[i], kind: .acknowledgement)
        }
    }

    /// Records the lines in the voice from Settings, unless they are ready, being recorded, or the voice is the Mac's.
    /// At login Genesis may still be starting, so a recording it fails is tried again a few times.
    func prepareAcknowledgements() async {
        var failures = 0
        while await !recordAcknowledgements() {
            guard let wait = Acknowledgement.retryDelay(afterFailures: failures) else { return logLine("Vesper could not record her acknowledgements") }
            failures += 1
            try? await Task.sleep(for: wait)
        }
    }

    /// False only when Genesis did not give all six lines.
    private func recordAcknowledgements() async -> Bool {
        guard !recording, let settings = await readSettings(), !settings.voice.isEmpty,
              acknowledgements?.voice != settings.voice, !recording else { return true } // checked again after the await
        recording = true
        defer { recording = false }
        var lines: [[Float]] = [], rate: Double?
        for text in Acknowledgement.lines {
            guard let line = await genesis.record(text: text, voiceId: settings.voice), rate == nil || rate == line.sampleRate else { return false }
            rate = line.sampleRate
            lines.append(line.samples)
        }
        // Lines in a voice changed meanwhile are dropped; the next acknowledgement asks again.
        guard let rate, await readSettings()?.voice == settings.voice else { return true }
        acknowledgements = (settings.voice, rate, lines)
        logLine("Vesper recorded her acknowledgements")
        return true
    }

    /// One fixed line per silent item, so the owner can tell later why Vesper said nothing. Never the item's text.
    private func logRefusal(_ why: SpeechRefusal) {
        switch why {
        case .settingsUnreadable: logLine("Vesper stayed silent: could not read the voice settings")
        case .switchOff: logLine("Vesper stayed silent: that kind of speech is switched off")
        case .screenLocked: logLine("Vesper stayed silent: the screen is locked or its state is unknown")
        case .microphoneInUse: logLine("Vesper stayed silent: another app is using the microphone or that is unknown")
        case .calendarBusy: logLine("Vesper stayed silent: a calendar event is on or the calendar is unknown")
        case .listening: logLine("Vesper stayed silent: she is listening")
        }
    }

    func stop() {
        acknowledgementWait?.cancel()
        queue.clear()
        halt()
        onEvent(.idle)
    }

    /// Stops whatever plays, then plays `item`.
    private func start(_ item: SpeechItem?) {
        halt()
        guard let item else { // the queue ran dry
            onEvent(.idle)
            if recordWhenIdle { recordWhenIdle = false; Task { await prepareAcknowledgements() } }
            return
        }
        let id = turn
        task = Task { await speak(item, id) }
    }

    private func ended(_ id: Int) {
        guard id == turn else { return }
        start(queue.finished())
    }

    private func halt() {
        turn += 1
        isSpeaking = false
        task?.cancel() // a cancelled `GenesisSpeech.open` or chunk loop ends Genesis's request
        engine?.mainMixerNode.removeTap(onBus: 0)
        engine?.stop()
        if let engineChange { NotificationCenter.default.removeObserver(engineChange) }
        synthesizer?.stopSpeaking(at: .immediate)
        task = nil
        engine = nil
        engineChange = nil
        synthesizer = nil
        synthesizerEnd = nil
    }

    /// The voice settings, or nil when they cannot be read, which keeps her silent.
    func readSettings() async -> VoiceSettings? {
        var request = URLRequest(url: URL(string: Bridge.base + "/api/settings")!)
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        request.timeoutInterval = 5
        let answer = try? await session.data(for: request)
        return (answer?.1 as? HTTPURLResponse)?.statusCode == 200 ? answer.flatMap { VoiceSettings.decode($0.0) } : nil
    }

    private func speak(_ item: SpeechItem, _ id: Int) async {
        let settings = await readSettings()
        guard id == turn else { return }
        // Read after the await, so a lock, a call or a hold that began meanwhile counts.
        let conditions = SpeechConditions(settings: settings, screenLocked: surroundings.screenLocked, microphoneInUse: surroundings.microphoneInUse(),
                                          calendarBusy: item.kind == .notification ? surroundings.calendarBusy() : nil, listening: listening,
                                          checkedVoice: answeringCheckedVoice) // the gate applies it to answers and acknowledgements only
        let refusal = SpeechGate.refusal(item.kind, conditions)
        guard refusal == nil, let settings else {
            if let refusal, item.kind != .acknowledgement { // its answer's own refusal says why
                logRefusal(refusal)
                if item.kind == .answer { onEvent(.answerRefused(refusal)) }
            }
            return ended(id)
        }
        if item.kind == .acknowledgement {
            // Only her recorded lines, in the voice from Settings: never the Mac's voice, never a line made now.
            guard let recorded = acknowledgements, !settings.voice.isEmpty, recorded.voice == settings.voice,
                  let i = Acknowledgement.lines.firstIndex(of: item.text) else {
                ended(id)
                recordWhenIdle = !settings.voice.isEmpty // set after `ended`, so the recording waits for the answer to be spoken
                return
            }
            isSpeaking = true
            let line = recorded.lines[i]
            return await play((recorded.sampleRate, AsyncThrowingStream { $0.yield(line); $0.finish() }), id, orSay: item)
        }
        isSpeaking = true
        let stream = settings.voice.isEmpty ? nil : await genesis.open(text: item.text, voiceId: settings.voice)
        guard id == turn else { return } // stopped while Genesis was asked: not the Mac's voice either
        if let stream { await play(stream, id, orSay: item) } else { sayWithMac(item, id) }
    }

    /// Plays Genesis's chunks as they arrive. The Mac's voice stands in only when no sound could start,
    /// and never for an acknowledgement, which then ends silently.
    private func play(_ stream: (sampleRate: Double, chunks: AsyncThrowingStream<[Float], Error>), _ id: Int, orSay item: SpeechItem) async {
        guard let format = AVAudioFormat(standardFormatWithSampleRate: stream.sampleRate, channels: 1) else { return fallBack(item, id) }
        let engine = AVAudioEngine(), player = AVAudioPlayerNode()
        engine.attach(player)
        engine.connect(player, to: engine.mainMixerNode, format: format)
        // A new output device stops the engine. The notice comes on the engine's own queue, where it must not be torn down.
        engineChange = NotificationCenter.default.addObserver(forName: .AVAudioEngineConfigurationChange, object: engine, queue: nil) { [weak self] _ in
            Task { @MainActor in self?.ended(id) }
        }
        do { try engine.start() } catch { return fallBack(item, id) } // nothing was heard yet, so no words are said twice
        self.engine = engine
        engine.mainMixerNode.installTap(onBus: 0, bufferSize: 1024, format: nil, block: Self.levelTap(self, id)) // removed in `halt()`
        player.play()

        /// Plays `samples` after those already queued. `heard` runs on the audio thread once they have been heard,
        /// or now if they cannot be queued.
        func schedule(_ samples: [Float], heard: (@Sendable (AVAudioPlayerNodeCompletionCallbackType) -> Void)? = nil) {
            guard let b = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(samples.count)) else { heard?(.dataPlayedBack); return }
            b.frameLength = b.frameCapacity
            b.floatChannelData?[0].update(from: samples, count: samples.count)
            player.scheduleBuffer(b, completionCallbackType: .dataPlayedBack, completionHandler: heard)
        }
        // Each chunk plays as soon as it arrives; GenesisSpeech already groups them to about 85 ms.
        // shortcut: that grouping can hold the last ~85 ms of a burst until the next burst, so a slow voice may pause
        // mid-sentence; add a time-based flush to GenesisSpeech if the owner hears gaps.
        var sounded = false
        do {
            for try await chunk in stream.chunks where !chunk.isEmpty {
                guard id == turn else { return }
                schedule(chunk)
                // First sound, not the Genesis request, so the ring never speaks in silence.
                if !sounded, item.kind == .answer { onEvent(.answerSound(macVoice: false)) }
                sounded = true
            }
        } catch {} // cut mid-way: what arrived plays out, and the voice does not switch
        guard id == turn else { return }
        // The speech is over once its last chunk has been heard, not merely handed over: one silent frame after it says when.
        schedule([0]) { @Sendable [weak self] _ in
            Task { @MainActor in self?.ended(id) }
        }
    }

    private func fallBack(_ item: SpeechItem, _ id: Int) {
        if item.kind == .acknowledgement { ended(id) } else { sayWithMac(item, id) }
    }

    private func sayWithMac(_ item: SpeechItem, _ id: Int) {
        let synthesizer = AVSpeechSynthesizer()
        let end = SpeechEnd { [weak self] in Task { @MainActor in self?.ended(id) } }
        synthesizer.delegate = end
        synthesizer.speak(AVSpeechUtterance(string: item.text))
        if item.kind == .answer { onEvent(.answerSound(macVoice: true)) }
        self.synthesizer = synthesizer
        synthesizerEnd = end // the synthesizer holds its delegate weakly
    }

    /// The tap on what plays runs on the audio thread, so it is made outside the main actor: only the 0...1 level leaves it.
    private nonisolated static func levelTap(_ speaker: Speaker, _ id: Int) -> AVAudioNodeTapBlock {
        { buffer, _ in
            guard let samples = buffer.floatChannelData else { return }
            let level = VoiceLevel.level(rms: VoiceLevel.rms(UnsafeBufferPointer(start: samples[0], count: Int(buffer.frameLength))))
            Task { @MainActor in
                if id == speaker.turn, speaker.throttle.allow(at: .now) { speaker.onEvent(.level(level)) }
            }
        }
    }
}

/// Tells the speaker that the Mac's voice finished or was cancelled. Called on any thread.
private final class SpeechEnd: NSObject, AVSpeechSynthesizerDelegate {
    private let ended: @Sendable () -> Void
    init(_ ended: @escaping @Sendable () -> Void) { self.ended = ended }
    func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance) { ended() }
    func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didCancel utterance: AVSpeechUtterance) { ended() }
}
