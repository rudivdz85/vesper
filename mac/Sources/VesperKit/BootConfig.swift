import Foundation
import Security

/// The one JSON line the core reads from its standard input. Never print or log it.
public struct BootConfig: Codable, Sendable {
    public var port: Int; public var token: String; public var dataDir: String; public var uiDir: String; public var migrationsDir: String; public var secrets: [String: String]
    public init(port: Int, token: String, dataDir: String, uiDir: String, migrationsDir: String, secrets: [String: String]) {
        self.port = port; self.token = token; self.dataDir = dataDir; self.uiDir = uiDir; self.migrationsDir = migrationsDir; self.secrets = secrets
    }

    /// One JSON line ending in "\n" (JSON strings escape newlines, so the line stays one line).
    public func line() throws -> Data {
        let encoder = JSONEncoder()
        encoder.outputFormatting = .withoutEscapingSlashes
        return try encoder.encode(self) + Data("\n".utf8)
    }

    /// 32 random bytes as hex.
    public static func randomToken() throws -> String {
        var bytes = [UInt8](repeating: 0, count: 32)
        guard SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes) == errSecSuccess else { throw CocoaError(.coderInvalidValue) }
        return bytes.map { String(format: "%02x", $0) }.joined()
    }
}

extension BootConfig: CustomStringConvertible, CustomDebugStringConvertible, CustomReflectable {
    /// The token and every secret value are hidden; only the secrets' names show.
    public var description: String {
        "BootConfig(port: \(port), token: <hidden>, dataDir: \(dataDir), uiDir: \(uiDir), migrationsDir: \(migrationsDir), secrets: \(secrets.keys.sorted()) <values hidden>)"
    }
    public var debugDescription: String { description }
    public var customMirror: Mirror { Mirror(self, children: ["config": description]) }
}
