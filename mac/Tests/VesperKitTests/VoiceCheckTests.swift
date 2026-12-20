import Foundation
import Testing
@testable import VesperKit

@Test func similarityOfSameVectorIsOne() {
    #expect(abs(VoiceCheck.similarity([1, 2, 3], [1, 2, 3]) - 1) < 1e-5)
}

@Test func similarityOfOppositeIsMinusOne() {
    #expect(abs(VoiceCheck.similarity([1, 2, 3], [-1, -2, -3]) + 1) < 1e-5)
}

@Test func similarityOfEmptyOrMismatchedIsZero() {
    #expect(VoiceCheck.similarity([], []) == 0)
    #expect(VoiceCheck.similarity([1, 2], [1, 2, 3]) == 0)
    #expect(VoiceCheck.similarity([0, 0], [1, 2]) == 0)
}

@Test func bestPicksTheClosestVoice() {
    let near = RegisteredVoice(name: "near", fingerprint: [1, 0.1])
    let far = RegisteredVoice(name: "far", fingerprint: [0, 1])
    let score = VoiceCheck.best([1, 0], among: [far, near])
    #expect(score == VoiceCheck.similarity([1, 0], [1, 0.1]))
    #expect(score > VoiceCheck.similarity([1, 0], [0, 1]))
    #expect(VoiceCheck.best([1, 0], among: []) == 0)
}

@Test func aClipUnderTheMinimumIsTooShortToJudge() {
    #expect(VoiceCheck.minimumSpeech == .seconds(1))
    #expect(!VoiceCheck.longEnough(samples: 15_999)) // 16 kHz
    #expect(VoiceCheck.longEnough(samples: 16_000))
}

@Test func tooShortNeverPasses() {
    #expect(VoiceCheck.passes(score: nil, threshold: 0) == false)
}

@Test func passesAtOrAboveThreshold() {
    #expect(VoiceCheck.passes(score: 0.7, threshold: 0.7))
    #expect(!VoiceCheck.passes(score: 0.69, threshold: 0.7))
}

@Test func averageIsElementWise() {
    #expect(VoiceCheck.average([[1, 3], [3, 5]]) == [2, 4])
    #expect(VoiceCheck.average([]) == [])
}

@Test func encodeDecodeRoundTrip() throws {
    let voices = [RegisteredVoice(name: "one", fingerprint: [0.5, -1, 2]), RegisteredVoice(name: "two", fingerprint: [1, 2, 3])]
    let encoded = try #require(VoiceCheck.encode(voices))
    #expect(VoiceCheck.decode(encoded) == voices)
    #expect(VoiceCheck.encode([]) == "[]")
}

@Test func encodeRefusesNonFinitePrint() {
    let fine = RegisteredVoice(name: "fine", fingerprint: [1, 2])
    #expect(VoiceCheck.encode([RegisteredVoice(name: "nan", fingerprint: [1, .nan])]) == nil)
    #expect(VoiceCheck.encode([RegisteredVoice(name: "inf", fingerprint: [.infinity, 1])]) == nil)
    #expect(VoiceCheck.encode([fine, RegisteredVoice(name: "nan", fingerprint: [.nan])]) == nil)
}

@Test func decodeGarbageIsEmpty() {
    #expect(VoiceCheck.decode("x") == [])
}

@Test func servicesAreSeparate() {
    #expect(VoiceCheck.service != "app.vesper.secrets")
}

@Test func phraseThresholdIsLooser() {
    #expect(VoiceCheck.phraseThreshold < VoiceCheck.questionThreshold)
}
