import Foundation

public enum SpeechKind: Equatable, Sendable { case answer, notification, acknowledgement }

public struct SpeechItem: Equatable, Sendable {
    public let text: String, kind: SpeechKind
    public init(text: String, kind: SpeechKind) { self.text = text; self.kind = kind }
}

/// Never logged: it holds answers and mail and calendar text.
extension SpeechItem: CustomStringConvertible, CustomDebugStringConvertible, CustomReflectable {
    public var description: String { "SpeechItem(<hidden>)" }
    public var debugDescription: String { description }
    public var customMirror: Mirror { Mirror(self, children: []) }
}

/// One speaker: an answer replaces whatever is playing and waiting, except a playing acknowledgement, which it waits for;
/// a notification waits its turn; an acknowledgement plays only when nothing else does, and never waits.
public struct SpeechQueue: Sendable {
    public private(set) var current: SpeechItem?
    private var waiting: [SpeechItem] = []

    public init() {}

    /// Returns true when the caller must stop what is playing and start `current`.
    public mutating func add(_ item: SpeechItem) -> Bool {
        if item.kind == .acknowledgement, current != nil { return false }
        if item.kind == .answer, current?.kind == .acknowledgement {
            waiting = [item]
            return false
        }
        if item.kind == .answer || current == nil {
            current = item
            waiting = []
            return true
        }
        waiting.append(item)
        return false
    }

    /// The item that finished playing is gone; returns the next to play, if any.
    public mutating func finished() -> SpeechItem? {
        current = waiting.isEmpty ? nil : waiting.removeFirst()
        return current
    }

    public mutating func clear() { current = nil; waiting = [] }
}

public struct VoiceSettings: Equatable, Sendable {
    public let voice: String, speakAnswers: Bool, speakNotifications: Bool, listenForWakePhrase: Bool

    /// From the body of GET /api/settings; nil when a key is missing, which the caller treats as silent.
    public static func decode(_ settingsBody: Data) -> VoiceSettings? {
        guard let d = (try? JSONSerialization.jsonObject(with: settingsBody)) as? [String: Any],
              let voice = d["voice"] as? String, let answers = d["speakAnswers"] as? Bool,
              let notifications = d["speakNotifications"] as? Bool, let wake = d["listenForWakePhrase"] as? Bool else { return nil }
        return VoiceSettings(voice: voice, speakAnswers: answers, speakNotifications: notifications, listenForWakePhrase: wake)
    }
}

public struct SpeechConditions: Equatable, Sendable {
    public var settings: VoiceSettings?          // nil: settings could not be read
    public var screenLocked: Bool?               // nil: unknown
    public var microphoneInUse: Bool?
    public var calendarBusy: Bool?               // read only for notifications
    public var listening: Bool
    public var checkedVoice: Bool                // the question was just asked in a registered voice, so a locked screen is no bar
    public init(settings: VoiceSettings?, screenLocked: Bool?, microphoneInUse: Bool?, calendarBusy: Bool?, listening: Bool, checkedVoice: Bool = false) {
        self.settings = settings; self.screenLocked = screenLocked; self.microphoneInUse = microphoneInUse
        self.calendarBusy = calendarBusy; self.listening = listening; self.checkedVoice = checkedVoice
    }
}

/// The first condition that kept Vesper silent, in the order the log names them.
public enum SpeechRefusal: Equatable, Sendable { case settingsUnreadable, switchOff, screenLocked, microphoneInUse, calendarBusy, listening }

public enum SpeechGate {
    /// Unknown means silent: only an explicit false lets Vesper speak.
    public static func allows(_ kind: SpeechKind, _ c: SpeechConditions) -> Bool { refusal(kind, c) == nil }

    /// Nil when she may speak. Kept beside `allows`, which is defined by it, so the two cannot disagree.
    public static func refusal(_ kind: SpeechKind, _ c: SpeechConditions) -> SpeechRefusal? {
        guard let s = c.settings else { return .settingsUnreadable }
        if !(kind == .notification ? s.speakNotifications : s.speakAnswers) { return .switchOff } // an acknowledgement goes with its answer
        if c.screenLocked != false && !(kind != .notification && c.checkedVoice && c.screenLocked == true) { return .screenLocked }
        if c.microphoneInUse != false { return .microphoneInUse }
        if kind == .notification, c.calendarBusy != false { return .calendarBusy }
        if c.listening { return .listening }
        return nil
    }
}
