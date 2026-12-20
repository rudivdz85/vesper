import Foundation

public enum WakeAction: Equatable, Sendable {
    case wake            // play the sound, show the bubble, start the Listener on the phrase feed
    case checkQuestion   // stop the Listener; run the strict check on the question's audio
    case send(String)    // the voice passed: send .final(text) to the page
    case dropQuietly     // nothing is sent; .cancelled to the page; bubble .quietEnd
    case nameNotFound    // log only, just before .dropQuietly: a wake question's words had no name, so none was trusted (R19)
    case startFollowUp   // start the Listener again without the phrase; bubble .followUp
    case followUpLapsed  // stop the Listener; .cancelled to the page; bubble .followUpLapsed
}

/// The steps of one "Hey Vesper" question. Pure: the app feeds it events and carries out the actions.
/// There is no timer while it waits for the voice check or for the answer; `reset()` is the way out of a stuck wait.
public struct WakeFlow: Sendable {
    public static let pause: Duration = .seconds(2), nothingSaid: Duration = .seconds(5), followUpWindow: Duration = .seconds(5)
    public static let speechLevel: Double = 0.3        // VoiceLevel at or above counts as speech
    /// Loudness in the first 400 ms the Listener hears is the replayed phrase and the wake sound, not speech.
    public static let soundGuard: Duration = .milliseconds(400)
    /// A follow-up question is short: it ends here however long the sound goes on (R24).
    public static let followUpLimit: Duration = .seconds(15)

    private struct Listening: Sendable {
        let since: ContinuousClock.Instant
        var lastSpeech: ContinuousClock.Instant?
        /// When the Listener started hearing (its `.listening`); `soundGuard` counts from here.
        var heardFrom: ContinuousClock.Instant?
        /// A rolling voice check found the owner's voice in this listening step (`recentVoice`).
        var ownerHeard = false
    }
    private enum Step: Sendable {
        case idle
        case listening(Listening)
        /// Waits for both the Listener's text and the strict check; either may come first.
        case checking(text: String?, scored: Bool, score: Float?)
        /// From the send; `sounding` from the answer's first sound.
        case answering(sounding: Bool)
    }
    private var step = Step.idle
    /// The question is a follow-up: no phrase is replayed in front of it (`WakePhraseText`).
    private var followUp = false

    public init() {}

    public var inProgress: Bool { if case .idle = step { false } else { true } }
    /// A question is being asked: the Listener hears it, and the rolling voice check runs (R24).
    public var listening: Bool { if case .listening = step { true } else { false } }

    public mutating func phrase(score: Float?, at: ContinuousClock.Instant) -> [WakeAction] {
        guard case .idle = step, let score, score >= VoiceCheck.phraseThreshold else { return [] }
        step = .listening(Listening(since: at))
        followUp = false
        return [.wake]
    }

    /// The Listener started hearing: the replay of everything since the phrase comes first.
    public mutating func listenerOn(at: ContinuousClock.Instant) -> [WakeAction] {
        guard case .listening(var l) = step else { return [] }
        l.heardFrom = at
        step = .listening(l)
        return []
    }

    public mutating func level(_ v: Double, at: ContinuousClock.Instant) -> [WakeAction] {
        guard case .listening(var l) = step, v >= Self.speechLevel else { return [] }
        if !followUp { guard let heardFrom = l.heardFrom, at >= heardFrom.advanced(by: Self.soundGuard) else { return [] } }
        l.lastSpeech = at
        step = .listening(l)
        return []
    }

    /// The Listener's words so far. Only words past the name count as speech (the replay in front of a wake question
    /// repeats the phrase), by the same rule as the question that is sent.
    public mutating func wordsChanged(_ words: String, at: ContinuousClock.Instant) -> [WakeAction] {
        guard case .listening(var l) = step, !shown(words).isEmpty else { return [] }
        l.lastSpeech = at
        step = .listening(l)
        return []
    }

    /// What the page may show of the Listener's words: only those past the name, none until it is heard (R19).
    public func shown(_ words: String) -> String { WakePhraseText.question(from: words, followUp: followUp) ?? "" }

    /// A rolling voice check on the question's last 2 s (R24): speech that keeps a question open must be the owner's.
    /// Another voice (a TV) after the owner's ends their turn as a pause would. Before the owner is heard it waits out
    /// the same 5 s as silence would (R25: "Hey Vesper", a pause, then the question), then ends the question quietly.
    /// It only ends a question early: the strict check at the end still decides.
    public mutating func recentVoice(isOwner: Bool, at: ContinuousClock.Instant) -> [WakeAction] {
        guard case .listening(var l) = step else { return [] }
        if isOwner {
            l.ownerHeard = true
            step = .listening(l)
            return []
        }
        if l.ownerHeard {
            step = .checking(text: nil, scored: false, score: nil)
            return [.checkQuestion]
        }
        guard at >= l.since.advanced(by: followUp ? Self.followUpWindow : Self.nothingSaid) else { return [] }
        step = .idle
        return [followUp ? .followUpLapsed : .dropQuietly]
    }

    public mutating func tick(at: ContinuousClock.Instant) -> [WakeAction] {
        guard case .listening(let l) = step else { return [] }
        if let lastSpeech = l.lastSpeech {
            // Or at the cap, so a noisy room cannot keep a question open: the held key's (spec 5.1, step 4) for a wake
            // question, a shorter one for a follow-up.
            let cap = followUp ? Self.followUpLimit : TalkKey.listenLimit
            guard at >= lastSpeech.advanced(by: Self.pause) || at >= l.since.advanced(by: cap) else { return [] }
            step = .checking(text: nil, scored: false, score: nil)
            return [.checkQuestion]
        }
        guard at >= l.since.advanced(by: followUp ? Self.followUpWindow : Self.nothingSaid) else { return [] }
        step = .idle
        return [followUp ? .followUpLapsed : .dropQuietly]
    }

    public mutating func heard(_ final: VoiceEvent) -> [WakeAction] {
        switch (step, final) {
        case (.listening, .failed), (.checking, .failed): step = .idle; return [.dropQuietly]
        case (.checking(_, let scored, let score), .final(let text)): return decide(text: text, scored: scored, score: score)
        default: return []
        }
    }

    public mutating func checked(score: Float?) -> [WakeAction] {
        guard case .checking(let text, _, _) = step else { return [] }
        return decide(text: text, scored: true, score: score)
    }

    public mutating func answerDone(at: ContinuousClock.Instant) -> [WakeAction] {
        guard case .answering = step else { return [] }
        step = .listening(Listening(since: at))
        followUp = true
        return [.startFollowUp]
    }

    /// The answer's first sound: from here a stop by the owner ends the question.
    public mutating func answerSounded() {
        if case .answering = step { step = .answering(sounding: true) }
    }

    /// The owner stopped her answer (Escape, or the screen locking): once its speech is under way, the question ends
    /// there, with no follow-up window. Before that (a lock while the answer is awaited) the checked voice's answer is
    /// still to be spoken (spec 5.8), and a question still being asked or checked goes on.
    public mutating func answerStopped() -> [WakeAction] {
        guard case .answering(sounding: true) = step else { return [] }
        return reset()
    }

    public mutating func reset() -> [WakeAction] {
        guard inProgress else { return [] }
        step = .idle
        return [.dropQuietly]
    }

    /// Decides once both the text and the check have arrived.
    private mutating func decide(text: String?, scored: Bool, score: Float?) -> [WakeAction] {
        guard let text, scored else { step = .checking(text: text, scored: scored, score: score); return [] }
        step = .idle
        guard let score, score >= VoiceCheck.questionThreshold else { return [.dropQuietly] } // the check's line says why
        guard let question = WakePhraseText.question(from: text, followUp: followUp) else { return [.nameNotFound, .dropQuietly] }
        guard !question.isEmpty else { return [.dropQuietly] }
        step = .answering(sounding: false)
        return [.send(question)]
    }
}

public enum WakePhraseText {
    /// A wake question, which always starts with the replayed phrase: what follows the name, the first of the first six
    /// words (split at spaces and hyphens) that is "vesper" or a near form ("vespa", "vesta", "vest", "vesper's"), with
    /// everything before it (words the strict check never judged, from the replay before the phrase) and the punctuation
    /// after it. Nil when none of them is the name: then no word can be trusted to be the owner's (R19).
    /// A follow-up, which has no phrase in front, so "west" is the owner's word: only a leading "vesper" or
    /// "hey vesper" goes, and never nil. Either way, empty while the words so far are only the start of the phrase.
    public static func question(from text: String, followUp: Bool = false) -> String? {
        if !followUp {
            guard let name = text.split(whereSeparator: { $0.isWhitespace || $0 == "-" }).prefix(6).first(where: isName) else { return nil }
            return text[name.endIndex...].drop { !$0.isLetter && !$0.isNumber }.trimmingCharacters(in: .whitespacesAndNewlines)
        }
        let rest = text.replacing(/^\W*(hey\W+)?vesper(['’]s)?\b\W*/.ignoresCase(), with: "").trimmingCharacters(in: .whitespacesAndNewlines)
        let words = rest.lowercased().split(whereSeparator: { !$0.isLetter && !$0.isNumber }).joined(separator: " ")
        return "hey vesper".hasPrefix(words) || "vesper".hasPrefix(words) ? "" : rest
    }

    /// Case and punctuation ignored. At most three letters after the stem, so "vesperal" is a word of its own.
    private static func isName(_ word: Substring) -> Bool {
        word.lowercased().filter(\.isLetter).wholeMatch(of: /[vw]es[pt][a-z]{0,3}/) != nil
    }
}
