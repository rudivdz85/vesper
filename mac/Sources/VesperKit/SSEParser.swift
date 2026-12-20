import Foundation

public struct SSEEvent: Equatable, Sendable {
    public var event: String
    public var data: String
    public init(event: String, data: String) { self.event = event; self.data = data }
}

/// Server-sent events, fed in chunks of any size. Lines end in LF or CRLF.
// shortcut: a lone CR is not a line ending, upgrade if a server ever sends one
public struct SSEParser {
    private var buffer: [UInt8] = []
    private var name: String?
    private var data: [String] = []

    public init() {}

    public mutating func feed(_ chunk: String) -> [SSEEvent] {
        buffer += chunk.utf8
        var out: [SSEEvent] = []
        while let end = buffer.firstIndex(of: 0x0A) {
            var line = buffer[..<end]
            buffer.removeSubrange(...end)
            if line.last == 0x0D { line = line.dropLast() }
            if let event = handle(String(decoding: line, as: UTF8.self)) { out.append(event) }
        }
        return out
    }

    private mutating func handle(_ line: String) -> SSEEvent? {
        if line.isEmpty { // a blank line ends the event; its name never carries over
            defer { name = nil; data = [] }
            return data.isEmpty ? nil : SSEEvent(event: name ?? "message", data: data.joined(separator: "\n"))
        }
        if line.hasPrefix(":") { return nil }
        let (field, value) = line.firstIndex(of: ":").map { (line[..<$0], line[line.index(after: $0)...]) } ?? (line[...], "")
        let text = value.hasPrefix(" ") ? String(value.dropFirst()) : String(value)
        switch field {
        case "event": name = text
        case "data": data.append(text)
        default: break // id and retry are not used
        }
        return nil
    }
}
