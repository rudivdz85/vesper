import Testing
@testable import VesperKit

@Test func tapWithPanelClosedOpensItOnRelease() {
    var k = TalkKey()
    #expect(k.press(panelOpen: false, speaking: false) == [])
    #expect(k.release() == [.showPanel])
}

@Test func holdWithPanelClosedNeverShowsIt() {
    var k = TalkKey()
    #expect(k.press(panelOpen: false, speaking: false) == [])
    #expect(k.holdElapsed() == [.startListening])
    #expect(k.release() == [.stopAndSend])
}

@Test func tapWithPanelOpenClosesItOnRelease() {
    var k = TalkKey()
    #expect(k.press(panelOpen: true, speaking: false) == [])
    #expect(k.release() == [.closePanel])
}

@Test func tapWhileSpeakingOnlyStopsHer() {
    for open in [true, false] {
        var k = TalkKey()
        #expect(k.press(panelOpen: open, speaking: true) == [.stopSpeech])
        #expect(k.release() == [])
    }
}

@Test func holdStartsListeningAndReleaseSends() {
    var k = TalkKey()
    _ = k.press(panelOpen: true, speaking: false)
    #expect(k.holdElapsed() == [.startListening])
    #expect(k.listening)
    #expect(k.release() == [.stopAndSend])
    #expect(!k.listening)
    #expect(!k.keyDown)
}

@Test func holdWhileSpeakingWithPanelClosedStopsHerThenListens() {
    var k = TalkKey()
    #expect(k.press(panelOpen: false, speaking: true) == [.stopSpeech])
    #expect(k.holdElapsed() == [.startListening])
}

@Test func repeatedPressWhileHeldChangesNothing() {
    var k = TalkKey()
    _ = k.press(panelOpen: true, speaking: false)
    #expect(k.press(panelOpen: true, speaking: false) == [])
    _ = k.holdElapsed()
    #expect(k.press(panelOpen: true, speaking: true) == [])
    #expect(k.listening)
}

@Test func limitSendsAndTheLaterReleaseDoesNothing() {
    var k = TalkKey()
    _ = k.press(panelOpen: true, speaking: false)
    _ = k.holdElapsed()
    #expect(k.limitReached() == [.stopAndSend])
    #expect(k.keyDown)
    #expect(!k.listening)
    #expect(k.release() == [])
    #expect(!k.keyDown)
}

@Test func modifiersUpActsAsRelease() {
    var open = TalkKey()
    _ = open.press(panelOpen: true, speaking: false)
    #expect(open.modifiersUp() == [.closePanel])
    #expect(!open.keyDown)

    var closed = TalkKey()
    _ = closed.press(panelOpen: false, speaking: false)
    #expect(closed.modifiersUp() == [.showPanel]) // a lost key-up after a tap counts as the tap
    #expect(!closed.keyDown)

    var speaking = TalkKey()
    _ = speaking.press(panelOpen: true, speaking: true)
    #expect(speaking.modifiersUp() == [])
    #expect(!speaking.keyDown)

    var heard = TalkKey()
    _ = heard.press(panelOpen: true, speaking: false)
    _ = heard.holdElapsed()
    #expect(heard.modifiersUp() == [.stopAndSend])
    #expect(!heard.keyDown)

    var spent = TalkKey()
    _ = spent.press(panelOpen: true, speaking: false)
    _ = spent.holdElapsed()
    _ = spent.limitReached()
    #expect(spent.modifiersUp() == [])
    #expect(!spent.keyDown)
}

@Test func lostReleaseThenNextPressWorks() {
    var k = TalkKey()
    _ = k.press(panelOpen: true, speaking: false)
    _ = k.holdElapsed()
    #expect(k.modifiersUp() == [.stopAndSend])
    #expect(k.press(panelOpen: true, speaking: false) == [])
    #expect(k.holdElapsed() == [.startListening])
}

// Without the modifier watch (macOS hiding the keys), a lost key-up costs one press at most, never the key for good.
@Test func lostReleaseWithoutTheWatchCostsOnePressAtMost() {
    var k = TalkKey()
    _ = k.press(panelOpen: true, speaking: false)
    _ = k.holdElapsed()
    #expect(k.limitReached() == [.stopAndSend]) // the key-up never came; the 60 s cap sent the question
    #expect(k.press(panelOpen: true, speaking: false) == []) // still "down", so this press does nothing
    #expect(k.release() == []) // its key-up clears the stuck state
    #expect(k.press(panelOpen: true, speaking: false) == [])
    #expect(k.holdElapsed() == [.startListening])
}

@Test func strayEventsWhenIdleDoNothing() {
    var k = TalkKey()
    #expect(k.holdElapsed() == [])
    #expect(k.release() == [])
    #expect(k.limitReached() == [])
    #expect(k.modifiersUp() == [])
    #expect(!k.keyDown)
}
