import Foundation
import Testing
@testable import VesperKit

private struct Refused: Error {}

/// What reached the Keychain and core closures, in order.
@MainActor private final class Log {
    var events: [String] = []
}

@MainActor private func secrets(_ log: Log, core: Bool = true, coreDelay: @escaping (String) -> Duration = { _ in .zero },
                                 store: ((String, String) throws -> Void)? = nil, remove: ((String) throws -> Void)? = nil) -> Secrets {
    Secrets(
        store: { key, value in try (store ?? { _, _ in })(key, value); log.events.append("keychain set \(key)=\(value)") },
        remove: { key in try (remove ?? { _ in })(key); log.events.append("keychain delete \(key)") },
        core: { method, key, value in
            try? await Task.sleep(for: coreDelay(value ?? ""))
            log.events.append("core \(method) \(key)\(value.map { "=\($0)" } ?? "")")
            return core
        })
}

@MainActor @Test func aSaveTheCoreRefusesNeverTouchesTheKeychain() async {
    let log = Log()
    let reply = await secrets(log, core: false).save("anthropic", "s1")
    #expect(reply == Secrets.saveFailed)
    #expect(log.events == ["core PUT anthropic=s1"])
}

@MainActor @Test func aSaveTheCoreCannotTakeNeverTouchesTheKeychain() async {
    // The core closure answers false for an unreachable core as for a refusal; the Keychain is never asked.
    let log = Log()
    let s = Secrets(store: { _, _ in log.events.append("keychain") }, remove: { _ in log.events.append("keychain") },
                    core: { _, _, _ in false })
    #expect(await s.save("todohd", "s1") == Secrets.saveFailed)
    #expect(log.events.isEmpty)
}

@MainActor @Test func aSaveTheKeychainRefusesSaysSo() async {
    let log = Log()
    let reply = await secrets(log, store: { _, _ in throw Refused() }).save("anthropic", "s1")
    #expect(reply == Secrets.keychainRefused)
    #expect(log.events == ["core PUT anthropic=s1"])
}

@MainActor @Test func aSaveLandsInTheKeychain() async throws {
    let k = Keychain(service: "app.vesper.tests.\(UUID().uuidString)")
    defer { try? k.delete("anthropic") }
    let s = Secrets(store: { try k.set($1, for: $0) }, remove: { try k.delete($0) }, core: { _, _, _ in true })
    #expect(await s.save("anthropic", "s1") == nil)
    #expect(k.get("anthropic") == "s1")
}

@MainActor @Test func aDeleteTheKeychainRefusesNeverReachesTheCore() async {
    let log = Log()
    let reply = await secrets(log, remove: { _ in throw Refused() }).delete("mail:m1")
    #expect(reply == Secrets.deleteFailed)
    #expect(log.events.isEmpty)
}

@MainActor @Test func aDeleteSucceedsWhateverTheCoreAnswers() async {
    let log = Log()
    #expect(await secrets(log, core: false).delete("mail:m1") == nil)
    #expect(log.events == ["keychain delete mail:m1", "core DELETE mail:m1"])
}

@MainActor @Test func twoSavesForOneKeyKeepTheirOrder() async {
    let log = Log()
    // The first save's core call is slow, so without queueing the second would overtake it.
    let s = secrets(log, coreDelay: { $0 == "first" ? .milliseconds(200) : .zero })
    // Main-actor tasks start in the order they are made, so "first" arrives first.
    let a = Task { await s.save("anthropic", "first") }
    let b = Task { await s.save("anthropic", "second") }
    _ = await (a.value, b.value)
    #expect(log.events == ["core PUT anthropic=first", "keychain set anthropic=first", "core PUT anthropic=second", "keychain set anthropic=second"])
}
