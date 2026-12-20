public enum TalkKeyAction: Equatable, Sendable { case showPanel, closePanel, startListening, stopAndSend, stopSpeech }

/// Turns Control-Option-Space presses and releases into actions. Pure: the caller runs the clocks.
public struct TalkKey: Sendable {
    public static let holdDelay: Duration = .milliseconds(250)
    public static let listenLimit: Duration = .seconds(60)
    public static let modifierCheck: Duration = .milliseconds(100)

    private enum State: Sendable {
        case idle
        // closeOnRelease: a tap closes the open panel. openOnRelease: a tap opens the closed one; a hold never does.
        case pressed(closeOnRelease: Bool, openOnRelease: Bool)
        case listening
        case spent  // the limit sent; the key is still down
    }

    private var state = State.idle

    public init() {}

    public var keyDown: Bool {
        if case .idle = state { return false }
        return true
    }

    public var listening: Bool {
        if case .listening = state { return true }
        return false
    }

    public mutating func press(panelOpen: Bool, speaking: Bool) -> [TalkKeyAction] {
        guard !keyDown else { return [] }
        state = .pressed(closeOnRelease: panelOpen && !speaking, openOnRelease: !panelOpen && !speaking)
        return speaking ? [.stopSpeech] : []
    }

    public mutating func holdElapsed() -> [TalkKeyAction] {
        guard case .pressed = state else { return [] }
        state = .listening
        return [.startListening]
    }

    public mutating func release() -> [TalkKeyAction] {
        let was = state
        state = .idle
        switch was {
        case .pressed(let closeOnRelease, let openOnRelease): return closeOnRelease ? [.closePanel] : openOnRelease ? [.showPanel] : []
        case .listening: return [.stopAndSend]
        case .idle, .spent: return []
        }
    }

    public mutating func limitReached() -> [TalkKeyAction] {
        guard case .listening = state else { return [] }
        state = .spent
        return [.stopAndSend]
    }

    /// The modifiers came up without a key-up event; treat it as the release.
    public mutating func modifiersUp() -> [TalkKeyAction] { release() }
}
