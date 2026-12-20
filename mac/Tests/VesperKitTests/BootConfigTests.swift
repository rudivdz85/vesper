import Foundation
import Testing
@testable import VesperKit

@Test func bootLineMatchesTheCore() throws {
    let line = try BootConfig(port: 47411, token: "t", dataDir: "/d", uiDir: "/u", migrationsDir: "/m", secrets: ["anthropic": "k"]).line()
    let obj = try JSONSerialization.jsonObject(with: line.dropLast()) as! [String: Any]
    #expect(Set(obj.keys) == ["port", "token", "dataDir", "uiDir", "migrationsDir", "secrets"])
    #expect(obj["port"] as? Int == 47411)
    #expect((obj["secrets"] as? [String: String]) == ["anthropic": "k"])
    #expect(line.last == UInt8(ascii: "\n"))
    #expect(line.filter { $0 == UInt8(ascii: "\n") }.count == 1)
}

@Test func tokenIsFreshHex() throws {
    let a = try BootConfig.randomToken(), b = try BootConfig.randomToken()
    #expect(a.count == 64 && a.allSatisfy(\.isHexDigit))
    #expect(a != b)
}

@Test func descriptionsHideTheTokenAndEverySecret() {
    let c = BootConfig(port: 47411, token: "tok-123", dataDir: "/d", uiDir: "/u", migrationsDir: "/m", secrets: ["anthropic": "key-456", "mail:m1": "pw-789"])
    var dumped = ""; dump(c, to: &dumped)
    for text in [String(describing: c), String(reflecting: c), "\(c)", dumped] {
        for secret in ["tok-123", "key-456", "pw-789"] { #expect(!text.contains(secret)) }
    }
    #expect(String(describing: c).contains("anthropic"))
}
