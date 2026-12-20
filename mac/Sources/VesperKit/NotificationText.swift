import Foundation

public struct NotificationContent: Equatable, Sendable {
    public var title: String, body: String, itemId: String?
    public init(title: String, body: String, itemId: String?) { self.title = title; self.body = body; self.itemId = itemId }
}

/// Never logged: it holds mail and calendar text.
extension NotificationContent: CustomStringConvertible, CustomDebugStringConvertible, CustomReflectable {
    public var description: String { "NotificationContent(<hidden>)" }
    public var debugDescription: String { description }
    public var customMirror: Mirror { Mirror(self, children: []) }
}

extension NotificationContent {
    /// A brief says its body; an interruption leads with its title, which may be all there is.
    public var spoken: String {
        if itemId == nil { return body }
        return body.isEmpty ? title : "\(title). \(body)"
    }
}

public enum NotificationText {
    /// The text for one event's JSON, or nil when it is not an interrupt or brief the core would send.
    public static func make(eventData: String) -> NotificationContent? {
        guard let d = (try? JSONSerialization.jsonObject(with: Data(eventData.utf8))) as? [String: Any] else { return nil }
        switch d["type"] as? String {
        case "interrupt":
            guard let id = d["itemId"] as? String, !id.isEmpty, let title = d["title"] as? String, let body = d["body"] as? String else { return nil }
            let shownTitle = clean(title, limit: 80)
            if shownTitle.isEmpty { return nil }
            return NotificationContent(title: shownTitle, body: clean(body, limit: 200), itemId: id)
        case "brief":
            guard let kind = d["kind"] as? String, ["morning", "evening"].contains(kind) else { return nil }
            return NotificationContent(title: "Vesper", body: "Your \(kind) brief is ready.", itemId: nil)
        default:
            return nil
        }
    }
}

extension NotificationText {
    /// The sender controls this text: control and format characters (bidi overrides, zero-width marks) go, any run of
    /// whitespace including newlines becomes one space, and a text over `limit` characters ends in "…".
    // shortcut: removing format characters also removes zero-width joiners, so a joined emoji shows as its parts
    static func clean(_ text: String, limit: Int) -> String {
        var spaced = String.UnicodeScalarView()
        for scalar in text.unicodeScalars {
            if scalar.properties.isWhitespace { spaced.append(" ") }
            else if ![.control, .format].contains(scalar.properties.generalCategory) { spaced.append(scalar) }
        }
        let words = String(spaced).split(separator: " ").joined(separator: " ")
        return words.count > limit ? String(words.prefix(limit - 1)) + "…" : words
    }
}

extension Bridge {
    /// The panel's page at one item. The id is percent-encoded, so it can only ever sit inside the fragment.
    public static func itemURL(itemId: String) -> URL {
        let safe = CharacterSet(charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~")
        return URL(string: base + "/#/item/" + (itemId.addingPercentEncoding(withAllowedCharacters: safe) ?? ""))!
    }
}
