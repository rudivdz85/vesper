import Foundation

public struct WakeConditions: Equatable, Sendable {
    public var switchOn: Bool?                   // nil: settings unreadable
    public var voiceRegistered: Bool
    public var microphoneAllowed: Bool
    public var builtInMicrophone: Bool           // the built-in input can be selected
    public var microphoneInUse: Bool?            // another process; nil: unknown
    public var screenAwakeAndUnlocked: Bool?     // nil: unknown, counted as off or locked
    public var onCharger: Bool?                  // nil: unknown, counted as on battery
    public var sinceLastUse: Duration?           // nil: unknown
    public var wakeQuestion: Bool                // a wake question, its answer or its follow-up window is in progress
    public var heldQuestion: Bool                // a hold, or its answer
    public var speaking: Bool
    public var brakeOn: Bool                     // FailureBrake stopped it

    public init(switchOn: Bool?, voiceRegistered: Bool, microphoneAllowed: Bool, builtInMicrophone: Bool, microphoneInUse: Bool?,
                screenAwakeAndUnlocked: Bool?, onCharger: Bool?, sinceLastUse: Duration?,
                wakeQuestion: Bool, heldQuestion: Bool, speaking: Bool, brakeOn: Bool) {
        self.switchOn = switchOn; self.voiceRegistered = voiceRegistered; self.microphoneAllowed = microphoneAllowed
        self.builtInMicrophone = builtInMicrophone; self.microphoneInUse = microphoneInUse
        self.screenAwakeAndUnlocked = screenAwakeAndUnlocked; self.onCharger = onCharger; self.sinceLastUse = sinceLastUse
        self.wakeQuestion = wakeQuestion; self.heldQuestion = heldQuestion; self.speaking = speaking; self.brakeOn = brakeOn
    }
}

/// The first condition that stopped her listening for the phrase, in the order the log names them.
public enum WakeRefusal: Equatable, Sendable {
    case switchOff, noVoice, noPermission, noBuiltInMicrophone, stoppedAfterErrors, microphoneInUse, awayOnBattery, wakeQuestion, heldQuestion, speaking
}

public enum WakeRule {
    public static let awayLimit: Duration = .seconds(30 * 60)

    /// Nil when she listens. Unknown means cautious: only an explicit true keeps the screen on or the charger in.
    public static func refusal(_ c: WakeConditions) -> WakeRefusal? {
        if c.switchOn != true { return .switchOff }
        if !c.voiceRegistered { return .noVoice }
        if !c.microphoneAllowed { return .noPermission }
        if !c.builtInMicrophone { return .noBuiltInMicrophone }
        if c.brakeOn { return .stoppedAfterErrors }
        if c.microphoneInUse != false { return .microphoneInUse }
        if c.screenAwakeAndUnlocked != true, c.onCharger != true, c.sinceLastUse.map({ $0 >= awayLimit }) ?? true { return .awayOnBattery }
        if c.wakeQuestion { return .wakeQuestion }
        if c.heldQuestion { return .heldQuestion }
        if c.speaking { return .speaking }
        return nil
    }

    /// A wake question keeps the microphone open: it is her own question, and its answer and follow-up need it.
    public static func microphoneOpen(_ c: WakeConditions) -> Bool {
        let r = refusal(c)
        return r == nil || r == .wakeQuestion
    }

    /// On the charger she keeps the Mac awake while she listens.
    public static func holdsAwake(_ c: WakeConditions) -> Bool { microphoneOpen(c) && c.onCharger == true }

    /// An open microphone that delivered no buffer for 10 s stopped without a notice (spec 5.2): one failure, then a restart.
    public static let silenceLimit: Duration = .seconds(10)
    public static func microphoneSilent(lastBuffer: ContinuousClock.Instant, now: ContinuousClock.Instant) -> Bool {
        now - lastBuffer >= silenceLimit
    }

    public static func logLine(_ r: WakeRefusal?) -> String {
        guard let r else { return #"listening for "Hey Vesper""# }
        let why: String
        switch r {
        case .switchOff: why = "the switch is off"
        case .noVoice: why = "no voice is registered"
        case .noPermission: why = "no microphone permission"
        case .noBuiltInMicrophone: why = "the built-in microphone cannot be used"
        case .stoppedAfterErrors: why = "stopped after repeated errors"
        case .microphoneInUse: why = "another app uses the microphone or that is unknown"
        case .awayOnBattery: why = "on battery and unused for 30 minutes"
        case .wakeQuestion: why = "a question is in progress"
        case .heldQuestion: why = "a held question is in progress"
        case .speaking: why = "she is speaking"
        }
        return #"not listening for "Hey Vesper": "# + why
    }
}

/// Three failures in ten minutes stop the listening until the owner turns the switch off and on. The Mac's sleep and the
/// lid are no failure: nothing counts while asleep or without the built-in microphone, and failures from 5 s before sleep
/// to 10 s after waking are forgiven.
public struct FailureBrake: Sendable {
    public static let limit = 3, window: Duration = .seconds(600)
    public static let beforeSleep: Duration = .seconds(5), afterWake: Duration = .seconds(10)
    public private(set) var on = false
    private var recent: [ContinuousClock.Instant] = []
    private var asleep = false
    private var wokeAt: ContinuousClock.Instant?

    public init() {}

    /// `microphone`: the built-in microphone is there (closing the lid can take it away).
    public mutating func failed(at now: ContinuousClock.Instant, microphone: Bool = true) {
        guard microphone, !asleep, wokeAt.map({ now - $0 >= Self.afterWake }) ?? true else { return }
        recent = recent.filter { now - $0 <= Self.window } + [now]
        if recent.count >= Self.limit { on = true }
    }

    /// The Mac goes to sleep: the failures of the last 5 s are forgiven, and a brake only they set comes off.
    public mutating func sleeping(at now: ContinuousClock.Instant) {
        asleep = true
        recent.removeAll { $0 >= now - Self.beforeSleep }
        if recent.count < Self.limit { on = false }
    }

    public mutating func woke(at now: ContinuousClock.Instant) {
        asleep = false
        wokeAt = now
    }

    public mutating func release() { on = false; recent = [] }
}

/// A microphone change stops the phrase listener's engine, which then starts again on the new format. Changes that keep
/// coming, a fourth in ten seconds, count as one failure instead (`FailureBrake`).
public struct MicrophoneChanges: Sendable {
    public static let limit = 3, window: Duration = .seconds(10)
    private var recent: [ContinuousClock.Instant] = []

    public init() {}

    /// True: start the engine again. False: too many changes in a row.
    public mutating func restarts(at now: ContinuousClock.Instant) -> Bool {
        recent = recent.filter { now - $0 < Self.window } + [now]
        return recent.count <= Self.limit
    }
}

extension WakeRule {
    /// The sentence Settings shows under the switch: only the refusals the owner can act on. Nil otherwise, because the others
    /// (the switch off, no voice, another app listening, away) are not faults.
    public static func problem(_ r: WakeRefusal?) -> String? {
        switch r {
        case .noPermission: VoiceSentence.noMicrophone
        case .noBuiltInMicrophone: #"I cannot use this Mac's own microphone, so I am not listening for "Hey Vesper"."#
        case .stoppedAfterErrors: "Listening stopped after repeated errors. Turn this off and on to try again."
        default: nil
        }
    }
}
