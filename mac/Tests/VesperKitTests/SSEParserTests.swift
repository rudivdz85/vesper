import Testing
@testable import VesperKit

@Test func parsesAcrossChunks() {
    var p = SSEParser()
    #expect(p.feed("event: inter").isEmpty)
    #expect(p.feed("rupt\ndata: {\"a\":1}\n\n: keep-alive\n\nevent: view\ndata: {}\n\n") == [SSEEvent(event: "interrupt", data: "{\"a\":1}"), SSEEvent(event: "view", data: "{}")])
}

@Test func joinsMultiLineData() {
    var p = SSEParser()
    #expect(p.feed("data: a\ndata: b\n\n") == [SSEEvent(event: "message", data: "a\nb")])
}

@Test func acceptsCRLFLineEndings() {
    var p = SSEParser()
    #expect(p.feed("event: view\r\ndata: {}\r\n\r\n") == [SSEEvent(event: "view", data: "{}")])
    // the CR and LF of one ending may arrive in different chunks
    #expect(p.feed("data: x\r").isEmpty)
    #expect(p.feed("\n\r\n") == [SSEEvent(event: "message", data: "x")])
}

@Test func acceptsAFieldWithNoSpaceAfterTheColon() {
    var p = SSEParser()
    #expect(p.feed("event:view\ndata:{}\n\n") == [SSEEvent(event: "view", data: "{}")])
    // only one leading space is dropped
    #expect(p.feed("data:  two\n\n") == [SSEEvent(event: "message", data: " two")])
}

@Test func ignoresCommentLines() {
    var p = SSEParser()
    #expect(p.feed(": keep-alive\n\n").isEmpty)
    #expect(p.feed("data: a\n: between\ndata: b\n\n") == [SSEEvent(event: "message", data: "a\nb")])
}

@Test func anEventNameAppliesToTheNextEventOnly() {
    var p = SSEParser()
    #expect(p.feed("event: view\ndata: 1\n\ndata: 2\n\n") == [SSEEvent(event: "view", data: "1"), SSEEvent(event: "message", data: "2")])
}

@Test func aBlockWithNoDataDispatchesNothingAndDropsItsName() {
    var p = SSEParser()
    #expect(p.feed("event: view\n\ndata: 1\n\n") == [SSEEvent(event: "message", data: "1")])
}
