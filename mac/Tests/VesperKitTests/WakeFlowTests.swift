import Testing
import Foundation
@testable import VesperKit

private let base = ContinuousClock.now
private func t(_ ms: Int) -> ContinuousClock.Instant { base.advanced(by: .milliseconds(ms)) }

/// Woken at 0, the Listener hearing at once.
private func woken() -> WakeFlow {
    var f = WakeFlow()
    _ = f.phrase(score: VoiceCheck.phraseThreshold, at: t(0))
    _ = f.listenerOn(at: t(0))
    return f
}
/// Woken, spoke at 600 ms, paused until the question ended.
private func checking() -> WakeFlow {
    var f = woken()
    _ = f.level(0.5, at: t(600))
    do { let a = f.tick(at: t(2_600)); #expect(a == [.checkQuestion]) }
    return f
}
/// Sent; the answer is being spoken.
private func answering() -> WakeFlow {
    var f = checking()
    _ = f.heard(.final("Hey Vesper, what is on today"))
    do { let a = f.checked(score: 1); #expect(a == [.send("what is on today")]) }
    return f
}
/// The answer was spoken; the follow-up opened at 20 s.
private func followingUp() -> WakeFlow {
    var f = answering()
    _ = f.answerDone(at: t(20_000))
    return f
}
/// Sound every second from `from` to `to`, the clock ticking every 100 ms: when the question ended, and how.
private func soundEverySecond(_ f: inout WakeFlow, from: Int, to: Int) -> (at: Int, actions: [WakeAction])? {
    for ms in stride(from: from, through: to, by: 100) {
        if ms % 1_000 == 0 { _ = f.level(0.5, at: t(ms)) }
        let a = f.tick(at: t(ms))
        if !a.isEmpty { return (ms, a) }
    }
    return nil
}

@Test func clearlyOtherVoiceDoesNothing() {
    var f = WakeFlow()
    #expect(VoiceCheck.phraseThreshold > 0)
    do { let a = f.phrase(score: 0.0, at: t(0)); #expect(a == []) }; #expect(!f.inProgress)
    do { let a = f.phrase(score: nil, at: t(0)); #expect(a == []) }; #expect(!f.inProgress)
}
@Test func registeredPhraseWakes() {
    var f = WakeFlow()
    do { let a = f.phrase(score: VoiceCheck.phraseThreshold, at: t(0)); #expect(a == [.wake]) }; #expect(f.inProgress)
}
@Test func phraseWhileInProgressIsIgnored() {
    var f = woken()
    do { let a = f.phrase(score: 1, at: t(10)); #expect(a == []) }
}
@Test func nothingSaidEndsQuietly() {
    var f = woken()
    do { let a = f.tick(at: t(4_999)); #expect(a == []) }
    do { let a = f.tick(at: t(5_000)); #expect(a == [.dropQuietly]) }; #expect(!f.inProgress)
}
@Test func wakeSoundIsNotSpeech() {
    var f = woken()
    _ = f.level(0.9, at: t(100))
    do { let a = f.tick(at: t(5_000)); #expect(a == [.dropQuietly]) }
}
@Test func theSoundGuardCountsFromTheListener() {
    var f = WakeFlow()
    _ = f.phrase(score: VoiceCheck.phraseThreshold, at: t(0))
    _ = f.level(0.9, at: t(600)) // before the Listener hears: nothing counts
    _ = f.listenerOn(at: t(1_000)) // a slow start
    _ = f.level(0.9, at: t(1_399)) // the replayed phrase and the wake sound
    do { let a = f.tick(at: t(5_000)); #expect(a == [.dropQuietly]) }
    var g = WakeFlow()
    _ = g.phrase(score: VoiceCheck.phraseThreshold, at: t(0))
    _ = g.listenerOn(at: t(1_000))
    _ = g.level(0.5, at: t(1_400))
    do { let a = g.tick(at: t(3_399)); #expect(a == []) }
    do { let a = g.tick(at: t(3_400)); #expect(a == [.checkQuestion]) }
}
@Test func wordsDuringTheSoundCount() {
    var f = woken()
    _ = f.wordsChanged("hey vesper what", at: t(100))
    do { let a = f.tick(at: t(2_099)); #expect(a == []) }
    do { let a = f.tick(at: t(2_100)); #expect(a == [.checkQuestion]) }
}
@Test func twoSecondPauseEnds() {
    var f = woken()
    _ = f.level(0.5, at: t(600))
    do { let a = f.tick(at: t(2_599)); #expect(a == []) }
    do { let a = f.tick(at: t(2_600)); #expect(a == [.checkQuestion]) }
}
@Test func pauseOfOnePointFiveDoesNotEnd() {
    var f = woken()
    _ = f.level(0.5, at: t(600)); _ = f.level(0.5, at: t(2_100))
    do { let a = f.tick(at: t(3_600)); #expect(a == []) }
    do { let a = f.tick(at: t(4_100)); #expect(a == [.checkQuestion]) }
}
@Test func speechThatNeverPausesEndsAtTheCap() {
    var f = woken() // a wake question keeps the held key's cap: still listening at 20 s
    let end = soundEverySecond(&f, from: 0, to: 70_000)
    #expect(end?.at == 60_000); #expect(end?.actions == [.checkQuestion])
}
@Test func aFollowUpEndsAtItsShorterCap() {
    #expect(WakeFlow.followUpLimit == .seconds(15))
    var f = followingUp() // from 20 s, a TV on
    let end = soundEverySecond(&f, from: 20_000, to: 40_000)
    #expect(end?.at == 35_000); #expect(end?.actions == [.checkQuestion])
}

// MARK: The rolling owner check (R24, R25)

@Test func anotherVoiceBeforeTheOwnersLapsesAFollowUpOnlyAfterItsWindow() {
    var f = followingUp() // from 20 s
    _ = f.level(0.5, at: t(20_500)) // the TV
    do { let a = f.recentVoice(isOwner: false, at: t(22_000)); #expect(a == []) }; #expect(f.listening)
    do { let a = f.recentVoice(isOwner: false, at: t(26_000)); #expect(a == [.followUpLapsed]) }; #expect(!f.inProgress)
}
@Test func aWakeQuestionWaitsForTheOwnerThroughAPause() {
    // Spec 9 step 4: "Hey Vesper", a pause, then the question, with a TV on.
    var f = woken()
    _ = f.level(0.5, at: t(600)) // the TV
    do { let a = f.recentVoice(isOwner: false, at: t(2_000)); #expect(a == []) }; #expect(f.listening)
    do { let a = f.recentVoice(isOwner: true, at: t(4_000)); #expect(a == []) }
    do { let a = f.recentVoice(isOwner: false, at: t(6_000)); #expect(a == [.checkQuestion]) } // the owner's turn is over
    _ = f.heard(.final("Hey Vesper, what is on today")) // the strict check still decides
    do { let a = f.checked(score: 1); #expect(a == [.send("what is on today")]) }
}
@Test func aWakeQuestionTheOwnerNeverSpeaksInEndsQuietly() {
    var f = woken()
    _ = f.level(0.5, at: t(600)) // the TV
    do { let a = f.recentVoice(isOwner: false, at: t(2_000)); #expect(a == []) }
    do { let a = f.recentVoice(isOwner: false, at: t(6_000)); #expect(a == [.dropQuietly]) }; #expect(!f.inProgress)
}
@Test func theStartWindowEndsAtFiveSeconds() {
    var f = woken()
    _ = f.level(0.5, at: t(600)) // the TV
    do { let a = f.recentVoice(isOwner: false, at: t(4_999)); #expect(a == []) }; #expect(f.listening)
    do { let a = f.recentVoice(isOwner: false, at: t(5_000)); #expect(a == [.dropQuietly]) }; #expect(!f.inProgress)
    var g = followingUp() // from 20 s
    _ = g.level(0.5, at: t(20_500))
    do { let a = g.recentVoice(isOwner: false, at: t(24_999)); #expect(a == []) }; #expect(g.listening)
    do { let a = g.recentVoice(isOwner: false, at: t(25_000)); #expect(a == [.followUpLapsed]) }; #expect(!g.inProgress)
}
@Test func anotherVoiceAfterTheOwnersEndsAFollowUpsTurn() {
    var f = followingUp()
    _ = f.level(0.5, at: t(20_500))
    do { let a = f.recentVoice(isOwner: true, at: t(22_000)); #expect(a == []) }
    do { let a = f.recentVoice(isOwner: false, at: t(24_000)); #expect(a == [.checkQuestion]) } // inside the window too
}
@Test func theOwnersVoiceChangesNothing() {
    var f = woken()
    _ = f.level(0.5, at: t(600))
    do { let a = f.recentVoice(isOwner: true, at: t(2_000)); #expect(a == []) }
    do { let a = f.tick(at: t(2_599)); #expect(a == []) } // still listening, to the same pause
    do { let a = f.tick(at: t(2_600)); #expect(a == [.checkQuestion]) }
}
@Test func aVoiceResultOutsideListeningDoesNothing() {
    var f = checking()
    do { let a = f.recentVoice(isOwner: false, at: t(10_000)); #expect(a == []) }
    _ = f.heard(.final("Hey Vesper, what is on today"))
    do { let a = f.checked(score: 1); #expect(a == [.send("what is on today")]) }
    do { let a = f.recentVoice(isOwner: false, at: t(10_000)); #expect(a == []) }; #expect(f.inProgress) // answering
    var g = WakeFlow()
    do { let a = g.recentVoice(isOwner: false, at: t(10_000)); #expect(a == []) }; #expect(!g.inProgress)
}
@Test func quietLevelsAreNotSpeech() {
    var f = woken()
    _ = f.level(0.29, at: t(600))
    do { let a = f.tick(at: t(5_000)); #expect(a == [.dropQuietly]) }
}
@Test func strictCheckSends() {
    var f = checking()
    do { let a = f.heard(.final("Hey Vesper, what is on today")); #expect(a == []) }
    do { let a = f.checked(score: VoiceCheck.questionThreshold); #expect(a == [.send("what is on today")]) }
}
@Test func checkBeforeWordsStillSends() {
    var f = checking()
    do { let a = f.checked(score: VoiceCheck.questionThreshold); #expect(a == []) }
    do { let a = f.heard(.final("Hey Vesper, what is on today")); #expect(a == [.send("what is on today")]) }
}
@Test func strictCheckRefusesQuietly() {
    var f = checking()
    _ = f.heard(.final("Hey Vesper, what is on today"))
    do { let a = f.checked(score: VoiceCheck.questionThreshold - 0.01); #expect(a == [.dropQuietly]) }; #expect(!f.inProgress)
    var g = checking()
    _ = g.heard(.final("Hey Vesper, what is on today"))
    do { let a = g.checked(score: nil); #expect(a == [.dropQuietly]) }
}
@Test func onlyThePhraseNeverSends() {
    var f = checking()
    _ = f.heard(.final("Hey Vesper"))
    do { let a = f.checked(score: 1); #expect(a == [.dropQuietly]) }
}
@Test func failedListeningEndsQuietly() {
    var f = woken()
    do { let a = f.heard(.failed(VoiceSentence.unavailable)); #expect(a == [.dropQuietly]) }; #expect(!f.inProgress)
}
@Test func failedListeningDropsAtOnceEvenBeforeTheCheck() {
    var f = checking()
    do { let a = f.heard(.failed(VoiceSentence.nothingHeard)); #expect(a == [.dropQuietly]) }; #expect(!f.inProgress)
    do { let a = f.checked(score: 1); #expect(a == []) }
}
@Test func noTimerWhileWaiting() {
    var f = checking()
    do { let a = f.tick(at: t(60_000)); #expect(a == []) }
    _ = f.heard(.final("Hey Vesper, what is on today")); _ = f.checked(score: 1)
    do { let a = f.tick(at: t(120_000)); #expect(a == []) }; #expect(f.inProgress)
}
@Test func followUpOpensAfterTheAnswer() {
    var f = answering()
    do { let a = f.answerDone(at: t(20_000)); #expect(a == [.startFollowUp]) }; #expect(f.inProgress)
    _ = f.level(0.5, at: t(20_050)) // no wake sound here: counts from the first level
    do { let a = f.tick(at: t(22_049)); #expect(a == []) }
    do { let a = f.tick(at: t(22_050)); #expect(a == [.checkQuestion]) }
    _ = f.heard(.final("and tomorrow"))
    do { let a = f.checked(score: 1); #expect(a == [.send("and tomorrow")]) }
}
@Test func followUpLapses() {
    var f = answering()
    _ = f.answerDone(at: t(20_000))
    do { let a = f.tick(at: t(24_999)); #expect(a == []) }
    do { let a = f.tick(at: t(25_000)); #expect(a == [.followUpLapsed]) }; #expect(!f.inProgress)
}
@Test func aLockWhileTheAnswerIsAwaitedKeepsTheQuestion() {
    // Spec 5.8: the checked voice's answer is still spoken on a locked screen; dropping here would refuse it.
    var f = answering()
    do { let a = f.answerStopped(); #expect(a == []) }; #expect(f.inProgress)
    f.answerSounded()
    do { let a = f.answerDone(at: t(20_000)); #expect(a == [.startFollowUp]) }
}
@Test func theOwnerStoppingTheAnswerOpensNoFollowUp() {
    var f = answering()
    f.answerSounded()
    do { let a = f.answerStopped(); #expect(a == [.dropQuietly]) }; #expect(!f.inProgress)
    do { let a = f.answerDone(at: t(20_000)); #expect(a == []) } // the stop's idle, after its hop
    var g = woken() // a question still being asked goes on
    do { let a = g.answerStopped(); #expect(a == []) }; #expect(g.inProgress)
    var h = checking()
    do { let a = h.answerStopped(); #expect(a == []) }; #expect(h.inProgress)
}
@Test func resetDropsAnything() {
    var f = woken()
    do { let a = f.reset(); #expect(a == [.dropQuietly]) }; #expect(!f.inProgress)
    do { let a = f.reset(); #expect(a == []) }
    var g = answering()
    do { let a = g.reset(); #expect(a == [.dropQuietly]) }
}

// MARK: WakePhraseText

@Test func thePhraseIsStrippedFromTheQuestion() {
    let cases = [("Hey Vesper, what is on today", "what is on today"), ("hey vesper what's on", "what's on"),
                 ("Hey Vesper what's on", "what's on"), ("Vesper, why?", "why?"),
                 ("Hey Vesper.", ""), ("Hey, Vesper!", ""), ("Hey Vesp", "")]
    for (text, question) in cases { #expect(WakePhraseText.question(from: text) == question, "\(text)") }
}
@Test func everythingUpToTheNameIsDropped() {
    // Words before the phrase were never judged by the strict check, and a misheard name is still the name.
    let cases = [("okay hey vesper what's on", "what's on"),
                 ("Delete that. Hey Vesper, what's on today", "what's on today"),
                 ("hey vespa what's on", "what's on"), ("Hey Vesta.", ""), ("hey vest", ""),
                 ("hey vesper west coast weather", "west coast weather"), // the first name, not the last
                 ("hey vesper tell the vesper team hello", "tell the vesper team hello"),
                 ("hey vesper's calendar", "calendar"), // the whole word goes, no stray "s"
                 ("so hey-vesper what's on", "what's on"), ("hey-vesper-what's on", "what's on")] // hyphens split words too
    for (text, question) in cases { #expect(WakePhraseText.question(from: text) == question, "\(text)") }
}
@Test func aWakeQuestionWithoutTheNameInItsFirstSixWordsHasNoQuestion() {
    // R19: the replay always holds the phrase, so words without the name cannot be trusted to be the owner's question.
    for text in ["okay hey Bester what's on", "hey Jesper what's on", "Esther, what's on", "what is on today",
                 "Vesperal tides", "one two three four five-six vesper what's on", "hey", "hey ves", ""] {
        #expect(WakePhraseText.question(from: text) == nil, "\(text)")
    }
}
@Test func aWakeQuestionWithoutTheNameIsDroppedWithItsReason() {
    var f = checking()
    _ = f.heard(.final("okay hey Bester what's on"))
    do { let a = f.checked(score: 1); #expect(a == [.nameNotFound, .dropQuietly]) }; #expect(!f.inProgress)
    var g = checking() // the voice refused first: that refusal is the reason
    _ = g.heard(.final("okay hey Bester what's on"))
    do { let a = g.checked(score: 0); #expect(a == [.dropQuietly]) }
}
@Test func aHyphenatedNameStillSends() {
    for (text, question) in [("so hey-vesper what's on", "what's on"), ("Hey Vesper what's on", "what's on")] {
        var f = checking()
        _ = f.heard(.final(text))
        do { let a = f.checked(score: 1); #expect(a == [.send(question)], "\(text)") }
    }
}
@Test func wordsBeforeTheNameAreNotSpeech() {
    var f = woken()
    _ = f.wordsChanged("okay hey Bester what's on", at: t(500))
    do { let a = f.tick(at: t(5_000)); #expect(a == [.dropQuietly]) }
}
@Test func onlyTheWordsPastTheNameAreShown() {
    let f = woken()
    for (words, shown) in [("okay", ""), ("okay hey Bester what's", ""), ("okay hey vesper what's", "what's")] {
        #expect(f.shown(words) == shown, "\(words)")
    }
    var g = answering()
    _ = g.answerDone(at: t(20_000))
    #expect(g.shown("Vesper, why") == "why")
    #expect(g.shown("what about the west") == "what about the west")
}
@Test func aShortFollowUpIsKept() {
    var f = answering()
    _ = f.answerDone(at: t(20_000))
    _ = f.wordsChanged("Why?", at: t(20_300))
    do { let a = f.tick(at: t(22_300)); #expect(a == [.checkQuestion]) }
    _ = f.heard(.final("Why?"))
    do { let a = f.checked(score: 1); #expect(a == [.send("Why?")]) }
}
@Test func aFollowUpStripsOnlyALeadingVesper() {
    // No phrase is replayed in front of a follow-up, so words like "west" are the owner's.
    let cases = [("what about the west?", "what about the west?"), ("vest sizes please", "vest sizes please"),
                 ("Vesper, and tomorrow?", "and tomorrow?"), ("hey vesper's calendar", "calendar"),
                 ("Vesperal tides", "Vesperal tides"), ("hey", "")]
    for (text, question) in cases { #expect(WakePhraseText.question(from: text, followUp: true) == question, "\(text)") }
    #expect(WakePhraseText.question(from: "hey vespa what's on", followUp: false) == "what's on")
}
@Test func aFollowUpKeepsWordsLikeWestAsSpeechAndAsTheQuestion() {
    var f = answering()
    _ = f.answerDone(at: t(20_000))
    _ = f.wordsChanged("what about the west", at: t(20_500))
    do { let a = f.tick(at: t(22_500)); #expect(a == [.checkQuestion]) }
    _ = f.heard(.final("What about the west?"))
    do { let a = f.checked(score: 1); #expect(a == [.send("What about the west?")]) }
}
@Test func aWakeQuestionDropsUpToANearNameAsSpeechAndAsTheQuestion() {
    var f = woken()
    _ = f.wordsChanged("hey vespa", at: t(500)) // only the name: not speech
    do { let a = f.tick(at: t(5_000)); #expect(a == [.dropQuietly]) }
    var g = woken()
    _ = g.wordsChanged("hey vespa what's", at: t(500))
    do { let a = g.tick(at: t(2_500)); #expect(a == [.checkQuestion]) }
    _ = g.heard(.final("hey vespa what's on"))
    do { let a = g.checked(score: 1); #expect(a == [.send("what's on")]) }
}
@Test func thePhraseHalfHeardIsNoQuestion() {
    // The words before "vesper" arrives: a partial of the replayed phrase is not speech (R11).
    for text in ["hey", "Hey,", "hey ves", "Hey Vesp", "ves", ""] { #expect(WakePhraseText.question(from: text)?.isEmpty != false, "\(text)") }
    let kept = [("hey what's on", "hey what's on"), ("he said yes", "he said yes")] // a follow-up's own words
    for (text, question) in kept { #expect(WakePhraseText.question(from: text, followUp: true) == question) }
}
