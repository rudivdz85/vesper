import Foundation
import Testing
@testable import VesperKit

@Test func eventsEncodeToTheirFixedShapes() {
    #expect(VoiceEvent.listening.json == ["type": "listening"])
    #expect(VoiceEvent.heard("did we").json == ["type": "heard", "text": "did we"])
    #expect(VoiceEvent.final("did we pay").json == ["type": "final", "text": "did we pay"])
    #expect(VoiceEvent.failed("nope").json == ["type": "failed", "sentence": "nope"])
    #expect(VoiceEvent.cancelled.json == ["type": "cancelled"])
}

@Test func volatileTextIsReplacedFinalTextIsKept() {
    var t = Transcript()
    t.apply("did", isFinal: false)
    t.apply("did we pay", isFinal: false)
    #expect(t.text == "did we pay")
    t.apply("Did we pay", isFinal: true)
    t.apply("the", isFinal: false)
    #expect(t.text == "Did we pay the")
    t.apply("the venue?", isFinal: true)
    #expect(t.text == "Did we pay the venue?")
    #expect(t.ending == .final("Did we pay the venue?"))
}

@Test func whitespaceRunsCollapse() {
    var t = Transcript()
    t.apply(" a \t b\n", isFinal: true)
    t.apply("  c", isFinal: false)
    #expect(t.text == "a b c")
}

@Test func nothingHeardEndsAsFailure() {
    #expect(Transcript().ending == .failed("I did not hear anything."))
    var t = Transcript()
    t.apply("   ", isFinal: true)
    #expect(t.ending == .failed("I did not hear anything."))
}

@Test func sentencesAreExact() {
    #expect(VoiceSentence.nothingHeard == "I did not hear anything.")
    #expect(VoiceSentence.noMicrophone == "I cannot use the microphone. Allow Vesper in System Settings, under Privacy & Security, Microphone.")
    #expect(VoiceSentence.gettingReady == "Getting speech recognition ready. Try again in a minute.")
    #expect(VoiceSentence.allowMicrophone == "Allow the microphone when macOS asks, then hold the keys again.")
    #expect(VoiceSentence.unavailable == "I cannot turn speech into text on this Mac right now.")
}

@Test func localesAreSouthAfricanBritishAmerican() {
    #expect(speechLocales.map(\.identifier) == ["en-ZA", "en-GB", "en-US"])
}
