import Foundation

public enum VoiceSentence {
    public static let nothingHeard = "I did not hear anything."
    public static let allowMicrophone = "Allow the microphone when macOS asks, then hold the keys again."
    public static let noMicrophone = "I cannot use the microphone. Allow Vesper in System Settings, under Privacy & Security, Microphone."
    public static let gettingReady = "Getting speech recognition ready. Try again in a minute."
    public static let unavailable = "I cannot turn speech into text on this Mac right now."
}

/// What the app tells the page. `json` is the one argument passed to `window.vesperVoice`.
public enum VoiceEvent: Equatable, Sendable {
    case listening, heard(String), final(String), failed(String), cancelled

    public var json: [String: String] {
        switch self {
        case .listening: ["type": "listening"]
        case .heard(let text): ["type": "heard", "text": text]
        case .final(let text): ["type": "final", "text": text]
        case .failed(let sentence): ["type": "failed", "sentence": sentence]
        case .cancelled: ["type": "cancelled"]
        }
    }
}

/// Finalized text plus the latest volatile text, as SpeechTranscriber reports them.
public struct Transcript: Sendable {
    private var finalized = ""
    private var volatile = ""

    public init() {}

    public mutating func apply(_ text: String, isFinal: Bool) {
        if isFinal {
            finalized += " " + text
            volatile = ""
        } else {
            volatile = text
        }
    }

    /// finalized + volatile, whitespace runs collapsed, trimmed.
    public var text: String {
        (finalized + " " + volatile).split(whereSeparator: \.isWhitespace).joined(separator: " ")
    }

    /// `.final(text)`, or `.failed(VoiceSentence.nothingHeard)` when `text` is empty.
    public var ending: VoiceEvent {
        text.isEmpty ? .failed(VoiceSentence.nothingHeard) : .final(text)
    }
}

/// The locales tried, in order: South African, then British, then American English.
public let speechLocales = [Locale(identifier: "en-ZA"), Locale(identifier: "en-GB"), Locale(identifier: "en-US")]
