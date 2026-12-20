import Foundation

public enum BubbleState: String, Equatable, Sendable { case hidden, listening, thinking, speaking, done }

public enum BubbleSignal: Equatable, Sendable {
    case hold(panelOpen: Bool)          // TalkKey said .startListening
    case wake(panelOpen: Bool)          // "Hey Vesper" was heard
    case quietEnd                       // a wake question ended with nothing to send
    case followUp, followUpLapsed       // the window for a second question opened, ran out
    case microphoneOn                   // Listener sent .listening
    case finalWords(delivered: Bool)    // Listener sent .final(text); delivered = the panel's page got it
    case failed                         // Listener sent .failed(sentence)
    case answerSound                    // the first sound of an answer
    case speakerIdle                    // the speaker has nothing playing or queued
    case answerRefused(SpeechRefusal)   // an answer the speech gate refused
    case lingerOver, thinkingLimit      // the app's two clocks
    case clicked, panelOpened
}

public struct BubbleRule: Sendable {
    public static let linger: Duration = .seconds(6)
    public static let thinkingLimit: Duration = .seconds(75)
    public private(set) var state: BubbleState = .hidden
    /// The last hold was over a closed panel: its microphone and its failure belong to the bubble.
    private var lastHoldPanelClosed = false
    /// The last start was a wake: undelivered words and failures end quietly instead of opening the panel.
    private var lastWasWake = false
    public init() {}

    /// Moves `state`; true when the panel must open. The caller restarts its clock whenever `state` changes:
    /// `linger` on entering `.done`, `thinkingLimit` on entering `.thinking`, none otherwise.
    public mutating func handle(_ signal: BubbleSignal) -> Bool {
        switch (state, signal) {
        case (_, .hold(let panelOpen)):
            lastHoldPanelClosed = !panelOpen; lastWasWake = false
            if panelOpen { state = .hidden }
        case (_, .wake(let panelOpen)):
            lastHoldPanelClosed = !panelOpen; lastWasWake = true
            state = panelOpen ? .hidden : .listening
        case (.listening, .quietEnd), (.thinking, .quietEnd), (.speaking, .quietEnd), (.done, .quietEnd): state = .hidden
        case (.done, .followUp): state = .listening
        case (.listening, .followUpLapsed): state = .done
        case (_, .microphoneOn) where lastHoldPanelClosed: state = .listening
        case (_, .failed) where lastHoldPanelClosed && !lastWasWake: state = .hidden; return true
        case (.listening, .finalWords(let delivered)):
            state = delivered ? .thinking : .hidden
            return !delivered && !lastWasWake
        case (.thinking, .answerSound), (.done, .answerSound): state = .speaking
        case (.speaking, .speakerIdle): state = .done
        case (.thinking, .answerRefused(let why)) where why != .listening: state = .done
        case (.thinking, .thinkingLimit): state = .done
        case (.done, .lingerOver): state = .hidden
        case (.listening, .clicked), (.thinking, .clicked), (.speaking, .clicked), (.done, .clicked):
            state = .hidden
            return true
        case (.listening, .panelOpened), (.thinking, .panelOpened), (.speaking, .panelOpened), (.done, .panelOpened):
            state = .hidden
        default: break
        }
        return false
    }
}

/// What the app passes to `window.vesperBubble`.
public enum BubbleEvent: Equatable, Sendable {
    case state(BubbleState), level(Double), breathe

    public var json: [String: Any] {
        switch self {
        case .state(let s): ["type": "state", "state": s.rawValue]
        case .level(let v): ["type": "level", "value": v]
        case .breathe: ["type": "breathe"]
        }
    }
}

/// What the speaker reports.
public enum SpeakerEvent: Equatable, Sendable { case answerSound(macVoice: Bool), idle, answerRefused(SpeechRefusal), level(Double) }

public enum BubbleMessage {
    /// Exactly `{type: "showAnswer"}`; anything else is refused.
    public static func isShowAnswer(_ body: Any) -> Bool {
        guard let d = body as? [String: Any] else { return false }
        return Set(d.keys) == ["type"] && d["type"] as? String == "showAnswer"
    }
}

extension Bridge { public static let bubbleURL = URL(string: base + "/bubble.html")! }
