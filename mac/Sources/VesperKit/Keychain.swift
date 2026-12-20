import Foundation
import Security

/// Generic passwords in the login keychain, one item per account under one service.
/// No value ever goes into an error, a log line or a description.
public struct Keychain: Sendable {
    /// Carries only the status code, never the item's value.
    public struct Failure: Error, CustomStringConvertible {
        public let status: OSStatus
        public var description: String { "Keychain error \(status)" }
    }

    /// The status code only: never an account's value.
    private static func log(_ what: String, _ status: OSStatus) {
        FileHandle.standardError.write(Data("vesper: \(what) (status \(status))\n".utf8))
    }

    private let service: String
    public init(service: String) { self.service = service }

    private func query(_ account: String? = nil) -> [String: Any] {
        var q: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service]
        q[kSecAttrAccount as String] = account
        return q
    }

    public func set(_ value: String, for key: String) throws {
        let data = Data(value.utf8)
        var status = SecItemUpdate(query(key) as CFDictionary, [kSecValueData as String: data] as CFDictionary)
        if status == errSecItemNotFound {
            var add = query(key)
            add[kSecValueData as String] = data
            status = SecItemAdd(add as CFDictionary, nil)
        }
        guard status == errSecSuccess else { throw Failure(status: status) }
    }

    public func get(_ key: String) -> String? { read(key).value }

    private func read(_ key: String) -> (status: OSStatus, value: String?) {
        var q = query(key)
        q[kSecReturnData as String] = true
        q[kSecMatchLimit as String] = kSecMatchLimitOne
        var out: CFTypeRef?
        let status = SecItemCopyMatching(q as CFDictionary, &out)
        return (status, (out as? Data).flatMap { String(data: $0, encoding: .utf8) })
    }

    /// Deleting an item that is not there is not an error.
    public func delete(_ key: String) throws {
        let status = SecItemDelete(query(key) as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else { throw Failure(status: status) }
    }

    /// The file-based keychain will not return many passwords in one query, so list the accounts, then read each.
    public func all() -> [String: String] {
        var q = query()
        q[kSecReturnAttributes as String] = true
        q[kSecMatchLimit as String] = kSecMatchLimitAll
        var out: CFTypeRef?
        let status = SecItemCopyMatching(q as CFDictionary, &out)
        guard status == errSecSuccess, let items = out as? [[String: Any]] else {
            if status != errSecItemNotFound { Self.log("could not list Keychain items", status) }
            return [:]
        }
        var result: [String: String] = [:]
        for item in items {
            guard let account = item[kSecAttrAccount as String] as? String else { continue }
            let (status, value) = read(account)
            if let value { result[account] = value } else { Self.log("could not read a Keychain item", status) }
        }
        return result
    }
}
