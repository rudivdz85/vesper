import Testing
@testable import VesperKit

private let second = (0..<16_000).map(Float.init)
private let twoSeconds = (0..<32_000).map(Float.init)
private let phrasePreRoll = Array(twoSeconds.suffix(24_000))

/// Open on engine session 1, with 2 s of audio heard.
private func heard() -> PhraseBuffers<Int> {
    var b = PhraseBuffers<Int>()
    b.resume(session: 1)
    _ = b.take(twoSeconds)
    return b
}

/// The phrase was just detected: the question is marked, 1.5 s of pre-roll ready to replay.
private func marked() -> PhraseBuffers<Int> {
    var b = heard()
    b.mark(phrase: true)
    return b
}

@Test func theQuestionKeepsEverythingSinceTheMarkHoweverLateAttachIs() {
    var b = marked()
    for chunk in [[1], [2, 3], Array(second)] as [[Float]] { #expect(b.take(chunk) == nil) } // the Listener is still starting
    #expect(b.attach(7) == phrasePreRoll + [1, 2, 3] + second)
    #expect(b.take([4]) == 7) // then live
}

@Test func theCheckClipStartsAtTheMarkNotThePreRoll() {
    var b = marked()
    _ = b.take([1, 2])
    _ = b.attach(7)
    _ = b.take([3])
    #expect(b.takeQuestion() == [1, 2, 3])
    #expect(b.takeQuestion() == [])
}

@Test func theReplayHoldsTheWholePhrase() {
    #expect(PhraseBuffers<Int>.phrasePreRoll == 24_000) // 1.5 s at 16 kHz
    var b = marked()
    #expect(b.attach(7) == phrasePreRoll)
}

@Test func aPeekLeavesTheQuestionWhole() {
    var b = marked()
    _ = b.take([1])
    _ = b.attach(7)
    _ = b.take([2, 3])
    #expect(b.peekQuestion(last: 2) == [2, 3])
    #expect(b.peekQuestion(last: 5) == [1, 2, 3]) // never the pre-roll
    #expect(b.takeQuestion() == [1, 2, 3])
}

@Test func aFollowUpMarkReplaysOnlyWhatCameAfterIt() {
    var b = heard()
    b.mark(phrase: false)
    _ = b.take([5, 6])
    #expect(b.attach(7) == [5, 6])
    #expect(b.takeQuestion() == [5, 6])
}

@Test func attachWithoutAMarkStartsTheQuestionThere() {
    var b = heard()
    #expect(b.attach(7) == [])
    #expect(b.take([1]) == 7)
    #expect(b.takeQuestion() == [1])
}

@Test func nothingIsCollectedWithoutAMark() {
    var b = heard()
    #expect(b.take([1]) == nil)
    #expect(b.takeQuestion() == [])
}

@Test func detachEndsTheQuestionButKeepsItsClip() {
    var b = marked()
    _ = b.attach(7)
    _ = b.take([1])
    b.detach()
    #expect(b.tap == nil)
    #expect(b.take([2]) == nil)
    #expect(b.takeQuestion() == [1])
    #expect(b.lastTwoSeconds.suffix(2) == [1, 2]) // the ring still fills
}

@Test func unmarkDropsAQuestionNoTapTook() {
    var b = marked()
    _ = b.take([1])
    b.unmark()
    #expect(b.take([2]) == nil)
    #expect(b.takeQuestion() == [])
    #expect(b.attach(7) == []) // starts afresh
}

@Test func unmarkLeavesAnAttachedQuestionAlone() {
    var b = marked()
    _ = b.attach(7)
    b.unmark() // a late "nothing woke" from an earlier detection
    #expect(b.take([1]) == 7)
    #expect(b.takeQuestion() == [1])
}

@Test func aNewMarkStartsAfresh() {
    var b = marked()
    _ = b.take([1])
    b.mark(phrase: true)
    #expect(b.takeQuestion() == [])
    #expect(b.attach(7) == Array((twoSeconds + [1]).suffix(24_000)))
}

@Test func theRingIsTheLastTwoSeconds() {
    var b = heard()
    _ = b.take(second); _ = b.take([5])
    #expect(b.lastTwoSeconds == Array((twoSeconds + second + [5]).suffix(32_000)))
}

@Test func onlyTheOpenEngineIsTaken() {
    var b = PhraseBuffers<Int>()
    #expect(!b.takes(from: 1)) // not open yet
    b.resume(session: 1)
    #expect(b.takes(from: 1))
    b.resume(session: 2) // restarted after a microphone change
    #expect(!b.takes(from: 1))
    #expect(b.takes(from: 2))
    b.stop() // failed: nothing more until it is opened again
    #expect(!b.takes(from: 2))
    b.resume(session: 3)
    b.close()
    #expect(!b.takes(from: 3))
}

@Test func aRestartKeepsTheRingTheMarkTheTapAndTheQuestion() {
    var b = marked()
    _ = b.take([1])
    b.resume(session: 2)
    #expect(b.attach(7) == phrasePreRoll + [1])
    b.resume(session: 3)
    #expect(b.tap == 7)
    #expect(b.take([2]) == 7)
    #expect(b.takeQuestion() == [1, 2])
    #expect(b.lastTwoSeconds.suffix(2) == [1, 2])
}

@Test func closeEmptiesEverything() {
    var b = marked()
    _ = b.attach(7)
    _ = b.take([1])
    b.close()
    #expect(b.tap == nil)
    #expect(b.lastTwoSeconds == [])
    #expect(b.takeQuestion() == [])
}

@Test func forgetEmptiesOnlyTheRing() {
    var b = heard()
    b.forget()
    #expect(b.lastTwoSeconds == [])
    b.mark(phrase: true)
    #expect(b.attach(7) == []) // nothing from before the forget is replayed
}
