import Foundation
import VesperKit

/// Listens to the core's event stream and calls `onEvent` for each event, in order.
/// After every (re)connect it first calls it with a `connected` event, so the icon is right after sleep or a core restart.
@MainActor
final class EventStream {
    private var task: Task<Void, Never>?
    private let token: String
    private let onEvent: @MainActor @Sendable (SSEEvent) -> Void

    init(token: String, onEvent: @escaping @MainActor @Sendable (SSEEvent) -> Void) {
        self.token = token; self.onEvent = onEvent
    }

    func start() {
        guard task == nil else { return }
        task = Task { [token, onEvent] in await Self.run(token: token, onEvent: onEvent) }
    }

    func stop() { task?.cancel(); task = nil }

    private nonisolated static func run(token: String, onEvent: @MainActor @Sendable (SSEEvent) -> Void) async {
        // The core sends a keep-alive about every 25 seconds: 60 seconds of silence is a dead connection.
        let configuration = URLSessionConfiguration.ephemeral
        configuration.timeoutIntervalForRequest = 60
        let session = URLSession(configuration: configuration)
        var request = URLRequest(url: URL(string: Bridge.base + "/api/events")!)
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        request.setValue("text/event-stream", forHTTPHeaderField: "Accept")

        var failures = 0
        while !Task.isCancelled {
            failures = Backoff.failures(failures, afterConnectionLasting: await read(session, request, onEvent))
            let delay = Backoff.delay(afterFailures: failures)
            failures += 1
            try? await Task.sleep(for: .seconds(delay))
        }
    }

    /// One connection, until it ends or fails. Seconds it stayed up (0 when it never connected).
    private nonisolated static func read(_ session: URLSession, _ request: URLRequest, _ onEvent: @MainActor @Sendable (SSEEvent) -> Void) async -> TimeInterval {
        var connectedAt: Date?
        do {
            let (bytes, response) = try await session.bytes(for: request)
            guard (response as? HTTPURLResponse)?.statusCode == 200 else { logLine("the event stream was refused", status: (response as? HTTPURLResponse)?.statusCode ?? 0); return 0 }
            connectedAt = Date()
            await onEvent(SSEEvent(event: "connected", data: ""))
            var parser = SSEParser()
            var line = Data()
            for try await byte in bytes {
                line.append(byte)
                // Whole lines only, so a multi-byte character is never cut between two feeds. AsyncBytes.lines would drop the blank lines.
                if byte == 0x0A {
                    for event in parser.feed(String(decoding: line, as: UTF8.self)) { await onEvent(event) }
                    line.removeAll(keepingCapacity: true)
                } else if line.count > 1_000_000 {
                    logLine("the event stream sent a line that is too long, reconnecting")
                    return connectedAt.map { Date().timeIntervalSince($0) } ?? 0
                }
            }
        } catch {
            if !Task.isCancelled { logLine("the event stream ended, reconnecting") } // not the error: its text can name the address
        }
        return connectedAt.map { Date().timeIntervalSince($0) } ?? 0
    }
}
