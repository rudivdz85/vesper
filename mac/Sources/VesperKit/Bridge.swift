import Foundation

/// What the panel's page may ask of the app (handler `vesper`).
public enum BridgeMessage: Equatable, Sendable {
    case saveSecret(key: String, value: String)
    case deleteSecret(key: String)
    case openExternal(URL)
    case closePanel
    case speak(text: String)
    case voices
    case voiceStatus
    case recordVoiceSample(index: Int)
    case saveVoice
    case removeVoice

    /// The longest text the app will speak at once.
    static let maxSpoken = 4000
    /// The sentences a voice registration reads aloud.
    public static let sentences = 5

    /// The body WebKit delivers. Nil for an unknown type, a wrong shape, a bad secret key, an empty value or an unspeakable text.
    public init?(body: Any) {
        guard let d = body as? [String: Any], let type = d["type"] as? String else { return nil }
        let keys = Set(d.keys)
        switch type {
        case "saveSecret" where keys == ["type", "key", "value"]:
            guard let key = d["key"] as? String, Self.isSecretKey(key), let value = d["value"] as? String, !value.isEmpty else { return nil }
            self = .saveSecret(key: key, value: value)
        case "deleteSecret" where keys == ["type", "key"]:
            guard let key = d["key"] as? String, Self.isSecretKey(key) else { return nil }
            self = .deleteSecret(key: key)
        case "openExternal" where keys == ["type", "url"]:
            guard let s = d["url"] as? String, let url = URL(string: s) else { return nil }
            self = .openExternal(url)
        case "closePanel" where keys == ["type"]:
            self = .closePanel
        case "speak" where keys == ["type", "text"]:
            guard let text = d["text"] as? String, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty, text.count <= Self.maxSpoken else { return nil }
            self = .speak(text: text)
        case "voices" where keys == ["type"]:
            self = .voices
        case "voiceStatus" where keys == ["type"]:
            self = .voiceStatus
        case "recordVoiceSample" where keys == ["type", "index"]:
            guard let index = d["index"] as? Int, (0..<Self.sentences).contains(index) else { return nil }
            self = .recordVoiceSample(index: index)
        case "saveVoice" where keys == ["type"]:
            self = .saveVoice
        case "removeVoice" where keys == ["type"]:
            self = .removeVoice
        default:
            return nil
        }
    }

    /// The keys the core's secrets route takes (it also checks that the mailbox exists).
    static func isSecretKey(_ key: String) -> Bool {
        ["anthropic", "todohd", "truth", "dynasty", "google_client_secret"].contains(key) || key.wholeMatch(of: /mail:[A-Za-z0-9_-]+/) != nil
    }
}

extension BridgeMessage: CustomStringConvertible, CustomDebugStringConvertible, CustomReflectable {
    /// Names the key, never the value, and never a spoken text.
    public var description: String {
        switch self {
        case .saveSecret(let key, _): "saveSecret(\(key))"
        case .deleteSecret(let key): "deleteSecret(\(key))"
        case .openExternal(let url): "openExternal(\(url.absoluteString))"
        case .closePanel: "closePanel"
        case .speak: "speak(<hidden>)"
        case .voices: "voices"
        case .voiceStatus: "voiceStatus"
        case .recordVoiceSample(let index): "recordVoiceSample(\(index))"
        case .saveVoice: "saveVoice"
        case .removeVoice: "removeVoice"
        }
    }
    public var debugDescription: String { description }
    public var customMirror: Mirror { Mirror(self, children: ["message": description]) }
}

public enum Bridge {
    public static let port = 47411
    public static let base = "http://127.0.0.1:47411"
    public static let coreURL = URL(string: base + "/")!

    /// Exactly scheme `http`, host `127.0.0.1`, port 47411. Anything else, including a default port, is not the core.
    public static func isCoreOrigin(scheme: String?, host: String?, port: Int?) -> Bool {
        scheme == "http" && host == "127.0.0.1" && port == Self.port
    }

    /// The bridge acts only for the core's page in the main frame.
    public static func accepts(isMainFrame: Bool, scheme: String?, host: String?, port: Int?) -> Bool {
        isMainFrame && isCoreOrigin(scheme: scheme, host: host, port: port)
    }

    public static func isCoreOrigin(_ url: URL) -> Bool {
        isCoreOrigin(scheme: url.scheme, host: url.host(percentEncoded: false), port: url.port)
    }

    /// Only web and Mail message addresses may leave the panel.
    public static func allowsExternal(_ url: URL) -> Bool {
        ["http", "https", "message"].contains(url.scheme?.lowercased() ?? "")
    }
}
