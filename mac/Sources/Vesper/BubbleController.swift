import AppKit
import VesperKit
import WebKit

/// Never key, never main: the bubble cannot take focus or bring Vesper forward.
private final class BubblePanel: NSPanel {
    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }
}

/// Takes the first click while Vesper is in the background, so the bubble works without activating the app.
private final class BubbleWebView: WKWebView {
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
}

/// The voice bubble under the status item: the core's `/bubble.html` in its own small window, loaded once and kept.
@MainActor
final class BubbleController: NSObject, WKScriptMessageHandler, WKNavigationDelegate, WKUIDelegate {
    static let size = NSSize(width: 64, height: 72) // 64 pt bezel, 8 pt clear margin above it

    private let panel = BubblePanel(contentRect: NSRect(origin: .zero, size: size), styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: true)
    private let webView: BubbleWebView
    private let onClick: () -> Void
    private var gate = LoadGate(base: Bridge.bubbleURL)
    private var pending: Task<Void, Never>?

    init(onClick: @escaping () -> Void) {
        self.onClick = onClick
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.preferences.inactiveSchedulingPolicy = .none // a hidden page is not suspended, so the entrance starts at once
        webView = BubbleWebView(frame: NSRect(origin: .zero, size: Self.size), configuration: config)
        super.init()

        let content = webView.configuration.userContentController
        content.add(self, contentWorld: .page, name: "bubble")
        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.isInspectable = false
        webView.setValue(false, forKey: "drawsBackground") // WebKit on macOS has no public switch for a transparent page

        panel.isFloatingPanel = true
        panel.level = .statusBar // in front of every app's windows, floating ones included (the owner, 2026-12-19); menus still cover it
        panel.hidesOnDeactivate = false
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = true
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
        panel.contentView = webView

        Task {
            guard let list = try? await WKContentRuleListStore.default().compileContentRuleList(forIdentifier: "core-only", encodedContentRuleList: PanelController.coreOnly) else {
                gate.rulesFailed()
                FileHandle.standardError.write(Data("vesper: could not set up the bubble's load rules, the bubble stays empty\n".utf8))
                return
            }
            content.add(list)
            if let url = gate.rulesAttached() { webView.load(URLRequest(url: url)) }
        }
    }

    /// Places the bubble under the icon, as the panel is placed, and shows it without taking focus.
    func show(under button: NSStatusBarButton?) {
        pending?.cancel()
        if let point = topLeft(under: button, size: Self.size) { panel.setFrameTopLeftPoint(point) }
        panel.orderFront(nil)
        // The shadow is worked out from what is drawn: once the bezel has entered (200 ms), so it follows the round shape.
        pending = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(250))
            guard !Task.isCancelled, let self else { return }
            panel.invalidateShadow()
        }
    }

    /// Leaves after the page's exit motion (140 ms), unless it is shown again meanwhile.
    func hide() {
        pending?.cancel()
        pending = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(140))
            guard !Task.isCancelled, let self else { return }
            panel.orderOut(nil)
        }
    }

    /// Passes an event to the core's bubble page, and to nothing else. A failed call is dropped.
    func send(_ event: BubbleEvent) {
        guard let url = webView.url, Bridge.isCoreOrigin(url) else { return }
        webView.callAsyncJavaScript("window.vesperBubble?.(event)", arguments: ["event": event.json], in: nil, in: .page)
    }

    /// Only `{type: "showAnswer"}` from the core's page in the main frame does anything.
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        let frame = message.frameInfo, origin = frame.securityOrigin
        guard Bridge.accepts(isMainFrame: frame.isMainFrame, scheme: origin.protocol, host: origin.host, port: origin.port),
              BubbleMessage.isShowAnswer(message.body) else { return }
        onClick()
    }

    /// The core takes a moment to start at launch: try again rather than leave the bubble empty.
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        let e = error as NSError
        guard e.domain == NSURLErrorDomain, [NSURLErrorCannotConnectToHost, NSURLErrorNetworkConnectionLost, NSURLErrorTimedOut].contains(e.code) else { return }
        Task {
            try? await Task.sleep(for: .seconds(1))
            if let url = gate.retry() { webView.load(URLRequest(url: url)) }
        }
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        Task {
            try? await Task.sleep(for: .seconds(1))
            if let url = gate.retry() { webView.load(URLRequest(url: url)) }
        }
    }

    /// The core's origin only; nothing opens outside from the bubble.
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
        guard let url = action.request.url, Bridge.isCoreOrigin(url) else { return .cancel }
        return .allow
    }

    /// No new windows, ever.
    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        nil
    }
}
