import Testing
@testable import VesperKit

private func listening() -> WakeConditions {
    WakeConditions(switchOn: true, voiceRegistered: true, microphoneAllowed: true, builtInMicrophone: true,
                   microphoneInUse: false, screenAwakeAndUnlocked: true, onCharger: true, sinceLastUse: .zero,
                   wakeQuestion: false, heldQuestion: false, speaking: false, brakeOn: false)
}

private func changed(_ edit: (inout WakeConditions) -> Void) -> WakeConditions {
    var c = listening()
    edit(&c)
    return c
}

@Test func allClearListens() {
    #expect(WakeRule.refusal(listening()) == nil)
    #expect(WakeRule.microphoneOpen(listening()))
    #expect(WakeRule.logLine(nil) == #"listening for "Hey Vesper""#)
}

@Test func theSwitchMustBeOn() {
    #expect(WakeRule.refusal(changed { $0.switchOn = false }) == .switchOff)
    #expect(WakeRule.refusal(changed { $0.switchOn = nil }) == .switchOff)
}

@Test func eachInputHasItsOwnRefusal() {
    #expect(WakeRule.refusal(changed { $0.voiceRegistered = false }) == .noVoice)
    #expect(WakeRule.refusal(changed { $0.microphoneAllowed = false }) == .noPermission)
    #expect(WakeRule.refusal(changed { $0.builtInMicrophone = false }) == .noBuiltInMicrophone)
    #expect(WakeRule.refusal(changed { $0.brakeOn = true }) == .stoppedAfterErrors)
    #expect(WakeRule.refusal(changed { $0.microphoneInUse = true }) == .microphoneInUse)
    #expect(WakeRule.refusal(changed { $0.microphoneInUse = nil }) == .microphoneInUse)
    #expect(WakeRule.refusal(changed { $0.speaking = true }) == .speaking)
}

@Test func aWakeQuestionKeepsTheMicrophoneOpen() {
    let c = changed { $0.wakeQuestion = true }
    #expect(WakeRule.refusal(c) == .wakeQuestion)
    #expect(WakeRule.microphoneOpen(c))
}

@Test func aHeldQuestionClosesIt() {
    let c = changed { $0.heldQuestion = true }
    #expect(WakeRule.refusal(c) == .heldQuestion)
    #expect(!WakeRule.microphoneOpen(c))
}

@Test func screenOnIgnoresBattery() {
    #expect(WakeRule.refusal(changed { $0.screenAwakeAndUnlocked = true; $0.onCharger = false; $0.sinceLastUse = .seconds(2 * 3600) }) == nil)
}

@Test func lockedOnChargerAlwaysListens() {
    let c = changed { $0.screenAwakeAndUnlocked = false; $0.onCharger = true; $0.sinceLastUse = .seconds(10 * 3600) }
    #expect(WakeRule.refusal(c) == nil)
    #expect(WakeRule.holdsAwake(c))
}

@Test func lockedOnBatteryStopsAfter30Minutes() {
    let before = changed { $0.screenAwakeAndUnlocked = false; $0.onCharger = false; $0.sinceLastUse = .seconds(29 * 60 + 59) }
    let at = changed { $0.screenAwakeAndUnlocked = false; $0.onCharger = false; $0.sinceLastUse = .seconds(30 * 60) }
    #expect(WakeRule.refusal(before) == nil)
    #expect(WakeRule.refusal(at) == .awayOnBattery)
    #expect(!WakeRule.holdsAwake(before))
    #expect(!WakeRule.holdsAwake(at))
}

@Test func unknownsAreCautious() {
    #expect(WakeRule.refusal(changed { $0.screenAwakeAndUnlocked = nil; $0.onCharger = nil; $0.sinceLastUse = .seconds(60) }) == nil)
    #expect(WakeRule.refusal(changed { $0.screenAwakeAndUnlocked = nil; $0.onCharger = nil; $0.sinceLastUse = nil }) == .awayOnBattery)
    #expect(WakeRule.refusal(changed { $0.screenAwakeAndUnlocked = false; $0.onCharger = false; $0.sinceLastUse = nil }) == .awayOnBattery)
}

@Test func theChargerIsOnlyHeldWhenKnown() {
    #expect(!WakeRule.holdsAwake(changed { $0.onCharger = nil }))
    #expect(WakeRule.holdsAwake(listening()))
    #expect(!WakeRule.holdsAwake(changed { $0.heldQuestion = true }))
}

@Test func firstRefusalWins() {
    #expect(WakeRule.refusal(changed { $0.switchOn = false; $0.microphoneInUse = true }) == .switchOff)
}

@Test func logLinesAreFixed() {
    let prefix = #"not listening for "Hey Vesper": "#
    let lines: [(WakeRefusal, String)] = [
        (.switchOff, "the switch is off"), (.noVoice, "no voice is registered"), (.noPermission, "no microphone permission"),
        (.noBuiltInMicrophone, "the built-in microphone cannot be used"), (.stoppedAfterErrors, "stopped after repeated errors"),
        (.microphoneInUse, "another app uses the microphone or that is unknown"),
        (.awayOnBattery, "on battery and unused for 30 minutes"), (.wakeQuestion, "a question is in progress"),
        (.heldQuestion, "a held question is in progress"), (.speaking, "she is speaking"),
    ]
    for (refusal, line) in lines { #expect(WakeRule.logLine(refusal) == prefix + line) }
}

@Test func brakeStopsAtThirdFailureInTenMinutes() {
    let t = ContinuousClock.now
    var brake = FailureBrake()
    brake.failed(at: t)
    brake.failed(at: t + .seconds(60))
    #expect(!brake.on)
    brake.failed(at: t + .seconds(9 * 60))
    #expect(brake.on)
    brake.release()
    #expect(!brake.on)
}

@Test func brakeForgetsOldFailures() {
    let t = ContinuousClock.now
    var brake = FailureBrake()
    brake.failed(at: t)
    brake.failed(at: t + .seconds(60))
    brake.failed(at: t + .seconds(11 * 60))
    #expect(!brake.on)
}

@Test func brakeStaysOnUntilReleased() {
    let t = ContinuousClock.now
    var brake = FailureBrake()
    for i in 0..<3 { brake.failed(at: t + .seconds(i)) }
    brake.failed(at: t + .seconds(3600))
    #expect(brake.on)
    brake.release()
    brake.failed(at: t + .seconds(7200))
    #expect(!brake.on)
}

@Test func noFailureCountsWhileAsleepOrWithoutTheBuiltInMicrophone() {
    let t = ContinuousClock.now
    var brake = FailureBrake()
    brake.sleeping(at: t)
    for i in 1...3 { brake.failed(at: t + .seconds(i)) }
    #expect(!brake.on)
    var lid = FailureBrake()
    for i in 0..<3 { lid.failed(at: t + .seconds(i), microphone: false) }
    #expect(!lid.on)
}

@Test func failuresInTheFiveSecondsBeforeSleepAreForgiven() {
    let t = ContinuousClock.now
    var brake = FailureBrake()
    brake.failed(at: t)
    brake.failed(at: t + .seconds(60))
    brake.failed(at: t + .seconds(100)) // the lid closing
    #expect(brake.on)
    brake.sleeping(at: t + .seconds(105))
    #expect(!brake.on)
    var earlier = FailureBrake()
    for s in [0, 60, 100] { earlier.failed(at: t + .seconds(s)) }
    earlier.sleeping(at: t + .seconds(106)) // six seconds after: a real failure, not the sleep
    #expect(earlier.on)
}

@Test func failuresInTheTenSecondsAfterWakingAreForgiven() {
    let t = ContinuousClock.now
    var brake = FailureBrake()
    brake.failed(at: t)
    brake.failed(at: t + .seconds(60))
    brake.sleeping(at: t + .seconds(120))
    brake.woke(at: t + .seconds(200))
    brake.failed(at: t + .seconds(209))
    #expect(!brake.on)
    brake.failed(at: t + .seconds(210))
    #expect(brake.on)
}

@Test func anOpenMicrophoneWithNoBufferForTenSecondsHasStopped() {
    let t = ContinuousClock.now
    #expect(!WakeRule.microphoneSilent(lastBuffer: t, now: t))
    #expect(!WakeRule.microphoneSilent(lastBuffer: t, now: t + .milliseconds(9_999)))
    #expect(WakeRule.microphoneSilent(lastBuffer: t, now: t + .seconds(10)))
}

@Test func aMicrophoneChangeRestartsUntilTheFourthInTenSeconds() {
    let t = ContinuousClock.now
    var changes = MicrophoneChanges()
    let answers = [0, 1, 2, 3].map { changes.restarts(at: t + .seconds($0)) }
    #expect(answers == [true, true, true, false])
}

@Test func spacedMicrophoneChangesKeepRestarting() {
    let t = ContinuousClock.now
    var changes = MicrophoneChanges()
    let answers = (0..<10).map { changes.restarts(at: t + .seconds(4 * $0)) }
    #expect(answers.allSatisfy { $0 })
}

@Test func aChangeTenSecondsOldNoLongerCounts() {
    let t = ContinuousClock.now
    var changes = MicrophoneChanges()
    let answers = [0, 1, 2, 10].map { changes.restarts(at: t + .seconds($0)) }
    #expect(answers == [true, true, true, true])
}

@Test func onlyThreeRefusalsShowAsAProblemInSettings() {
    #expect(WakeRule.problem(.noPermission) == "I cannot use the microphone. Allow Vesper in System Settings, under Privacy & Security, Microphone.")
    #expect(WakeRule.problem(.noBuiltInMicrophone) == #"I cannot use this Mac's own microphone, so I am not listening for "Hey Vesper"."#)
    #expect(WakeRule.problem(.stoppedAfterErrors) == #"Listening stopped after repeated errors. Turn this off and on to try again."#)
    for r: WakeRefusal? in [nil, .switchOff, .noVoice, .microphoneInUse, .awayOnBattery, .wakeQuestion, .heldQuestion, .speaking] {
        #expect(WakeRule.problem(r) == nil, "\(String(describing: r))")
    }
}
