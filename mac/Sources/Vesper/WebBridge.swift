import AppKit
import VesperKit
import WebKit

/// The `vesper` message handler. It acts only for the core's own page in the main frame, and replies
/// with nothing on success or a plain sentence on failure. A secret value never reaches a log or a reply.
@MainActor
final class WebBridge: NSObject, WKScriptMessageHandlerWithReply {
    private let token: String
    private let keychain: Keychain
    private let closePanel: () -> Void
    private let speaker: Speaker
    private let genesis: GenesisSpeech
    private let wake: () -> Wake?
    private let session = URLSession(configuration: .ephemeral) // nothing cached, nothing on disk
    private lazy var secrets = Secrets(
        store: { [keychain] in try keychain.set($1, for: $0) }, remove: { [keychain] in try keychain.delete($0) },
        core: { [unowned self] in await core($0, $1, value: $2) })

    init(token: String, keychain: Keychain, speaker: Speaker, genesis: GenesisSpeech, wake: @escaping () -> Wake?, closePanel: @escaping () -> Void) {
        self.wake = wake; self.token = token; self.keychain = keychain; self.speaker = speaker; self.genesis = genesis; self.closePanel = closePanel
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) async -> (Any?, String?) {
        let frame = message.frameInfo, origin = frame.securityOrigin
        guard Bridge.accepts(isMainFrame: frame.isMainFrame, scheme: origin.protocol, host: origin.host, port: origin.port),
              let request = BridgeMessage(body: message.body)
        else { return (nil, "That request is not valid.") }

        switch request {
        case .saveSecret(let key, let value):
            return (nil, await secrets.save(key, value))
        case .deleteSecret(let key):
            return (nil, await secrets.delete(key))
        case .openExternal(let url):
            if Bridge.allowsExternal(url) { NSWorkspace.shared.open(url) }
            return (nil, nil)
        case .closePanel:
            closePanel()
            return (nil, nil)
        case .speak(let text):
            speaker.say(text, kind: .answer)
            return (nil, nil)
        case .voices:
            return (await genesis.voices().map { ["id": $0.id, "name": $0.name] }, nil)
        case .voiceStatus:
            guard let status = await wake()?.voiceStatus() else { return (["registered": false, "problem": NSNull()], nil) }
            return (["registered": status.registered, "problem": status.problem.map { $0 as Any } ?? NSNull()], nil)
        case .recordVoiceSample(let index):
            guard let wake = wake() else { return (nil, "That request is not valid.") }
            do { try await wake.recordVoiceSample(index) } catch let r as Wake.Refusal { return (nil, r.sentence) } catch { return (nil, VoiceRecorder.notHeard) }
            return (nil, nil)
        case .saveVoice:
            do { try wake()?.saveVoice() } catch let r as Wake.Refusal { return (nil, r.sentence) } catch { return (nil, Secrets.saveFailed) }
            return (nil, nil)
        case .removeVoice:
            do { try wake()?.removeVoice() } catch let r as Wake.Refusal { return (nil, r.sentence) } catch { return (nil, Secrets.deleteFailed) }
            return (nil, nil)
        }
    }

    /// True when the core answered 2xx. Its body is never read: it is not shown and not logged.
    private func core(_ method: String, _ key: String, value: String?) async -> Bool {
        var request = URLRequest(url: Bridge.coreURL.appending(path: "api/secrets/\(key)"), timeoutInterval: 10)
        request.httpMethod = method
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        if let value {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try? JSONEncoder().encode(["value": value])
        }
        guard let (_, response) = try? await session.data(for: request), let http = response as? HTTPURLResponse else { return false }
        return (200..<300).contains(http.statusCode)
    }
}
