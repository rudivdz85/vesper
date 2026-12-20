/// The phrase listener's audio, apart from the detector (16 kHz mono, in memory only): the last 2 s, the question from its
/// mark on, and which engine's buffers count. `Tap` is the attached tap; generic so it can be tested here.
///
/// A question starts at a mark, not at the tap: the Listener takes a while to start, and everything since the mark
/// waits for it, so a question said in one breath with the phrase keeps its first words however long that takes.
public struct PhraseBuffers<Tap> {
    /// 2 s: the phrase and up to a second before it, for the voice check on the phrase.
    public static var ringLength: Int { 32_000 }
    /// 1.5 s: enough to hold the whole phrase, which the Listener hears first and `WakePhraseText` strips.
    public static var phrasePreRoll: Int { 24_000 }

    public private(set) var tap: Tap?
    private var ring = SampleRing(capacity: ringLength)
    /// A question is being collected: from its mark until its tap lets go.
    private var marked = false
    /// Since the mark, pre-roll first, not yet heard by a tap.
    private var waiting: [Float] = []
    /// Since the mark, without the pre-roll: the strict voice check's clip, never the phrase.
    private var clip: [Float] = []
    private var open = false
    private var session = 0

    public init() {}

    /// The last 2 s, for the voice check on the phrase.
    public var lastTwoSeconds: [Float] { ring.samples }

    /// Buffers count only from the open engine's current session: nothing after a close or a failure, nothing from an
    /// engine since replaced.
    public func takes(from session: Int) -> Bool { open && session == self.session }

    /// Takes buffers from `session`'s engine from now on; what was heard, the mark and any attached tap stay.
    public mutating func resume(session: Int) {
        open = true
        self.session = session
    }

    /// Takes nothing more until the next `resume`: the engine failed.
    public mutating func stop() { open = false }

    /// Takes nothing more; everything emptied, any attached tap let go.
    public mutating func close() { self = PhraseBuffers() }

    /// Forgets what was heard, so nothing from before now is replayed (her own voice, before a follow-up).
    public mutating func forget() { ring = SampleRing(capacity: Self.ringLength) }

    /// A question starts here: the phrase was just detected (its replay holds the phrase), or a follow-up opens (none).
    public mutating func mark(phrase: Bool) {
        marked = true
        waiting = phrase ? Array(ring.samples.suffix(Self.phrasePreRoll)) : []
        clip = []
    }

    /// Drops a marked question that no tap took (nothing woke, or the question ended before the Listener started).
    /// An attached question is the Listener's to end.
    public mutating func unmark() {
        guard tap == nil else { return }
        marked = false
        waiting = []
        clip = []
    }

    /// Returns everything since the mark, pre-roll first, which the tap hears before live buffers. Without a mark the
    /// question starts here.
    public mutating func attach(_ tap: Tap) -> [Float] {
        if !marked { mark(phrase: false) }
        self.tap = tap
        defer { waiting = [] }
        return waiting
    }

    /// The question stops growing; its clip stays until taken.
    public mutating func detach() {
        tap = nil
        marked = false
        waiting = []
    }

    /// One buffer: into the ring and, while a question is marked, into it. Returns the tap that hears it live.
    public mutating func take(_ samples: [Float]) -> Tap? {
        ring.append(samples)
        guard marked else { return nil }
        clip += samples
        if tap == nil { waiting += samples }
        return tap
    }

    /// The question's last `count` samples, left in place for `takeQuestion` (the rolling voice check, R24).
    public func peekQuestion(last count: Int) -> [Float] { Array(clip.suffix(count)) }

    /// The question's audio from the mark on, never the pre-roll or the phrase; emptied by the call.
    public mutating func takeQuestion() -> [Float] {
        defer { clip = [] }
        return clip
    }
}
