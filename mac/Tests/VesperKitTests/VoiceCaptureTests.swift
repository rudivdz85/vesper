import Testing
@testable import VesperKit

private let loud = [Float](repeating: 0.1, count: 1600)   // 0.1 s, about -20 dBFS
private let quiet = [Float](repeating: 0, count: 1600)

private func feed(_ capture: inout VoiceCapture, _ chunk: [Float], seconds: Double) {
    for _ in 0..<Int(seconds * 10) { capture.add(chunk) }
}

@Test func silenceAloneNeverEndsEarlyAndStopsAtEightSeconds() {
    var c = VoiceCapture()
    feed(&c, quiet, seconds: 7.9)
    #expect(!c.isDone)
    feed(&c, quiet, seconds: 0.1)
    #expect(c.isDone)
    #expect(!c.heardEnough)
}

@Test func twoSecondsOfSilenceAfterSpeechEndsIt() {
    var c = VoiceCapture()
    feed(&c, quiet, seconds: 1)
    feed(&c, loud, seconds: 2)
    feed(&c, quiet, seconds: 1.9)
    #expect(!c.isDone)
    feed(&c, quiet, seconds: 0.1)
    #expect(c.isDone)
    #expect(c.heardEnough)
}

@Test func lessThanASecondOfSpeechIsNotEnough() {
    var c = VoiceCapture()
    feed(&c, loud, seconds: 0.8)
    feed(&c, quiet, seconds: 2)
    #expect(c.isDone)
    #expect(!c.heardEnough)
}

@Test func theClipDropsTheSilenceAroundTheSpeech() {
    var c = VoiceCapture()
    feed(&c, quiet, seconds: 1)
    feed(&c, loud, seconds: 2)
    feed(&c, quiet, seconds: 2)
    // 2 s of speech plus 0.3 s of margin on each side.
    #expect(c.clip.count == 16_000 * 2 + 2 * 4_800)
}

// MARK: A question's audio, cut to its speech for the strict check

private func audio(_ chunk: [Float], seconds: Double) -> [Float] { (0..<Int(seconds * 10)).flatMap { _ in chunk } }

@Test func aQuestionIsCutToItsSpeechLikeARegistrationSentence() {
    // From the detection mark: silence before the owner speaks, the question, the 2 s pause that ended it.
    let question = audio(quiet, seconds: 1) + audio(loud, seconds: 2) + audio(quiet, seconds: 2)
    #expect(VoiceCapture.speech(in: question)?.count == 16_000 * 2 + 2 * 4_800)
}

@Test func aQuestionUnderTheMinimumSpeechIsNotJudged() {
    #expect(VoiceCapture.speech(in: audio(quiet, seconds: 0.5) + audio(loud, seconds: 0.9) + audio(quiet, seconds: 2)) == nil)
    #expect(VoiceCapture.speech(in: audio(quiet, seconds: 5)) == nil)
    #expect(VoiceCapture.speech(in: []) == nil)
}

@Test func aPauseInsideAQuestionIsKept() {
    // Neither the 2 s silence that ends a registration sentence nor its 8 s cap applies to a question.
    let question = audio(loud, seconds: 0.5) + audio(quiet, seconds: 2.5) + audio(loud, seconds: 1) + audio(quiet, seconds: 2)
    #expect(VoiceCapture.speech(in: question)?.count == 16_000 * 4 + 4_800) // no room for a margin before the first word
}

@Test func aLongQuestionIsCutAtThePrintsTenSeconds() {
    #expect(VoiceCapture.speech(in: audio(loud, seconds: 15))?.count == 16_000 * 10)
}

@Test func aCaptureThatIsDoneTakesNothingMore() {
    var c = VoiceCapture()
    feed(&c, loud, seconds: 1)
    feed(&c, quiet, seconds: 2)
    let before = c.clip.count
    feed(&c, loud, seconds: 1)
    #expect(c.clip.count == before)
}
