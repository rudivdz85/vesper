import Foundation
import Testing
@testable import VesperKit

@Test func keychainRoundTrip() throws {
    let k = Keychain(service: "app.vesper.tests.\(UUID().uuidString)")
    defer { try? k.delete("a"); try? k.delete("mail:m1") }
    try k.set("v1", for: "a"); try k.set("v2", for: "a"); try k.set("x", for: "mail:m1")
    #expect(k.get("a") == "v2"); #expect(k.all() == ["a": "v2", "mail:m1": "x"])
    try k.delete("a"); try k.delete("mail:m1"); #expect(k.all().isEmpty)
}

@Test func keychainDeleteOfAMissingItemIsNotAnError() throws {
    let k = Keychain(service: "app.vesper.tests.\(UUID().uuidString)")
    defer { try? k.delete("absent") }
    try k.delete("absent")
    #expect(k.get("absent") == nil)
}
