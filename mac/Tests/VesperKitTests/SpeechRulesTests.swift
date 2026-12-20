import Foundation
import Testing
@testable import VesperKit

private func note(_ t: String) -> SpeechItem { SpeechItem(text: t, kind: .notification) }
private func answer(_ t: String) -> SpeechItem { SpeechItem(text: t, kind: .answer) }
private func ack(_ t: String) -> SpeechItem { SpeechItem(text: t, kind: .acknowledgement) }

@Test func notificationWaits() {
    var q = SpeechQueue()
    let first = q.add(note("one")), second = q.add(note("two"))
    #expect(first)
    #expect(!second)
    #expect(q.current == note("one"))
    let next = q.finished()
    #expect(next == note("two"))
    #expect(q.current == note("two"))
    let last = q.finished()
    #expect(last == nil)
    #expect(q.current == nil)
}

@Test func answerReplacesEverything() {
    var q = SpeechQueue()
    _ = q.add(note("one")); _ = q.add(note("two"))
    let replaced = q.add(answer("reply"))
    #expect(replaced)
    #expect(q.current == answer("reply"))
    let next = q.finished()
    #expect(next == nil)
}

@Test func aNotificationWaitsBehindAnAnswer() {
    var q = SpeechQueue()
    _ = q.add(answer("reply"))
    let interrupts = q.add(note("one"))
    #expect(!interrupts)
    #expect(q.current == answer("reply"))
    let next = q.finished()
    #expect(next == note("one"))
}

@Test func clearEmpties() {
    var q = SpeechQueue()
    _ = q.add(note("one")); _ = q.add(note("two"))
    q.clear()
    #expect(q.current == nil)
    let next = q.finished()
    #expect(next == nil)
}

@Test func speechTextIsNeverDescribed() {
    let item = answer("Example Venue wants the load-in time")
    var dumped = ""; dump(item, to: &dumped)
    for text in [String(describing: item), String(reflecting: item), "\(item)", dumped] { #expect(!text.contains("Venue")) }
}

private let on = VoiceSettings(voice: "sabine", speakAnswers: true, speakNotifications: true, listenForWakePhrase: false)
private func clear(settings: VoiceSettings? = on, locked: Bool? = false, mic: Bool? = false, busy: Bool? = false, listening: Bool = false, checked: Bool = false) -> SpeechConditions {
    SpeechConditions(settings: settings, screenLocked: locked, microphoneInUse: mic, calendarBusy: busy, listening: listening, checkedVoice: checked)
}

@Test func bothKindsSpeakWhenEverythingIsClear() {
    #expect(SpeechGate.allows(.answer, clear()))
    #expect(SpeechGate.allows(.notification, clear()))
}

@Test func eachSwitchSilencesItsOwnKind() {
    let answersOff = VoiceSettings(voice: "sabine", speakAnswers: false, speakNotifications: true, listenForWakePhrase: false)
    let notificationsOff = VoiceSettings(voice: "sabine", speakAnswers: true, speakNotifications: false, listenForWakePhrase: false)
    #expect(!SpeechGate.allows(.answer, clear(settings: answersOff)))
    #expect(SpeechGate.allows(.notification, clear(settings: answersOff)))
    #expect(SpeechGate.allows(.answer, clear(settings: notificationsOff)))
    #expect(!SpeechGate.allows(.notification, clear(settings: notificationsOff)))
}

@Test func lockMicrophoneAndListeningSilenceBothKinds() {
    for c in [clear(locked: true), clear(mic: true), clear(listening: true)] {
        #expect(!SpeechGate.allows(.answer, c))
        #expect(!SpeechGate.allows(.notification, c))
        #expect(!SpeechGate.allows(.acknowledgement, c))
    }
}

@Test func unknownMeansSilent() {
    for c in [clear(settings: nil), clear(locked: nil), clear(mic: nil)] {
        #expect(!SpeechGate.allows(.answer, c))
        #expect(!SpeechGate.allows(.notification, c))
    }
    #expect(SpeechGate.allows(.answer, clear(busy: nil)))
    #expect(!SpeechGate.allows(.notification, clear(busy: nil)))
}

@Test func calendarDoesNotSilenceAnAnswer() {
    #expect(SpeechGate.allows(.answer, clear(busy: true)))
    #expect(!SpeechGate.allows(.notification, clear(busy: true)))
}

@Test func decodesTheFourKeys() {
    let body = #"{"morningBrief":"07:00","voice":"sabine","speakAnswers":true,"speakNotifications":false,"listenForWakePhrase":true,"areas":[]}"#
    #expect(VoiceSettings.decode(Data(body.utf8)) == VoiceSettings(voice: "sabine", speakAnswers: true, speakNotifications: false, listenForWakePhrase: true))
}

@Test func aMissingOrWrongKeyDecodesToNil() {
    let bad = [
        "", "[]", #"{"morningBrief":"07:00"}"#,
        #"{"speakAnswers":true,"speakNotifications":true,"listenForWakePhrase":false}"#,
        #"{"voice":"sabine","speakNotifications":true,"listenForWakePhrase":false}"#,
        #"{"voice":"sabine","speakAnswers":true,"listenForWakePhrase":false}"#,
        #"{"voice":"sabine","speakAnswers":true,"speakNotifications":true}"#,
        #"{"voice":"sabine","speakAnswers":"yes","speakNotifications":true,"listenForWakePhrase":false}"#,
        #"{"voice":"sabine","speakAnswers":true,"speakNotifications":true,"listenForWakePhrase":"yes"}"#,
    ]
    for s in bad { #expect(VoiceSettings.decode(Data(s.utf8)) == nil) }
}

@Test func eachConditionHasItsOwnRefusal() {
    let off = VoiceSettings(voice: "sabine", speakAnswers: false, speakNotifications: false, listenForWakePhrase: false)
    #expect(SpeechGate.refusal(.answer, clear(settings: nil)) == .settingsUnreadable)
    #expect(SpeechGate.refusal(.answer, clear(settings: off)) == .switchOff)
    #expect(SpeechGate.refusal(.notification, clear(settings: off)) == .switchOff)
    for locked in [true, nil] as [Bool?] { #expect(SpeechGate.refusal(.answer, clear(locked: locked)) == .screenLocked) }
    for mic in [true, nil] as [Bool?] { #expect(SpeechGate.refusal(.answer, clear(mic: mic)) == .microphoneInUse) }
    for busy in [true, nil] as [Bool?] { #expect(SpeechGate.refusal(.notification, clear(busy: busy)) == .calendarBusy) }
    #expect(SpeechGate.refusal(.answer, clear(busy: true)) == nil)
    #expect(SpeechGate.refusal(.answer, clear(listening: true)) == .listening)
}

@Test func theRefusalNamesTheFirstConditionThatRefused() {
    let off = VoiceSettings(voice: "sabine", speakAnswers: true, speakNotifications: false, listenForWakePhrase: false)
    #expect(SpeechGate.refusal(.notification, clear(settings: nil, locked: true)) == .settingsUnreadable)
    #expect(SpeechGate.refusal(.notification, clear(settings: off, locked: true, busy: true, listening: true)) == .switchOff)
    #expect(SpeechGate.refusal(.notification, clear(locked: true, mic: true, busy: true, listening: true)) == .screenLocked)
    #expect(SpeechGate.refusal(.notification, clear(mic: true, busy: true, listening: true)) == .microphoneInUse)
    #expect(SpeechGate.refusal(.notification, clear(busy: true, listening: true)) == .calendarBusy)
}

@Test func allowsIsTrueExactlyWhenThereIsNoRefusal() {
    let settings: [VoiceSettings?] = [nil, on, VoiceSettings(voice: "", speakAnswers: false, speakNotifications: false, listenForWakePhrase: false)]
    let flags: [Bool?] = [true, false, nil]
    for kind in [SpeechKind.answer, .notification] {
        for s in settings { for l in flags { for m in flags { for b in flags { for listening in [true, false] {
            let c = clear(settings: s, locked: l, mic: m, busy: b, listening: listening)
            #expect(SpeechGate.allows(kind, c) == (SpeechGate.refusal(kind, c) == nil))
        } } } } }
    }
}

// As in the tests above: a mutating call's result is stored first, never called inside #expect.
@Test func anAnswerWaitsForAPlayingAcknowledgement() {
    var q = SpeechQueue()
    let started = q.add(ack("On it.")), interrupts = q.add(answer("reply"))
    #expect(started)
    #expect(!interrupts)
    #expect(q.current == ack("On it."))
    let next = q.finished(), after = q.finished()
    #expect(next == answer("reply"))
    #expect(after == nil)
}

@Test func anAnswerDuringAnAcknowledgementStillDropsWaitingNotifications() {
    var q = SpeechQueue()
    _ = q.add(ack("On it.")); _ = q.add(note("one"))
    let interrupts = q.add(answer("reply"))
    #expect(!interrupts)
    let next = q.finished(), after = q.finished()
    #expect(next == answer("reply"))
    #expect(after == nil)
}

@Test func anAcknowledgementNeverWaitsOrInterrupts() {
    var q = SpeechQueue()
    _ = q.add(note("one"))
    let started = q.add(ack("On it."))
    #expect(!started)
    #expect(q.current == note("one"))
    let next = q.finished()
    #expect(next == nil)
}

@Test func anAcknowledgementFollowsTheAnswersSwitchOnly() {
    let on = VoiceSettings(voice: "v", speakAnswers: true, speakNotifications: false, listenForWakePhrase: false)
    let off = VoiceSettings(voice: "v", speakAnswers: false, speakNotifications: true, listenForWakePhrase: false)
    let clear = { (s: VoiceSettings) in SpeechConditions(settings: s, screenLocked: false, microphoneInUse: false, calendarBusy: true, listening: false) }
    #expect(SpeechGate.refusal(.acknowledgement, clear(on)) == nil) // a calendar event does not silence it
    #expect(SpeechGate.refusal(.acknowledgement, clear(off)) == .switchOff)
}

@Test func checkedAnswerSpeaksWhileLocked() {
    for kind in [SpeechKind.answer, .acknowledgement] { #expect(SpeechGate.refusal(kind, clear(locked: true, checked: true)) == nil) }
}
@Test func notificationStaysSilentWhileLockedEvenChecked() {
    #expect(SpeechGate.refusal(.notification, clear(locked: true, checked: true)) == .screenLocked)
}
@Test func uncheckedAnswerStaysSilentWhileLocked() {
    #expect(SpeechGate.refusal(.answer, clear(locked: true)) == .screenLocked)
}
@Test func unknownLockStaysSilentEvenChecked() {
    #expect(SpeechGate.refusal(.answer, clear(locked: nil, checked: true)) == .screenLocked)
}
