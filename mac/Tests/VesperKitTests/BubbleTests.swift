import Testing
import Foundation
@testable import VesperKit

private func run(_ signals: BubbleSignal...) -> (BubbleRule, [Bool]) {
    var r = BubbleRule()
    let opens = signals.map { r.handle($0) }
    return (r, opens)
}

private let toListening: [BubbleSignal] = [.hold(panelOpen: false), .microphoneOn]
private let toThinking: [BubbleSignal] = toListening + [.finalWords(delivered: true)]

private func run(thenAfterThinking more: BubbleSignal...) -> (BubbleRule, [Bool]) {
    var r = BubbleRule()
    for s in toThinking { _ = r.handle(s) }
    let opens = more.map { r.handle($0) }
    return (r, opens)
}

// MARK: table rows

@Test func holdWithPanelOpenHides() {
    var r = BubbleRule()
    for s in toListening { _ = r.handle(s) }
    let o = r.handle(.hold(panelOpen: true)); #expect(!o); #expect(r.state == .hidden)
}
@Test func holdAloneShowsNothingUntilTheMicrophoneIsOn() {
    var r = BubbleRule()
    var o = r.handle(.hold(panelOpen: false)); #expect(!o); #expect(r.state == .hidden)
    o = r.handle(.microphoneOn); #expect(!o); #expect(r.state == .listening)
}
@Test func microphoneOnAfterAHoldOverTheOpenPanelShowsNothing() {
    let (r, o) = run(.hold(panelOpen: true), .microphoneOn)
    #expect(r.state == .hidden); #expect(o == [false, false])
}
@Test func deliveredWordsStartThinking() {
    let (r, o) = run(.hold(panelOpen: false), .microphoneOn, .finalWords(delivered: true))
    #expect(r.state == .thinking); #expect(o == [false, false, false])
}
@Test func undeliveredWordsOpenThePanel() {
    let (r, o) = run(.hold(panelOpen: false), .microphoneOn, .finalWords(delivered: false))
    #expect(r.state == .hidden); #expect(o == [false, false, true])
}
@Test func failureBeforeTheMicrophoneIsOnOpensThePanel() {
    let (r, o) = run(.hold(panelOpen: false), .failed)
    #expect(r.state == .hidden); #expect(o == [false, true])
}
@Test func failureWhileListeningOpensThePanel() {
    let (r, o) = run(.hold(panelOpen: false), .microphoneOn, .failed)
    #expect(r.state == .hidden); #expect(o == [false, false, true])
}
@Test func answerSoundSpeaksFromThinkingAndDone() {
    let (a, ao) = run(thenAfterThinking: .answerSound)
    #expect(a.state == .speaking); #expect(ao == [false])
    let (b, bo) = run(thenAfterThinking: .thinkingLimit, .answerSound)
    #expect(b.state == .speaking); #expect(bo == [false, false])
}
@Test func speakerIdleFinishesSpeaking() {
    let (r, o) = run(thenAfterThinking: .answerSound, .speakerIdle)
    #expect(r.state == .done); #expect(o == [false, false])
}
@Test func refusedForOtherReasonsLingers() {
    for why in [SpeechRefusal.switchOff, .screenLocked, .microphoneInUse, .settingsUnreadable] {
        let (r, o) = run(thenAfterThinking: .answerRefused(why))
        #expect(r.state == .done); #expect(o == [false])
    }
}
@Test func thinkingLimitEndsThinking() {
    let (r, o) = run(thenAfterThinking: .thinkingLimit)
    #expect(r.state == .done); #expect(o == [false])
}
@Test func lingerOverHidesFromDone() {
    let (r, o) = run(thenAfterThinking: .thinkingLimit, .lingerOver)
    #expect(r.state == .hidden); #expect(o == [false, false])
}
@Test func clickOpensThePanelFromEveryLiveState() {
    let live: [[BubbleSignal]] = [
        toListening,
        toThinking,
        toThinking + [.answerSound],
        toThinking + [.thinkingLimit],
    ]
    for setup in live {
        var r = BubbleRule()
        for s in setup { _ = r.handle(s) }
        let o = r.handle(.clicked); #expect(o); #expect(r.state == .hidden)
    }
}
@Test func panelOpenedHidesFromEveryLiveState() {
    let live: [[BubbleSignal]] = [
        toListening,
        toThinking,
        toThinking + [.answerSound],
        toThinking + [.thinkingLimit],
    ]
    for setup in live {
        var r = BubbleRule()
        for s in setup { _ = r.handle(s) }
        let o = r.handle(.panelOpened); #expect(!o); #expect(r.state == .hidden)
    }
}

// MARK: named behaviours

@Test func aSpokenQuestionRunsThrough() {
    var r = BubbleRule()
    var o = r.handle(.hold(panelOpen: false)); #expect(!o); #expect(r.state == .hidden)
    o = r.handle(.microphoneOn); #expect(!o); #expect(r.state == .listening)
    o = r.handle(.finalWords(delivered: true)); #expect(!o); #expect(r.state == .thinking)
    o = r.handle(.answerSound); #expect(!o); #expect(r.state == .speaking)
    o = r.handle(.speakerIdle); #expect(!o); #expect(r.state == .done)
    o = r.handle(.lingerOver); #expect(!o); #expect(r.state == .hidden)
}
@Test func holdWithPanelOpenShowsNoBubbleAndIgnoresTheRest() {
    let (r, o) = run(.hold(panelOpen: true), .microphoneOn, .finalWords(delivered: true), .answerSound, .failed)
    #expect(r.state == .hidden); #expect(o == [false, false, false, false, false])
}
@Test func refusedWhileListeningChangesNothing() {
    let (r, o) = run(.hold(panelOpen: false), .microphoneOn, .finalWords(delivered: true), .hold(panelOpen: false), .microphoneOn, .answerRefused(.listening))
    #expect(r.state == .listening); #expect(o == [false, false, false, false, false, false])
}
@Test func refusedWhileThinkingAfterANewHoldChangesNothing() {
    var r = BubbleRule()
    for s in [BubbleSignal.hold(panelOpen: false), .microphoneOn, .finalWords(delivered: true), .hold(panelOpen: false)] { _ = r.handle(s) }
    let opens = r.handle(.answerRefused(.listening))
    #expect(r.state == .thinking); #expect(!opens)
}
@Test func lateAnswerAfterTheLimitStillSpeaks() {
    let (r, _) = run(thenAfterThinking: .thinkingLimit, .answerSound)
    #expect(r.state == .speaking)
}
@Test func notificationDuringThinkingChangesNothing() {
    let (r, o) = run(thenAfterThinking: .speakerIdle)
    #expect(r.state == .thinking); #expect(o == [false])
}
@Test func hiddenStaysHiddenForThatQuestion() {
    let (r, o) = run(thenAfterThinking: .clicked, .answerSound, .speakerIdle)
    #expect(r.state == .hidden); #expect(o == [true, false, false])
}
@Test func newHoldDuringTheLingerListensAgain() {
    var r = run(thenAfterThinking: .thinkingLimit).0
    var o = r.handle(.hold(panelOpen: false)); #expect(!o); #expect(r.state == .done)
    o = r.handle(.microphoneOn); #expect(!o); #expect(r.state == .listening)
}
@Test func quickReHoldDuringThinkingListensAgain() {
    let (r, o) = run(.hold(panelOpen: false), .microphoneOn, .finalWords(delivered: true), .hold(panelOpen: false), .microphoneOn)
    #expect(r.state == .listening); #expect(o == [false, false, false, false, false])
}
@Test func panelOpenedHidesWithoutOpening() {
    let (r, o) = run(thenAfterThinking: .answerSound, .panelOpened)
    #expect(r.state == .hidden); #expect(o == [false, false])
}
@Test func strayClocksDoNothing() {
    var r = BubbleRule()
    var o = r.handle(.lingerOver); #expect(!o); o = r.handle(.thinkingLimit); #expect(!o); #expect(r.state == .hidden)
    for s in toListening { _ = r.handle(s) }
    o = r.handle(.lingerOver); #expect(!o); o = r.handle(.thinkingLimit); #expect(!o); #expect(r.state == .listening)
}

// MARK: events, messages, url

@Test func eventJSON() {
    let s = BubbleEvent.state(.thinking).json
    #expect(s["type"] as? String == "state"); #expect(s["state"] as? String == "thinking")
    let l = BubbleEvent.level(0.5).json
    #expect(l["type"] as? String == "level"); #expect(l["value"] as? Double == 0.5)
    let b = BubbleEvent.breathe.json
    #expect(b["type"] as? String == "breathe"); #expect(b.count == 1)
}
@Test func showAnswerMessage() {
    #expect(BubbleMessage.isShowAnswer(["type": "showAnswer"]))
    #expect(!BubbleMessage.isShowAnswer(["type": "showAnswer", "x": 1]))
    #expect(!BubbleMessage.isShowAnswer(["type": "other"]))
    #expect(!BubbleMessage.isShowAnswer("showAnswer"))
    #expect(!BubbleMessage.isShowAnswer([String: Any]()))
}
@Test func bubbleURL() {
    #expect(Bridge.bubbleURL.absoluteString == "http://127.0.0.1:47411/bubble.html")
    #expect(Bridge.isCoreOrigin(Bridge.bubbleURL))
}

// MARK: Hey Vesper

@Test func wakeWithPanelClosedListens() {
    var r = BubbleRule()
    do { let a = r.handle(.wake(panelOpen: false)); #expect(!a) }; #expect(r.state == .listening)
}
@Test func wakeWithPanelOpenStaysHidden() {
    var r = BubbleRule()
    do { let a = r.handle(.wake(panelOpen: true)); #expect(!a) }; #expect(r.state == .hidden)
}
@Test func quietEndHidesWithoutPanel() {
    let routes: [[BubbleSignal]] = [toListening, toThinking, toThinking + [.answerSound], toThinking + [.thinkingLimit]]
    for route in routes {
        var r = BubbleRule()
        for s in route { _ = r.handle(s) }
        do { let a = r.handle(.quietEnd); #expect(!a) }; #expect(r.state == .hidden)
    }
}
@Test func undeliveredWakeWordsEndQuietly() {
    var r = BubbleRule()
    _ = r.handle(.wake(panelOpen: false))
    do { let a = r.handle(.finalWords(delivered: false)); #expect(!a) }; #expect(r.state == .hidden)
    _ = r.handle(.hold(panelOpen: false)); _ = r.handle(.microphoneOn)
    do { let a = r.handle(.finalWords(delivered: false)); #expect(a) } // a hold's undelivered words still open the panel
}
@Test func aWakeFailureNeverOpensThePanel() {
    var r = BubbleRule()
    _ = r.handle(.wake(panelOpen: false))
    do { let a = r.handle(.failed); #expect(!a) }
    _ = r.handle(.hold(panelOpen: false))
    do { let a = r.handle(.failed); #expect(a) } // a hold's failure still opens it
}
@Test func followUpListensAgain() {
    var r = BubbleRule()
    for s in toThinking + [.thinkingLimit] { _ = r.handle(s) }
    #expect(r.state == .done)
    do { let a = r.handle(.followUp); #expect(!a) }; #expect(r.state == .listening)
    do { let a = r.handle(.followUpLapsed); #expect(!a) }; #expect(r.state == .done)
}
