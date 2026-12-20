/// Whether the core's page is on screen in the panel. `LoadGate` knows what may load; only the web view
/// knows what arrived, so the panel reports `committed()` and `lost()` from its navigation callbacks.
public struct PageState {
    private var showing = false
    public init() {}

    /// The main frame committed a page (the navigation policy lets only the core's pages through).
    public mutating func committed() { showing = true }

    /// The shown page is gone: a load failed after it began, or the web content process ended.
    public mutating func lost() { showing = false }

    /// With a page showing, Escape is the page's (back, answer Keep, or close through the bridge).
    /// With none, nothing could close the panel but the panel itself.
    public var swallowsEscape: Bool { !showing }
}
