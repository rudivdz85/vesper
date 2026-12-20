import Foundation
import Testing
@testable import VesperKit

@Test func parsesTheFourMessages() {
    #expect(BridgeMessage(body: ["type": "saveSecret", "key": "anthropic", "value": "s"]) == .saveSecret(key: "anthropic", value: "s"))
    #expect(BridgeMessage(body: ["type": "deleteSecret", "key": "mail:m-1_a"]) == .deleteSecret(key: "mail:m-1_a"))
    #expect(BridgeMessage(body: ["type": "openExternal", "url": "https://example.test/a"]) == .openExternal(URL(string: "https://example.test/a")!))
    #expect(BridgeMessage(body: ["type": "closePanel"]) == .closePanel)
}

@Test func parsesSpeakAndVoices() {
    #expect(BridgeMessage(body: ["type": "speak", "text": "Yes. R4,500 on Thu 11 Dec."]) == .speak(text: "Yes. R4,500 on Thu 11 Dec."))
    #expect(BridgeMessage(body: ["type": "speak", "text": String(repeating: "a", count: 4000)]) != nil)
    #expect(BridgeMessage(body: ["type": "voices"]) == .voices)
}

@Test func refusesBadSpeak() {
    let bad: [Any] = [
        ["type": "speak", "text": ""],
        ["type": "speak", "text": "  \n "],
        ["type": "speak", "text": String(repeating: "a", count: 4001)],
        ["type": "speak", "text": 5],
        ["type": "speak"],
        ["type": "speak", "text": "Hello.", "voice": "x"],
        ["type": "voices", "extra": true],
    ]
    for body in bad { #expect(BridgeMessage(body: body) == nil) }
}

@Test func spokenTextNeverShowsInADescription() {
    let m = BridgeMessage.speak(text: "Example Venue is owed R4,500.")
    for text in [String(describing: m), String(reflecting: m), "\(m)"] { #expect(!text.contains("R4,500")) }
    #expect(String(describing: m) == "speak(<hidden>)")
}

@Test func refusesUnknownTypesAndWrongShapes() {
    let bad: [Any] = [
        "closePanel", 42, [String: Any](), ["type": "launchMissiles"], ["type": 1],
        ["type": "closePanel", "extra": true],
        ["type": "saveSecret", "key": "anthropic"],
        ["type": "saveSecret", "key": "anthropic", "value": 5],
        ["type": "saveSecret", "key": "anthropic", "value": "s", "more": "x"],
        ["type": "deleteSecret"],
        ["type": "deleteSecret", "key": "anthropic", "value": "s"],
        ["type": "openExternal"], ["type": "openExternal", "url": 3],
    ]
    for body in bad { #expect(BridgeMessage(body: body) == nil) }
}

@Test func secretKeysAndValuesHaveOneShape() {
    for key in ["anthropic", "todohd", "truth", "dynasty", "google_client_secret", "mail:m1", "mail:A-b_9"] {
        #expect(BridgeMessage(body: ["type": "deleteSecret", "key": key]) != nil, "\(key)")
    }
    for key in ["", "Anthropic", "other", "mail:", "mail:a/b", "mail:a b", "mail:é", "mail:a:b", "mail:../x", " anthropic"] {
        #expect(BridgeMessage(body: ["type": "deleteSecret", "key": key]) == nil, "\(key)")
        #expect(BridgeMessage(body: ["type": "saveSecret", "key": key, "value": "s"]) == nil, "\(key)")
    }
    #expect(BridgeMessage(body: ["type": "saveSecret", "key": "anthropic", "value": ""]) == nil)
}

@Test func aSecretValueNeverShowsInADescription() {
    let m = BridgeMessage.saveSecret(key: "todohd", value: "hunter2")
    for text in [String(describing: m), String(reflecting: m), "\(m)"] { #expect(!text.contains("hunter2")) }
}

@Test func onlyWebAndMailAddressesOpenOutside() {
    for s in ["http://example.test", "https://example.test/x", "message://%3cid@example.test%3e", "HTTPS://example.test"] {
        #expect(Bridge.allowsExternal(URL(string: s)!), "\(s)")
    }
    for s in ["file:///etc/passwd", "javascript:alert(1)", "ftp://example.test", "x-apple.systempreferences:", "data:text/html,hi", "mailto:a@example.test", "/relative"] {
        #expect(!Bridge.allowsExternal(URL(string: s)!), "\(s)")
    }
}

@Test func theCoreOriginIsExact() {
    #expect(Bridge.isCoreOrigin(URL(string: "http://127.0.0.1:47411/")!))
    #expect(Bridge.isCoreOrigin(URL(string: "http://127.0.0.1:47411/assets/a.js?x=1")!))
    #expect(Bridge.isCoreOrigin(scheme: "http", host: "127.0.0.1", port: 47411))
    for s in ["https://127.0.0.1:47411/", "http://127.0.0.1/", "http://127.0.0.1:47412/", "http://localhost:47411/",
              "http://127.0.0.1:47411@example.test/", "http://example.test/?http://127.0.0.1:47411/", "file:///127.0.0.1:47411", "about:blank"] {
        #expect(!Bridge.isCoreOrigin(URL(string: s)!), "\(s)")
    }
    #expect(!Bridge.isCoreOrigin(scheme: "http", host: "127.0.0.1", port: 0))
}

@Test func theBridgeActsOnlyForTheCoresMainFrame() {
    #expect(Bridge.accepts(isMainFrame: true, scheme: "http", host: "127.0.0.1", port: 47411))
    #expect(!Bridge.accepts(isMainFrame: false, scheme: "http", host: "127.0.0.1", port: 47411))
    #expect(!Bridge.accepts(isMainFrame: true, scheme: "https", host: "example.test", port: 443))
    #expect(!Bridge.accepts(isMainFrame: true, scheme: "http", host: "127.0.0.1", port: 0))
}

@Test func parsesTheVoiceRegistrationMessages() {
    #expect(BridgeMessage(body: ["type": "voiceStatus"]) == .voiceStatus)
    #expect(BridgeMessage(body: ["type": "saveVoice"]) == .saveVoice)
    #expect(BridgeMessage(body: ["type": "removeVoice"]) == .removeVoice)
    for i in 0...4 { #expect(BridgeMessage(body: ["type": "recordVoiceSample", "index": i]) == .recordVoiceSample(index: i)) }
}

@Test func refusesBadVoiceRegistrationMessages() {
    let bad: [Any] = [
        ["type": "recordVoiceSample", "index": 5], ["type": "recordVoiceSample", "index": -1],
        ["type": "recordVoiceSample", "index": "2"], ["type": "recordVoiceSample", "index": 2.5],
        ["type": "recordVoiceSample"], ["type": "recordVoiceSample", "index": 1, "extra": true],
        ["type": "voiceStatus", "extra": true], ["type": "saveVoice", "fingerprint": [0.1]], ["type": "removeVoice", "index": 0],
    ]
    for body in bad { #expect(BridgeMessage(body: body) == nil, "\(body)") }
}

@Test func voiceMessagesNeverShowAPrintOrAudioInADescription() {
    for m in [BridgeMessage.voiceStatus, .recordVoiceSample(index: 3), .saveVoice, .removeVoice] {
        for text in [String(describing: m), String(reflecting: m), "\(m)"] { #expect(!text.contains("0.") && !text.contains("[")) }
    }
    #expect(String(describing: BridgeMessage.recordVoiceSample(index: 3)) == "recordVoiceSample(3)")
}
