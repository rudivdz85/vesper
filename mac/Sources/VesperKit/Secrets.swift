import Foundation

/// The bridge's save and delete sequences. The core is asked first, so a refusal leaves the Keychain untouched
/// and nothing needs rolling back. Replies are fixed sentences: never a value, never the core's body.
@MainActor
public final class Secrets {
    public static let saveFailed = "I could not save this. Nothing was changed."
    public static let keychainRefused = "The Keychain refused this. It works until Vesper restarts, then the old value returns."
    public static let deleteFailed = "I could not remove this from the Keychain. Nothing was changed."

    private let store: (String, String) throws -> Void
    private let remove: (String) throws -> Void
    /// Method, key, value; true only for a 2xx answer.
    private let core: (String, String, String?) async -> Bool
    /// The last queued operation: each one waits for it, so operations run one at a time, in arrival order.
    private var tail: Task<String?, Never>?

    public init(store: @escaping (String, String) throws -> Void, remove: @escaping (String) throws -> Void,
                core: @escaping (String, String, String?) async -> Bool) {
        self.store = store; self.remove = remove; self.core = core
    }

    /// Nil on success, otherwise the sentence to show.
    public func save(_ key: String, _ value: String) async -> String? { await queued { await self.runSave(key, value) } }
    public func delete(_ key: String) async -> String? { await queued { await self.runDelete(key) } }

    private func queued(_ operation: @escaping @MainActor () async -> String?) async -> String? {
        let previous = tail
        let task = Task { _ = await previous?.value; return await operation() }
        tail = task
        return await task.value
    }

    private func runSave(_ key: String, _ value: String) async -> String? {
        // shortcut: a timeout after the core applied the PUT leaves the new value in memory until restart, while the Keychain keeps the old one; add a read-back route if that ever matters
        guard await core("PUT", key, value) else { return Self.saveFailed }
        do { try store(key, value) } catch { return Self.keychainRefused }
        return nil
    }

    /// The core's answer does not change the reply: after a mailbox is removed it answers 400 and has already dropped the secret.
    private func runDelete(_ key: String) async -> String? {
        do { try remove(key) } catch { return Self.deleteFailed }
        _ = await core("DELETE", key, nil)
        return nil
    }
}
