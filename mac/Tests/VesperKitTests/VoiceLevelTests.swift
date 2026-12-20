import Foundation
import Testing
@testable import VesperKit

@Test func rmsOfNothingIsZero() {
    #expect(VoiceLevel.rms([Float]()) == 0)
}

@Test func rmsOfASquareWaveIsItsAmplitude() {
    #expect(VoiceLevel.rms([0.5, -0.5]) == 0.5)
}

@Test func rmsWorksOnABufferPointer() {
    let a: [Float] = [0.5, -0.5]
    a.withUnsafeBufferPointer { #expect(VoiceLevel.rms($0) == 0.5) }
}

@Test func silenceAndBadInputGiveZero() {
    #expect(VoiceLevel.level(rms: 0) == 0)
    #expect(VoiceLevel.level(rms: .nan) == 0)
    #expect(VoiceLevel.level(rms: -1) == 0)
}

@Test func fullScaleIsOne() {
    #expect(VoiceLevel.level(rms: 1) == 1)
}

@Test func normalSpeechLandsNearHalf() {
    let l = VoiceLevel.level(rms: Float(pow(10.0, -30.0 / 20.0)))
    #expect(abs(l - 0.5) < 0.01)
}

@Test func belowTheFloorIsZero() {
    #expect(VoiceLevel.level(rms: Float(pow(10.0, -60.0 / 20.0))) == 0)
}

@Test func throttleAllowsAtMostThirtyASecond() {
    var t = LevelThrottle()
    let start = ContinuousClock.now
    let first = t.allow(at: start)
    let early = t.allow(at: start + .milliseconds(20))
    let due = t.allow(at: start + .milliseconds(33))
    #expect(first)
    #expect(!early)
    #expect(due)
}
