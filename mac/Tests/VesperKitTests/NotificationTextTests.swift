import Foundation
import Testing
@testable import VesperKit

@Test func interruptCarriesTitleBodyAndItemId() {
    let json = #"{"type":"interrupt","itemId":"i-42","title":"Ops call moved","body":"Now at 10:00."}"#
    #expect(NotificationText.make(eventData: json) == NotificationContent(title: "Ops call moved", body: "Now at 10:00.", itemId: "i-42"))
}

@Test func briefsUseTheTwoFixedSentences() {
    #expect(NotificationText.make(eventData: #"{"type":"brief","kind":"morning"}"#) == NotificationContent(title: "Vesper", body: "Your morning brief is ready.", itemId: nil))
    #expect(NotificationText.make(eventData: #"{"type":"brief","kind":"evening"}"#)?.body == "Your evening brief is ready.")
}

@Test func malformedEventsShowNothing() {
    let bad = [
        "", "not json", "[]", "{}", #"{"type":"view"}"#, #"{"type":"nope"}"#,
        #"{"type":"brief"}"#, #"{"type":"brief","kind":"noon"}"#,
        #"{"type":"interrupt","title":"t","body":"b"}"#, #"{"type":"interrupt","itemId":"","title":"t","body":"b"}"#,
        #"{"type":"interrupt","itemId":"i","title":7,"body":"b"}"#, #"{"type":"interrupt","itemId":"i","title":"t"}"#,
    ]
    for s in bad { #expect(NotificationText.make(eventData: s) == nil) }
}

@Test func itemUrlEncodesTheIdSoItStaysInTheFragment() {
    let id = #"a/b?c#d "e" </script>%2F"#
    let url = Bridge.itemURL(itemId: id)
    #expect(Bridge.isCoreOrigin(url))
    #expect(url.path == "/")
    #expect(url.query == nil)
    #expect(url.fragment(percentEncoded: false) == "/item/" + id)
    #expect(url.fragment(percentEncoded: true)?.dropFirst("/item/".count).contains(where: { "/?# \"<>%".contains($0) && $0 != "%" }) == false)
}

private func interrupt(title: String, body: String = "b") -> String {
    String(decoding: try! JSONSerialization.data(withJSONObject: ["type": "interrupt", "itemId": "i", "title": title, "body": body]), as: UTF8.self)
}

@Test func bidiOverridesAndControlCharactersAreRemoved() {
    #expect(NotificationText.make(eventData: interrupt(title: "Pay \u{202E}fdp.exe\u{0007}", body: "a\u{200B}b\u{0000}c"))
        == NotificationContent(title: "Pay fdp.exe", body: "abc", itemId: "i"))
}

@Test func newlinesAndRunsOfSpacesBecomeOneSpace() {
    #expect(NotificationText.make(eventData: interrupt(title: "  Ops\r\n\n call \t moved\u{2028}now  "))?.title == "Ops call moved now")
}

@Test func anOverLongTitleAndBodyAreCutWithAnEllipsis() {
    let n = NotificationText.make(eventData: interrupt(title: String(repeating: "t", count: 500), body: String(repeating: "b", count: 500)))!
    #expect(n.title == String(repeating: "t", count: 79) + "…")
    #expect(n.body == String(repeating: "b", count: 199) + "…")
    // at the limit nothing is cut
    #expect(NotificationText.make(eventData: interrupt(title: String(repeating: "t", count: 80), body: String(repeating: "b", count: 200)))?.title.count == 80)
}

@Test func aTitleThatIsEmptyAfterCleaningShowsNothing() {
    #expect(NotificationText.make(eventData: interrupt(title: "\u{202E}\u{0007}\u{200B} \n ")) == nil)
}

@Test func spokenText() {
    #expect(NotificationContent(title: "Example Venue", body: "Wants the load-in time confirmed.", itemId: "i-1").spoken == "Example Venue. Wants the load-in time confirmed.")
    #expect(NotificationContent(title: "Vesper", body: "Your morning brief is ready.", itemId: nil).spoken == "Your morning brief is ready.")
    #expect(NotificationContent(title: "Example Venue", body: "", itemId: "i-1").spoken == "Example Venue")
}
