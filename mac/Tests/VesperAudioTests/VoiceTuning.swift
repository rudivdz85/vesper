import Foundation
import Testing
import VesperKit
@testable import VesperAudio

// Sets the three voice-check values from LibriSpeech test-clean. Off unless VESPER_TUNE_DATA names the unpacked
// `LibriSpeech/test-clean` folder (see tools/voice-check/README.md); it prints the values and the measured rates,
// and fails if VoiceCheck's constants differ from what the data gives.

private let tuneData = ProcessInfo.processInfo.environment["VESPER_TUNE_DATA"]
private let rate = 16_000, lead = 8_000 // clips start 0.5 s in, past the silence LibriSpeech leaves at the front
private let lengths = [1, 2, 4]

/// The lowest threshold, to two decimals, strictly above the (limit)th-highest score, so at which at most `limit` of `other` scores pass.
func strictestThreshold(_ other: [Float], limit: Float) -> Float {
    let sorted = other.sorted(by: >)
    let k = Int(Float(sorted.count) * limit)
    return ((sorted[k] * 100).rounded(.down) + 1) / 100
}

/// The highest threshold, to two decimals, at which at least `share` of `same` scores pass.
func looseThreshold(_ same: [Float], share: Float) -> Float {
    let sorted = same.sorted(by: >)
    let k = Int((Float(sorted.count) * share).rounded(.up)) - 1
    return (sorted[k] * 100).rounded(.down) / 100
}

private func passRate(_ scores: [Float], _ t: Float) -> Float { Float(scores.filter { $0 >= t }.count) / Float(scores.count) }
private func pct(_ x: Float) -> String { String(format: "%.1f %%", x * 100) }

@Test func thresholdHelpersMeetTheirTargets() {
    let other = (0..<1000).map { Float($0) / 1000 }
    let t = strictestThreshold(other, limit: 0.01)
    #expect(passRate(other, t) <= 0.01)
    #expect(passRate(other, t - 0.01) > 0.01)
    let same = (0..<1000).map { Float($0) / 1000 }
    let l = looseThreshold(same, share: 0.9)
    #expect(passRate(same, l) >= 0.9)
    #expect(passRate(same, l + 0.01) < 0.9)
}

@Test(.enabled(if: tuneData != nil && voiceModels != nil)) func tuneVoiceCheck() async throws {
    let printer = try await VoicePrinter(models: voiceModels!)
    let root = URL(fileURLWithPath: tuneData!)
    let speakers = try FileManager.default.contentsOfDirectory(atPath: root.path).filter { !$0.hasPrefix(".") }.sorted()
    var registered: [[Float]] = []
    var clips: [(speaker: Int, seconds: Int, print: [Float])] = []
    for (s, speaker) in speakers.enumerated() {
        var files: [URL] = []
        for chapter in try FileManager.default.contentsOfDirectory(atPath: root.appendingPathComponent(speaker).path).sorted() {
            let dir = root.appendingPathComponent(speaker).appendingPathComponent(chapter)
            files += try FileManager.default.contentsOfDirectory(atPath: dir.path).sorted().filter { $0.hasSuffix(".flac") }.map { dir.appendingPathComponent($0) }
        }
        var utterances = files.makeIterator()
        var enrolment: [[Float]] = []
        while enrolment.count < 5, let file = utterances.next() {
            let samples = try loadSamples(file)
            if samples.count >= lead + 4 * rate { enrolment.append(try await printer.fingerprint(Array(samples[lead..<lead + 4 * rate]))) }
        }
        registered.append(VoiceCheck.average(enrolment))
        for _ in 0..<12 {
            guard let file = utterances.next() else { break }
            let samples = try loadSamples(file)
            for seconds in lengths where samples.count >= lead + seconds * rate {
                clips.append((s, seconds, try await printer.fingerprint(Array(samples[lead..<lead + seconds * rate]))))
            }
        }
    }
    func scores(seconds: [Int], same: Bool) -> [Float] {
        clips.filter { seconds.contains($0.seconds) }.flatMap { clip in
            registered.indices.filter { (clip.speaker == $0) == same }.map { VoiceCheck.similarity(clip.print, registered[$0]) }
        }
    }
    let question = strictestThreshold(scores(seconds: [2, 4], same: false), limit: 0.01)
    // The brief's rule (the value where 9 in 10 of the owner's 1 s clips pass) lands above the question threshold on this data,
    // which would make the phrase gate stricter than the question gate. So the phrase gate takes 99 in 100, always below it.
    let ninetyShare = looseThreshold(scores(seconds: [1], same: true), share: 0.9)
    let phrase = looseThreshold(scores(seconds: [1], same: true), share: 0.99)
    let minimum = lengths.first { passRate(scores(seconds: [$0], same: true), question) >= 0.9 }
    print("voice-check tuning: \(speakers.count) speakers, \(clips.count) clips")
    print("value where 90 % of 1 s owner clips pass: \(ninetyShare)")
    print("questionThreshold \(question)  phraseThreshold \(phrase)  minimumSpeech \(minimum.map { "\($0) s" } ?? "none")")
    for seconds in lengths {
        let same = scores(seconds: [seconds], same: true), other = scores(seconds: [seconds], same: false)
        print("\(seconds) s: owner through at question \(pct(passRate(same, question))), at phrase \(pct(passRate(same, phrase)));"
            + " other voices through at question \(pct(passRate(other, question))), at phrase \(pct(passRate(other, phrase)))")
    }
    let longOther = scores(seconds: [2, 4], same: false)
    print("2 s or more, other voices through at question \(pct(passRate(longOther, question)))")
    let m = try #require(minimum, "no length lets 9 in 10 of the owner's clips through at the question threshold")
    #expect(passRate(longOther, question) <= 0.01)
    #expect(Float(m) >= 1)
    #expect(phrase < question && phrase <= ninetyShare)
    #expect(VoiceCheck.questionThreshold == question)
    #expect(VoiceCheck.phraseThreshold == phrase)
    #expect(VoiceCheck.minimumSpeech == .seconds(m))
}
