import Foundation

/// Decides what the panel's web view may load. Nothing loads until the load rules are attached,
/// and if they never attach, nothing ever loads. Each method returns the URL to load now, or nil.
public struct LoadGate {
    private enum State { case waiting, ready, failed }
    private var state = State.waiting
    private var target: URL
    public init(base: URL) { target = base }

    /// A click that names a URL (`url`) or a plain open (nil).
    public mutating func show(_ url: URL?) -> URL? {
        if let url, state != .failed { target = url; return state == .ready ? url : nil }
        return nil
    }

    public mutating func rulesAttached() -> URL? {
        guard state == .waiting else { return nil }
        state = .ready
        return target
    }

    public mutating func rulesFailed() { state = .failed }

    /// After a failed load: the page it was trying, not the base page.
    public func retry() -> URL? { state == .ready ? target : nil }
}
