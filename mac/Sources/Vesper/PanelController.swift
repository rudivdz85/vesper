import AppKit
import Carbon.HIToolbox
import VesperKit
import WebKit

/// Borderless, so it must say it can take keys (typing in Settings, Escape).
private final class Panel: NSPanel {
    var page = PageState()
    var onEscape: () -> Bool = { false }
    override var canBecomeKey: Bool { true }
    /// While Vesper speaks, Escape only stops her. Otherwise it closes the panel only while no page is showing;
    /// with a page, the page gets it and decides.
    override func sendEvent(_ event: NSEvent) {
        if event.type == .keyDown, event.keyCode == UInt16(kVK_Escape) {
            if onEscape() { return }
            if page.swallowsEscape { orderOut(nil); return }
        }
        super.sendEvent(event)
    }
}

/// The floating panel under the status item. Its web view shows the core's page and nothing else.
@MainActor
final class PanelController: NSObject, WKNavigationDelegate, WKUIDelegate {
    /// DESIGN.md, "Panel size": fixed. The window draws the shadow and clips the corners; the page draws neither.
    static let size = NSSize(width: 420, height: 568)
    private static let cornerRadius: CGFloat = 12

    /// Every load but the core's own origin is blocked, sub-resources and fetches included.
    /// It does not cover DNS prefetch, preconnect or WebRTC: it is a load filter, not a complete sandbox.
    static let coreOnly = #"""
    [{"trigger":{"url-filter":".*"},"action":{"type":"block"}},
     {"trigger":{"url-filter":"^http://127\\.0\\.0\\.1:47411/"},"action":{"type":"ignore-previous-rules"}}]
    """#

    private let panel = Panel(contentRect: NSRect(origin: .zero, size: size), styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: true)
    private let webView: WKWebView
    /// Set by the app once it has made `Wake`; the page's voice registration goes through it.
    var wake: Wake?
    /// Nothing reaches `webView.load` except through this gate, so nothing loads before the load rules are attached.
    private var gate = LoadGate(base: Bridge.coreURL)

    init(token: String, keychain: Keychain, speaker: Speaker, genesis: GenesisSpeech) {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent() // nothing the panel shows is cached on disk
        config.preferences.inactiveSchedulingPolicy = .none // a hidden page finishes the question
        webView = WKWebView(frame: NSRect(origin: .zero, size: Self.size), configuration: config)
        super.init()

        let content = webView.configuration.userContentController
        let bridge = WebBridge(token: token, keychain: keychain, speaker: speaker, genesis: genesis, wake: { [weak self] in self?.wake }, closePanel: { [weak self] in self?.close() })
        content.addScriptMessageHandler(bridge, contentWorld: .page, name: "vesper")
        // JSON-encoded, so the token is never pasted into script source as raw text.
        let values = String(decoding: try! JSONEncoder().encode(["base": Bridge.base, "token": token]), as: UTF8.self)
        content.addUserScript(WKUserScript(
            source: "{ const v = \(values); if (location.origin === v.base) window.VESPER = v; }",
            injectionTime: .atDocumentStart, forMainFrameOnly: true))

        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.isInspectable = false

        panel.isFloatingPanel = true
        panel.hidesOnDeactivate = false // panels hide when another app comes forward (a permission prompt, the browser a key is copied from); Escape closes it
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = true
        webView.wantsLayer = true
        webView.layer?.cornerRadius = Self.cornerRadius
        webView.layer?.masksToBounds = true
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
        panel.contentView = webView

        Task {
            guard let list = try? await WKContentRuleListStore.default().compileContentRuleList(forIdentifier: "core-only", encodedContentRuleList: Self.coreOnly) else {
                gate.rulesFailed()
                FileHandle.standardError.write(Data("vesper: could not set up the panel's load rules, the panel stays empty\n".utf8))
                return
            }
            content.add(list)
            if let url = gate.rulesAttached() { webView.load(URLRequest(url: url)) }
        }
    }

    /// Opens the panel, at `url` (a core address) when given.
    func show(under button: NSStatusBarButton?, url: URL? = nil) {
        if let url = gate.show(url) { webView.load(URLRequest(url: url)) }
        if let point = topLeft(under: button, size: Self.size) { panel.setFrameTopLeftPoint(point) }
        panel.makeKeyAndOrderFront(nil)
    }

    func close() { panel.orderOut(nil) }

    var isOpen: Bool { panel.isVisible }

    /// Asked first on Escape: true when it stopped speech, and the key goes no further.
    var onEscape: () -> Bool {
        get { panel.onEscape }
        set { panel.onEscape = newValue }
    }

    /// Passes what the microphone heard to the core's page, and to nothing else. A failed call is dropped.
    /// True when the event was passed to the core's page.
    @discardableResult
    func voice(_ event: VoiceEvent) -> Bool {
        guard let url = webView.url, Bridge.isCoreOrigin(url) else { return false }
        webView.callAsyncJavaScript("window.vesperVoice?.(event)", arguments: ["event": event.json], in: nil, in: .page)
        return true
    }

    func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) { panel.page.committed() }
    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { panel.page.lost() }
    /// The page's process ended and left the panel blank: load it again after a moment (a pause, so a page that keeps
    /// crashing does not spin). The page is the core's, already let through, so the load rules still hold.
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        panel.page.lost()
        Task {
            try? await Task.sleep(for: .seconds(1))
            if webView.url != nil { webView.reload() } else if let url = gate.retry() { webView.load(URLRequest(url: url)) }
        }
    }

    // The core takes a moment to start: try again rather than leave the panel empty.
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        let e = error as NSError
        guard e.domain == NSURLErrorDomain, [NSURLErrorCannotConnectToHost, NSURLErrorNetworkConnectionLost, NSURLErrorTimedOut].contains(e.code) else { return }
        Task {
            try? await Task.sleep(for: .seconds(1))
            if let url = gate.retry() { webView.load(URLRequest(url: url)) } // the page it was trying, item included
        }
    }

    /// Main frame and sub-frames alike go only to the core. A click on a web or Mail link opens outside instead.
    /// `.linkActivated` also covers a click that script made, so the allow-list is what guards it, not the click.
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
        guard let url = action.request.url else { return .cancel }
        if Bridge.isCoreOrigin(url) { return .allow }
        if action.navigationType == .linkActivated, Bridge.allowsExternal(url) { NSWorkspace.shared.open(url) }
        return .cancel
    }

    /// No new windows, ever. A link click to an outside address was already handed to NSWorkspace above.
    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        nil
    }
}

/// Where the panel or the bubble hangs: under the icon, on the screen with the pointer (`placementTarget`).
/// A hidden menu bar or a fresh launch can leave the icon's frame missing or wrong: `panelTopLeft` then picks a corner.
@MainActor func topLeft(under button: NSStatusBarButton?, size: CGSize) -> CGPoint? {
    let window = button?.window
    let area = { (s: NSScreen) in ScreenArea(frame: s.frame, visible: s.visibleFrame) }
    let icon = button.flatMap { b in window?.convertToScreen(b.convert(b.bounds, to: nil)) }
    guard let place = placementTarget(pointer: NSEvent.mouseLocation, screens: NSScreen.screens.map(area), icon: icon,
                                      iconScreen: (window?.screen ?? NSScreen.main).map(area)) else { return nil }
    return panelTopLeft(anchor: place.anchor, screen: place.screen, size: size)
}
