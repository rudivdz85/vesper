import Foundation
import Testing
@testable import VesperAudio

/// mac/Models/hey_vesper.onnx, found from this file's place in the package.
private let phraseModel = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
    .appendingPathComponent("Models/hey_vesper.onnx")

private func clip(_ name: String) throws -> [Int16] {
    try fixture(name).map { Int16(clamping: Int(($0 * 32768).rounded())) }
}

@Test func phraseClipsScoreAboveThreshold() throws {
    let detector = try PhraseDetector(model: phraseModel)
    for n in 1...3 {
        detector.reset()
        #expect(try detector.score(try clip("phrase-\(n)")) >= PhraseDetector.threshold, "phrase-\(n)")
    }
}

@Test func nearMissesStayBelow() throws {
    let detector = try PhraseDetector(model: phraseModel)
    for n in 1...3 {
        detector.reset()
        #expect(try detector.score(try clip("near-\(n)")) < PhraseDetector.threshold, "near-\(n)")
    }
}

@Test func resetForgetsState() throws {
    let detector = try PhraseDetector(model: phraseModel)
    _ = try detector.score(try clip("phrase-1"))
    detector.reset()
    #expect(try detector.score([Int16](repeating: 0, count: 16_000)) < PhraseDetector.threshold)
}
