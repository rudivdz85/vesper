import AppKit
import ServiceManagement
import VesperKit

@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate {
    private var config: BootConfig?
    private var command: [String] = []
    private var workingDirectory: URL?
    private var supervisor: CoreSupervisor?
    private var startedAt = Date()
    private var failures = 0
    private var terminating = false
    private let keychain = Keychain(service: "app.vesper.secrets")
    private var statusItem: NSStatusItem?
    private var panel: PanelController?
    private var stream: EventStream?
    private var notifier: Notifier?
    private var calendar: CalendarReader?
    private var iconTask: Task<Void, Never>?
    private var talkKey = TalkKey()
    private var listener: Listener?
    private var speaker: Speaker?
    private var wake: Wake?
    /// One per Listener run whose ending has not come yet, oldest first (the Listener ends its runs in the order they
    /// started): true for a wake run, whose ending goes to `WakeFlow` and never to the page.
    private var runs: [Bool] = []
    private var bubbleView: BubbleController?
    private var rule = BubbleRule()
    private var bubbleClock: Task<Void, Never>?
    private var holdTimer: Task<Void, Never>?
    private var limitTimer: Task<Void, Never>?
    /// When the last question ended (a key-up, or a wake question's pause): an acknowledgement is timed from it.
    private var keyUpAt: ContinuousClock.Instant?
    private var modifierWatch: Task<Void, Never>?
    private let session = URLSession(configuration: .ephemeral)

    func applicationDidFinishLaunching(_ notification: Notification) {
        guard setUp(), let config else { NSApp.terminate(nil); return }
        launch()

        NSApp.mainMenu = AppMenus.main()
        let genesis = GenesisSpeech(session: session)
        let surroundings = Surroundings()
        let speaker = Speaker(token: config.token, genesis: genesis, surroundings: surroundings)
        self.speaker = speaker
        let panel = PanelController(token: config.token, keychain: keychain, speaker: speaker, genesis: genesis)
        self.panel = panel
        panel.onEscape = { [weak self] in
            guard speaker.isSpeaking else { return false }
            self?.wake?.answerStopped() // a stop is no answer's end: no follow-up window
            speaker.stop()
            return true
        }
        let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
        item.button?.target = self
        item.button?.action = #selector(statusClicked)
        item.button?.sendAction(on: [.leftMouseUp, .rightMouseUp])
        statusItem = item
        setIcon(.idle)
        bubbleView = BubbleController(onClick: { [weak self] in self?.bubble(.clicked) })
        listener = Listener(onEvent: { [weak self] in self?.heard($0) }, onLevel: { [weak self] in
            self?.level($0, in: .listening)
            self?.wake?.level($0)
        })
        speaker.onEvent = { [weak self] in self?.spoke($0) }
        speaker.onSpeakingChanged = { [weak self] in self?.wake?.update() } // no listening for the phrase while she speaks
        let wake = Wake(surroundings: surroundings, speaker: speaker, models: Bundle.main.bundleURL.appendingPathComponent("Contents/Resources/Models"))
        self.wake = wake
        panel.wake = wake
        wake.onAction = { [weak self] in self?.wakeStep($0) }
        surroundings.onChange = { [weak wake] in wake?.update() }
        wake.readSettings()
        registerHotKey()

        let notifier = Notifier { [weak self] itemId in
            guard let self else { return }
            panel.show(under: statusItem?.button, url: itemId.map { Bridge.itemURL(itemId: $0) })
            bubble(.panelOpened)
        }
        self.notifier = notifier
        Task { await notifier.askOnce() }

        let stream = EventStream(token: config.token) { [weak self] in self?.handle($0) }
        self.stream = stream
        stream.start()

        let calendar = CalendarReader(token: config.token)
        self.calendar = calendar
        // Weak: the speaker keeps the surroundings for good, so they must not keep the calendar alive too.
        surroundings.calendarBusy = { [weak calendar] in calendar?.busyNow() }
        // A third stop for the microphone (the owner's decision, 2026-12-18): the screen locking ends a hold like a key-up.
        surroundings.onLock = { [weak self] in
            guard let self else { return }
            self.wake?.answerStopped() // and a wake answer's follow-up window does not open
            self.speaker?.stop() // speech already under way ends too: nobody is there to hear it (the owner, 2026-12-18)
            if talkKey.keyDown { talkReleased(modifiersOnly: true) }
        }
        Task { await calendar.start() }

        launchAtLogin()
        // Read now: the event is gone later. Full-screen spaces hide the icon, so a hand launch shows the panel; a login launch stays silent.
        if !launchedAsLoginItem(NSAppleEventManager.shared().currentAppleEvent) { panel.show(under: statusItem?.button) }
    }

    private func handle(_ event: SSEEvent) {
        switch event.event {
        case "view": refreshIcon(); wake?.readSettings()
        case "connected":
            refreshIcon(); calendar?.sendNow(); wake?.readSettings()
            Task { [weak self] in await self?.speaker?.prepareAcknowledgements() } // nothing when the lines are ready
        case "interrupt", "brief":
            guard let note = NotificationText.make(eventData: event.data) else { return }
            notifier?.show(note)
            speaker?.say(note.spoken, kind: .notification)
        default: break
        }
    }

    /// Only `iconState` is read from the view.
    private func refreshIcon() {
        guard let token = config?.token else { return }
        iconTask?.cancel() // an older answer must not land after a newer one
        iconTask = Task {
            var request = URLRequest(url: URL(string: Bridge.base + "/api/view")!)
            request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
            let answer = try? await session.data(for: request)
            guard !Task.isCancelled else { return }
            let status = (answer?.1 as? HTTPURLResponse)?.statusCode
            if status != 200 { logLine("could not read the view for the icon") }
            setIcon(IconState(viewResponse: answer?.0, statusCode: status))
        }
    }

    private func setIcon(_ state: IconState) {
        statusItem?.button?.image = MenuBarIcon.image(for: state)
    }

    /// The VesperHotKey login item holds the key while Vesper is quit, and may still hold it at login: ask it to let go, then try again.
    private func registerHotKey(attempt: Int = 0) {
        if HotKey.register(pressed: { [weak self] in self?.talkPressed() }, released: { [weak self] in self?.talkReleased() }) || attempt >= 5 { return }
        DistributedNotificationCenter.default().postNotificationName(.init("app.vesper.releaseHotKey"), object: nil, userInfo: nil, deliverImmediately: true)
        Task { try? await Task.sleep(for: .milliseconds(300)); registerHotKey(attempt: attempt + 1) }
    }

    private func launchAtLogin() {
        guard Bundle.main.bundleURL.deletingLastPathComponent().path == "/Applications" else { return }
        // Only `.notRegistered`: `.requiresApproval` means the owner switched it off in System Settings, and asking again would override that.
        for service in [SMAppService.mainApp, SMAppService.loginItem(identifier: "app.vesper.mac.hotkey")] where service.status == .notRegistered {
            do { try service.register() } catch { logLine("could not register to launch at login") }
        }
        // macOS starts a newly registered login item only at the next login, so start it now (no window, no focus).
        let helperId = "app.vesper.mac.hotkey"
        guard NSRunningApplication.runningApplications(withBundleIdentifier: helperId).isEmpty else { return }
        let configuration = NSWorkspace.OpenConfiguration()
        configuration.activates = false
        NSWorkspace.shared.openApplication(at: Bundle.main.bundleURL.appendingPathComponent("Contents/Library/LoginItems/VesperHotKey.app"), configuration: configuration)
    }

    /// A menu-bar app has no Dock icon, so opening it again from Finder, Spotlight or Launchpad lands here; show, never toggle.
    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        showPanel()
        return false
    }

    @objc private func togglePanel() {
        if panel?.isOpen == true { panel?.close() } else { showPanel() }
    }

    /// Never with a URL: the page is already on the ask screen, and a reload would cut off the question.
    private func showPanel() {
        panel?.show(under: statusItem?.button)
        bubble(.panelOpened)
    }

    /// `BubbleRule` decides; this shows, hides and feeds the bubble and runs its one clock.
    private func bubble(_ signal: BubbleSignal) {
        let old = rule.state
        let opensPanel = rule.handle(signal)
        let new = rule.state
        if new != old {
            bubbleView?.send(.state(new))
            if new == .hidden { bubbleView?.hide() } else if old == .hidden { bubbleView?.show(under: statusItem?.button) }
            bubbleClock?.cancel()
            let clock: (Duration, BubbleSignal)? = switch new {
            case .done: (BubbleRule.linger, .lingerOver)
            case .thinking: (BubbleRule.thinkingLimit, .thinkingLimit)
            default: nil
            }
            if let (delay, timeUp) = clock {
                bubbleClock = Task { [weak self] in
                    try? await Task.sleep(for: delay)
                    guard !Task.isCancelled, let self else { return }
                    bubble(timeUp)
                }
            }
        }
        if opensPanel { showPanel() }
    }

    /// What the microphone heard goes to the panel's page, as before; only its outcome reaches the bubble.
    private func heard(_ e: VoiceEvent) {
        let wakeRun = switch e {
        case .final, .failed: runs.isEmpty ? false : runs.removeFirst()
        default: runs.last ?? false // words and `.listening` come only from the newest run
        }
        if wakeRun { return wakeHeard(e) }
        let delivered = panel?.voice(e) ?? false
        switch e {
        case .final:
            bubble(.finalWords(delivered: delivered))
            // She acknowledges only a question that was asked, counted from the key-up.
            if delivered { speaker?.acknowledge(after: Acknowledgement.delay(keyUp: keyUpAt ?? .now, now: .now)) }
            if delivered { wake?.heldQuestion = true } else { heldQuestionEnded() } // its answer is on the way
        case .failed:
            bubble(.failed)
            heldQuestionEnded()
        case .listening: bubble(.microphoneOn)
        case .heard, .cancelled: break // the Listener never sends `.cancelled`
        }
    }

    /// A wake run's words go to the page as a hold's do (with the panel open they fill the visible box, spec 5.1), but
    /// only those past the name (R19). Its ending goes only to the flow, which decides what the page and the bubble get.
    private func wakeHeard(_ e: VoiceEvent) {
        switch e {
        case .listening:
            panel?.voice(e)
            wake?.listenerOn()
        case .heard(let words):
            panel?.voice(.heard(wake?.wordsHeard(words) ?? ""))
        case .final, .failed: wake?.heard(e)
        case .cancelled: break
        }
    }

    /// A wake question's step (`WakeFlow`), on the app's side.
    private func wakeStep(_ action: WakeAction) {
        switch action {
        case .wake, .startFollowUp:
            speaker?.answeringCheckedVoice = false
            bubble(action == .wake ? .wake(panelOpen: panel?.isOpen ?? false) : .followUp)
            speaker?.listening = true
            runs.append(true)
            listener?.start(feed: wake?.feed)
        case .checkQuestion:
            keyUpAt = .now // the acknowledgement counts from the question's end
            listener?.stopAndSend()
            speaker?.listening = false
        case .send(let text):
            speaker?.answeringCheckedVoice = true
            let delivered = panel?.voice(.final(text)) ?? false
            bubble(.finalWords(delivered: delivered))
            if delivered {
                speaker?.acknowledge(after: Acknowledgement.delay(keyUp: keyUpAt ?? .now, now: .now))
            } else {
                Task { [weak self] in self?.wake?.reset() } // no answer will come; after a hop, as the flow is mid-step
            }
        case .dropQuietly, .followUpLapsed:
            speaker?.answeringCheckedVoice = false
            listener?.stopAndSend() // its ending goes to the flow, which has ended
            panel?.voice(.cancelled)
            bubble(action == .dropQuietly ? .quietEnd : .followUpLapsed)
            speaker?.listening = false
        case .nameNotFound: break // only logged; its .dropQuietly follows
        }
    }

    /// Called from inside `Speaker.stop()` and `start(nil)`: it must never call back into the speaker.
    private func spoke(_ e: SpeakerEvent) {
        wake?.spoke(e) // a wake question's follow-up starts after a hop
        switch e {
        case .answerSound(let mac):
            bubble(.answerSound)
            if mac, rule.state == .speaking { bubbleView?.send(.breathe) }
            heldQuestionEnded() // her speaking counts from here
        case .idle:
            bubble(.speakerIdle)
            wake?.update()
        case .answerRefused(let r):
            bubble(.answerRefused(r))
            heldQuestionEnded()
        case .level(let v): level(v, in: .speaking)
        }
    }

    /// A held question is over, unless a new hold began meanwhile (an answer can arrive during the next hold).
    private func heldQuestionEnded() { wake?.heldQuestion = speaker?.listening == true }

    /// Levels arrive before and after their state (the speaker's tap runs with its engine): only the matching state's reach the page.
    private func level(_ v: Double, in s: BubbleState) {
        if rule.state == s { bubbleView?.send(.level(v)) }
    }

    /// Control-Option-Space went down. `TalkKey` decides; the timers only tell it the time.
    private func talkPressed() {
        guard !talkKey.keyDown else { return } // a repeat while held
        wake?.reset() // a press drops a wake question unsent (spec 5.1), then does what it does today
        holdTimer?.cancel()
        modifierWatch?.cancel()
        perform(talkKey.press(panelOpen: panel?.isOpen ?? false, speaking: speaker?.isSpeaking ?? false))
        holdTimer = Task { [weak self] in
            try? await Task.sleep(for: TalkKey.holdDelay)
            guard !Task.isCancelled, let self else { return }
            perform(talkKey.holdElapsed())
        }
        // The second stop for the microphone: a lost key-up must not leave it on.
        // macOS hides the modifier keys from an app without Input Monitoring. If the keys Carbon just reported
        // down do not show, every reading would say "up" and end the hold, so the key-up and the 60 s cap stop it.
        guard NSEvent.modifierFlags.contains([.control, .option]) else { return }
        modifierWatch = Task { [weak self] in
            while true {
                try? await Task.sleep(for: TalkKey.modifierCheck)
                guard !Task.isCancelled, let self, talkKey.keyDown else { return }
                let held = NSEvent.modifierFlags
                if !held.contains(.control) || !held.contains(.option) { return talkReleased(modifiersOnly: true) }
            }
        }
    }

    private func talkReleased(modifiersOnly: Bool = false) {
        holdTimer?.cancel()
        limitTimer?.cancel()
        modifierWatch?.cancel()
        perform(modifiersOnly ? talkKey.modifiersUp() : talkKey.release())
    }

    private func perform(_ actions: [TalkKeyAction]) {
        for action in actions {
            switch action {
            case .showPanel: showPanel()
            case .closePanel: panel?.close()
            case .startListening:
                limitTimer?.cancel()
                limitTimer = Task { [weak self] in
                    try? await Task.sleep(for: TalkKey.listenLimit)
                    guard !Task.isCancelled, let self else { return }
                    perform(talkKey.limitReached())
                }
                bubble(.hold(panelOpen: panel?.isOpen ?? false))
                wake?.heldQuestion = true // first, so the phrase listener lets go of the microphone before the hold takes it
                speaker?.listening = true
                runs.append(false)
                listener?.start()
            case .stopAndSend:
                keyUpAt = .now
                listener?.stopAndSend()
                speaker?.listening = false
                if runs.isEmpty { heldQuestionEnded() } // it failed while the key was held: nothing is on its way
            case .stopSpeech: speaker?.stop()
            }
        }
    }

    /// A right-click or Control-click shows the status menu (Quit Vesper); a plain click toggles the panel.
    @objc private func statusClicked() {
        guard let event = NSApp.currentEvent, AppMenus.wantsMenu(type: event.type, modifiers: event.modifierFlags), let statusItem else { return togglePanel() }
        statusItem.menu = AppMenus.status() // set only while it opens, or every left click would open it too
        statusItem.button?.performClick(nil)
        statusItem.menu = nil
    }

    func applicationWillTerminate(_ notification: Notification) {
        terminating = true
        stream?.stop()
        supervisor?.stop()
    }

    /// An app started by `open` has neither the shell's environment nor its PATH: the release bundle carries
    /// its own core, a development bundle carries a `launch.json` (see `LaunchPlan`).
    private func setUp() -> Bool {
        let resources = Bundle.main.resourceURL
        let record = (try? Data(contentsOf: resources?.appendingPathComponent("launch.json") ?? URL(fileURLWithPath: "/nonexistent")))
            .flatMap { try? JSONDecoder().decode([String: String].self, from: $0) } ?? [:]
        guard let plan = LaunchPlan.resolve(resources: resources, env: ProcessInfo.processInfo.environment, record: record,
                                            fileExists: { FileManager.default.fileExists(atPath: $0) }) else {
            FileHandle.standardError.write(Data("vesper: set VESPER_REPO and VESPER_BUN, or build with scripts/bundle.sh\n".utf8))
            return false
        }
        command = plan.command
        workingDirectory = plan.workingDirectory
        let dataDir = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Library/Application Support/Vesper").path
        guard let token = try? BootConfig.randomToken() else { return false }
        config = BootConfig(port: Bridge.port, token: token, dataDir: dataDir, uiDir: plan.uiDir, migrationsDir: plan.migrationsDir, secrets: [:])
        return true
    }

    /// Every start reads the Keychain again, so a secret saved since launch survives a restart.
    private func launch() {
        guard var config, !terminating else { return }
        config.secrets = keychain.all()
        let s = CoreSupervisor(command: command, workingDirectory: workingDirectory, config: config)
        s.onExit = { [weak self] status in Task { @MainActor in self?.coreExited(status) } }
        s.onLogLine = { logCoreLine($0) } // so its timings can be read with `log show` when the app was opened from Finder
        supervisor = s
        startedAt = Date()
        s.start()
    }

    private func coreExited(_ status: Int32) {
        setIcon(.sourceFailing) // nothing can be read until it is back; "connected" then reads the view again
        if Date().timeIntervalSince(startedAt) >= 60 { failures = 0 } // it stayed up: start the backoff over
        let delay = Backoff.delay(afterFailures: failures)
        failures += 1
        FileHandle.standardError.write(Data("vesper: the core exited (\(status)), restarting in \(Int(delay))s\n".utf8))
        Task {
            try? await Task.sleep(for: .seconds(delay))
            launch()
        }
    }
}
