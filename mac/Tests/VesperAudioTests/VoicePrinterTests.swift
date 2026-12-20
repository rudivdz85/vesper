import Foundation
import Testing
import VesperKit
@testable import VesperAudio

private let skip = Comment("mac/Models/voice is missing: run mac/scripts/fetch-models.sh")

@Test(.enabled(if: voiceModels != nil, skip)) func sameSpeakerScoresHigher() async throws {
    let printer = try await VoicePrinter(models: voiceModels!)
    let enrolled = [RegisteredVoice(name: "a", fingerprint: try await printer.fingerprint(try fixture("speaker-a-1")))]
    let same = VoiceCheck.best(try await printer.fingerprint(try fixture("speaker-a-2")), among: enrolled)
    let other = VoiceCheck.best(try await printer.fingerprint(try fixture("speaker-b-1")), among: enrolled)
    #expect(same > other)
}

@Test(.enabled(if: voiceModels != nil, skip)) func printIsDeterministic() async throws {
    let printer = try await VoicePrinter(models: voiceModels!)
    let samples = try fixture("speaker-a-1")
    let first = try await printer.fingerprint(samples), second = try await printer.fingerprint(samples)
    #expect(first.count == 256)
    #expect(VoiceCheck.similarity(first, second) > 0.999)
}
