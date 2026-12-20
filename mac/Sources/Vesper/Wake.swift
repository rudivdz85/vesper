import AppKit
import AVFoundation
import IOKit.pwr_mgt
import VesperAudio
import VesperKit

/// The app side of "Hey Vesper": when she may listen for the phrase (spec 5.2), and the steps of a wake question
/// (`WakeFlow`, spec 5.1). It reads `WakeRule`'s inputs, opens and closes the phrase listener by its answer, keeps the Mac
/// from idle sleep while she listens on the charger, checks the voice, and hands each flow step to the app (`onAction`).
@MainActor
final class Wake {
    private static let recheck: Duration = .seconds(60), openRecheck: Duration = .seconds(3), tick: Duration = .milliseconds(100)
    /// The rolling owner check's period, and the window it judges (R24).
    private static let ownerCheck: Duration = .seconds(2)
    private let surroundings: Surroundings
    private let speaker: Speaker
    private let models: URL
    private lazy var phrase = PhraseListener(model: models.appendingPathComponent("hey_vesper.onnx"),
                                             onPhrase: { [weak self] in self?.phraseHeard($0) }, onFailure: { [weak self] in self?.failed() })
    /// Loaded once, when she first listens. Nil if it cannot load: every check then refuses.
    private lazy var printer: Task<VoicePrinter?, Never> = Task { [models] in
        do { return try await VoicePrinter(models: models.appendingPathComponent("voice")) } catch {
            logLine("could not load the voice check")
            return nil
        }
    }
    private let voices = Keychain(service: VoiceCheck.service)
    /// The registered voices as last stored: the Keychain is read at launch and after a save or removal, not at every check.
    private var registered: [RegisteredVoice] = []
    private let recorder = VoiceRecorder()
    private var printsMade: [Int: [Float]] = [:] // this registration's prints by sentence; memory only
    /// Registering holds the microphone like a hold does: the phrase is not listened for. It lets go on its own if the
    /// owner walks away from the sentences.
    private var registering = false { didSet { update() } }
    private var registeringTimer: Task<Void, Never>?
    private var settings: VoiceSettings?
    private var settingsRead: Task<Void, Never>?
    private var brake = FailureBrake()
    /// The refusal last logged: `.some(nil)` is "listening", `nil` is nothing logged yet.
    private var logged: WakeRefusal??
    private var assertion: IOPMAssertionID?
    private var heldAt = ContinuousClock.now
    private var flow = WakeFlow()
    private var clock: Task<Void, Never>?
    private var openWatch: Task<Void, Never>?
    /// Moves on at every question end: a voice check that comes back late does not land on a newer question.
    private var question = 0
    /// The rolling owner check (R24): when the last one, or the listening step, began; at most one runs at a time.
    private var ownerCheckedAt = ContinuousClock.now
    private var ownerChecking = false
    /// The last wake question sent: "use", like input, for the battery rule (spec 5.2). A mistaken wake is no use.
    private var lastQuestion: ContinuousClock.Instant?
    /// From the send until the answer's first sound or its refusal. An answer that never comes ends the question after the
    /// bubble's thinking limit, or she would never listen for the phrase again.
    private var answerAwaited: ContinuousClock.Instant?
    /// From the answer's first sound until the speaker is idle. The idle after an acknowledgement does not end it.
    private var answerSpeaking = false
    /// This question's end already has its log line: a refused voice check, or it was sent.
    private var endLogged = false
    /// From the workspace's will-sleep to its did-wake: the phrase listener stays closed, and that is no failure.
    private var asleep = false

    /// Carries out a flow step's app side: the bubble, the page, the Listener and the speaker.
    var onAction: (WakeAction) -> Void = { _ in }
    /// A hold, or the answer to one, is in progress (set by the app). An answer that never comes, say the page reloaded,
    /// stops counting after the bubble's thinking limit.
    var heldQuestion = false { didSet { heldAt = .now; update() } }
    /// The rule's inputs at the last update.
    private(set) var conditions: WakeConditions?
    /// The phrase listener's microphone, which a wake question's Listener run reads.
    var feed: MicrophoneFeed { phrase }

    /// `models`: the folder with `hey_vesper.onnx` and the voice-check models (`voice`).
    init(surroundings: Surroundings, speaker: Speaker, models: URL) {
        self.surroundings = surroundings
        self.speaker = speaker
        self.models = models
        refreshVoices()
        // The inputs without a notice (another app's microphone, the charger, time away) are read again every minute;
        // another app's microphone every 3 s while the phrase listener is open (`watchWhileOpen`).
        Task { [weak self] in
            while true {
                try? await Task.sleep(for: Self.recheck)
                guard let self else { return }
                update()
            }
        }
        // Handled before the handler returns, not after a hop: macOS lets sleep wait for it, and the engine must be
        // closed by then, so sleeping never counts as a failure.
        let workspace = NSWorkspace.shared.notificationCenter
        for (name, sleeping) in [(NSWorkspace.willSleepNotification, true), (NSWorkspace.didWakeNotification, false)] {
            _ = workspace.addObserver(forName: name, object: nil, queue: nil) { [weak self] _ in Self.onMain { self?.sleep(sleeping) } }
        }
    }

    /// The voice settings, read again: on launch and on every `view` and `connected` event.
    func readSettings() {
        settingsRead?.cancel() // an older answer must not land after a newer one
        settingsRead = Task {
            let read = await speaker.readSettings()
            guard !Task.isCancelled else { return }
            if read?.listenForWakePhrase == false { brake.release() } // off then on starts again after repeated errors
            settings = read
            update()
        }
    }

    /// Reads the rule's inputs and acts on its answer: on every change the app hears of, and every minute.
    func update() {
        let c = WakeConditions(
            switchOn: settings?.listenForWakePhrase,
            voiceRegistered: !registered.isEmpty,
            microphoneAllowed: AVCaptureDevice.authorizationStatus(for: .audio) == .authorized,
            builtInMicrophone: Surroundings.builtInMicrophone() != nil,
            microphoneInUse: surroundings.microphoneInUse(),
            screenAwakeAndUnlocked: surroundings.screenAwake == true && surroundings.screenLocked == false,
            onCharger: surroundings.onCharger(),
            // A held question is input too; a wake question counts from its last step.
            sinceLastUse: [surroundings.sinceLastInput(), lastQuestion.map { .now - $0 }].compactMap { $0 }.min(),
            wakeQuestion: flow.inProgress,
            heldQuestion: registering || (heldQuestion && .now - heldAt < BubbleRule.thinkingLimit),
            speaking: speaker.isSpeaking,
            brakeOn: brake.on)
        conditions = c
        let refusal = WakeRule.refusal(c)
        if logged != .some(refusal) {
            logged = refusal
            logLine(refusal)
        }
        if WakeRule.microphoneOpen(c), !asleep {
            open()
            phrase.detecting = refusal == nil // off for the whole wake question, the wake sound and her answer included
        } else {
            phrase.close()
        }
        stayAwake(WakeRule.holdsAwake(c) && phrase.isOpen)
        watchWhileOpen()
    }

    /// While the phrase listener is open, every 3 s (R20): a call that starts closes it (spec 4, row 7: not during calls),
    /// and a microphone gone silent is restarted as a failure (spec 5.2). Not while it is closed, where the minute's
    /// recheck is enough.
    private func watchWhileOpen() {
        guard phrase.isOpen else { openWatch?.cancel(); openWatch = nil; return }
        guard openWatch == nil else { return }
        openWatch = Task { [weak self] in
            while true {
                try? await Task.sleep(for: Self.openRecheck)
                guard !Task.isCancelled, let self else { return }
                phrase.checkDelivering() // a failure: `failed()` then runs the rule
                if phrase.isOpen, surroundings.microphoneInUse() != conditions?.microphoneInUse { update() }
            }
        }
    }

    /// What Settings shows: whether a voice is registered, and the one sentence that says why she cannot listen, if so.
    /// Reads the settings again first, so the switch just saved counts.
    func voiceStatus() async -> (registered: Bool, problem: String?) {
        readSettings()
        await settingsRead?.value
        return (!registered.isEmpty, conditions.flatMap { WakeRule.problem(WakeRule.refusal($0)) })
    }

    /// Records sentence `index` and keeps only its print. Throws the sentence the page shows. The first sentence starts a
    /// new registration.
    func recordVoiceSample(_ index: Int) async throws {
        reset() // a wake question's Listener lets go first: the microphone is never opened twice
        if index == 0 { printsMade = [:] }
        registering = true
        registeringTimer?.cancel()
        registeringTimer = Task { [weak self] in
            try? await Task.sleep(for: .seconds(60))
            if !Task.isCancelled { self?.registering = false }
        }
        let clip: [Float]
        do { clip = try await recorder.record() } catch let failure as VoiceRecorder.Failure { throw Refusal(sentence: failure.sentence) }
        guard let printer = await printer.value else { throw Refusal(sentence: VoiceSentence.unavailable) }
        do {
            printsMade[index] = try await printer.fingerprint(clip)
        } catch {
            logLine("could not make a voice print")
            throw Refusal(sentence: VoiceRecorder.notHeard)
        }
    }

    /// Stores the average of the five prints, never a partial or unencodable list over a registered voice.
    func saveVoice() throws {
        let prints = (0..<BridgeMessage.sentences).compactMap { printsMade[$0] }
        guard prints.count == BridgeMessage.sentences,
              let json = VoiceCheck.encode([RegisteredVoice(name: "You", fingerprint: VoiceCheck.average(prints))])
        else { throw Refusal(sentence: Secrets.saveFailed) }
        do { try voices.set(json, for: VoiceCheck.account) } catch { throw Refusal(sentence: Secrets.saveFailed) }
        endRegistration()
    }

    func removeVoice() throws {
        do { try voices.delete(VoiceCheck.account) } catch { throw Refusal(sentence: Secrets.deleteFailed) }
        endRegistration()
    }

    /// A sentence for the page; never a print, audio or heard text.
    struct Refusal: Error { let sentence: String }

    private func endRegistration() {
        printsMade = [:]
        registeringTimer?.cancel()
        refreshVoices()
        registering = false // updates
    }

    private func refreshVoices() { registered = voices.get(VoiceCheck.account).map(VoiceCheck.decode) ?? [] }

    /// A wake run's words so far; the flow counts only those past the name as speech. Returns what the page may show of
    /// them: the same words past the name, none until it is heard.
    func wordsHeard(_ words: String) -> String {
        perform(flow.wordsChanged(words, at: .now))
        return flow.shown(words)
    }

    /// The owner's loudness from the Listener; nothing outside a wake question.
    func level(_ v: Double) { perform(flow.level(v, at: .now)) }

    /// A wake run's Listener started hearing (its `.listening`): the sound guard counts from here.
    func listenerOn() { perform(flow.listenerOn(at: .now)) }

    /// A wake run's ending.
    func heard(_ ending: VoiceEvent) { perform(flow.heard(ending)) }

    /// Drops a wake question unsent: the key went down, or the Mac goes to sleep.
    func reset() { perform(flow.reset()) }

    /// The owner stopped her answer (Escape, or the screen locking): once it sounds, no follow-up window opens after it.
    func answerStopped() { perform(flow.answerStopped()) }

    /// The speaker's side: the end of the answer's speech, or its refusal, opens the follow-up window.
    func spoke(_ e: SpeakerEvent) {
        switch e {
        case .answerSound where answerAwaited != nil:
            answerAwaited = nil
            answerSpeaking = true
            flow.answerSounded()
        case .idle where answerSpeaking: answerOver()
        case .answerRefused where answerAwaited != nil || answerSpeaking: answerOver()
        default: break
        }
    }

    private func answerOver() {
        answerAwaited = nil
        answerSpeaking = false
        // After a hop: the speaker is mid-call, and the follow-up sets `speaker.listening`.
        Task { [weak self] in
            guard let self else { return }
            perform(flow.answerDone(at: .now))
        }
    }

    /// The detector fired: the loose voice check on the last 2 s decides whether she wakes.
    private func phraseHeard(_ clip: [Float]) {
        Task {
            let score = await score(clip)
            logLine(VoiceCheck.passes(score: score, threshold: VoiceCheck.phraseThreshold)
                    ? "voice check on the phrase: passed" : "voice check on the phrase: refused", score: score)
            // Checked again after the await: a hold, speech or sleep may have begun meanwhile. The in-use input is read
            // fresh, not from the last re-read up to 3 s ago: a call that just began must not hear the wake sound.
            let inUse = surroundings.microphoneInUse()
            var fresh = conditions
            fresh?.microphoneInUse = inUse
            let allowed = !asleep && phrase.isOpen && fresh.map { WakeRule.refusal($0) == nil } == true
            let actions = allowed ? flow.phrase(score: score, at: .now) : []
            if actions.isEmpty { phrase.dropQuestion() } // she did not wake: the question marked at the phrase goes
            perform(actions)
            if inUse != conditions?.microphoneInUse { update() } // a call began: stop listening now
        }
    }

    /// The best match among the registered voices; nil when the clip is missing or too short to judge, or no print can be made.
    private func score(_ clip: [Float]?) async -> Float? {
        guard let clip, VoiceCheck.longEnough(samples: clip.count), let printer = await printer.value else { return nil }
        do {
            let print = try await printer.fingerprint(clip)
            return VoiceCheck.best(print, among: registered)
        } catch {
            logLine("could not make a voice print")
            return nil
        }
    }

    /// The flow's steps: the voice check and the log here, the rest through `onAction`.
    private func perform(_ actions: [WakeAction]) {
        guard !actions.isEmpty else { return }
        for action in actions {
            switch action {
            case .wake, .startFollowUp:
                endLogged = false
                ownerCheckedAt = .now
                if action == .wake {
                    if settings?.speakAnswers == true { WakeSound.play() } // a sound that leads to a silent answer would confuse
                } else {
                    phrase.forget() // the follow-up's replay must not start with her own voice
                    phrase.startQuestion() // what is said while the Listener starts belongs to the follow-up
                }
                onAction(action)
                if clock == nil { startClock() }
            case .checkQuestion:
                onAction(action) // the Listener stops first, so the question's audio is complete
                question += 1
                // Only its speech is judged, cut like a registration sentence; too little speech scores nil (spec 5.4).
                let id = question, audio = VoiceCapture.speech(in: phrase.takeQuestionAudio())
                Task {
                    let score = await score(audio)
                    guard id == question else { return }
                    let passed = VoiceCheck.passes(score: score, threshold: VoiceCheck.questionThreshold)
                    logLine(passed ? "voice check: passed" : "voice check: refused", score: score)
                    if !passed { endLogged = true }
                    perform(flow.checked(score: score))
                }
            case .send:
                endLogged = true
                lastQuestion = .now
                answerAwaited = .now
                onAction(action)
            case .nameNotFound: // the words themselves are never logged
                endLogged = true
                logLine("the name was not found in the words")
            case .dropQuietly, .followUpLapsed:
                if action == .dropQuietly, !endLogged { logLine("wake question ended without a question") }
                question += 1
                answerAwaited = nil
                answerSpeaking = false
                onAction(action) // the Listener lets go of its question first
                phrase.dropQuestion() // one it never took, when it ended before it started
            }
        }
        update() // the flow's state is one of the rule's inputs
    }

    /// The flow's 100 ms clock, while a wake question is in progress.
    private func startClock() {
        clock = Task { [weak self] in
            while true {
                try? await Task.sleep(for: Self.tick)
                guard let self else { return }
                guard flow.inProgress else { clock = nil; return }
                if let t = answerAwaited, .now - t >= BubbleRule.thinkingLimit { perform(flow.reset()); continue }
                perform(flow.tick(at: .now))
                checkOwner()
            }
        }
    }

    /// Every 2 s while a question is listening: whether the speech in its last 2 s is the owner's (R24), so a TV ends
    /// the question instead of keeping it open. It only ends a question early; it never sends anything.
    private func checkOwner() {
        let peekedAt = ContinuousClock.now // the window's time, not the print's: a slow print must not pass the start window
        guard flow.listening, !ownerChecking, peekedAt - ownerCheckedAt >= Self.ownerCheck else { return }
        ownerCheckedAt = peekedAt
        // Peeked, not taken: the strict check at the end judges the whole question. Too little speech: nothing to judge.
        guard let audio = VoiceCapture.speech(in: phrase.peekQuestionAudio(last: 2 * VoiceCapture.rate)) else { return }
        ownerChecking = true
        let id = question
        Task {
            let score = await score(audio)
            ownerChecking = false
            // Nil here only when no print could be made (`speech(in:)` gave 1 s or more): no verdict; the pause and the
            // caps still end the question.
            guard id == question, let score else { return } // or that question's listening step is over
            let owner = VoiceCheck.passes(score: score, threshold: VoiceCheck.phraseThreshold)
            if !owner { logLine("voice check while listening: not yours", score: score) }
            perform(flow.recentVoice(isOwner: owner, at: peekedAt))
        }
    }

    /// Closes the phrase listener for sleep and drops a wake question; opens it again on waking.
    private func sleep(_ on: Bool) {
        asleep = on
        if on { brake.sleeping(at: .now); reset() } else { brake.woke(at: .now) }
        update()
    }

    private func open() {
        guard !phrase.isOpen else { return }
        _ = printer // starts loading the voice check, so the first phrase does not wait for it
        do {
            try phrase.open()
        } catch {
            logLine(#"could not start listening for "Hey Vesper""#)
            countFailure()
        }
    }

    /// The phrase listener stopped on its own (a device change, an engine or detector error) and is already closed.
    private func failed() {
        logLine(#"listening for "Hey Vesper" stopped after an error"#)
        countFailure()
        update() // starts again at once if the rule allows; the brake ends a failing loop
    }

    /// The lid can take the built-in microphone away: that is no failure.
    private func countFailure() { brake.failed(at: .now, microphone: Surroundings.builtInMicrophone() != nil) }

    /// Stops idle system sleep (not display sleep) while held. Released as soon as the rule no longer asks for it.
    private func stayAwake(_ on: Bool) {
        if on, assertion == nil {
            var id = IOPMAssertionID(0)
            guard IOPMAssertionCreateWithName(kIOPMAssertionTypePreventUserIdleSystemSleep as CFString, IOPMAssertionLevel(kIOPMAssertionLevelOn),
                                              #"Vesper is listening for "Hey Vesper""# as CFString, &id) == kIOReturnSuccess else {
                return logLine("could not keep the Mac awake while listening")
            }
            assertion = id
        } else if !on, let id = assertion {
            IOPMAssertionRelease(id)
            assertion = nil
        }
    }

    /// Runs `body` on the main actor before returning, whichever thread the notice came on.
    private nonisolated static func onMain(_ body: @MainActor () -> Void) {
        if Thread.isMainThread { MainActor.assumeIsolated(body) } else { DispatchQueue.main.sync { MainActor.assumeIsolated(body) } }
    }
}
