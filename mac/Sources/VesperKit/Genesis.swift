import Foundation

public struct GenesisVoice: Equatable, Sendable, Decodable {
    public let id: String
    public let name: String
}

/// Client for Genesis, the text-to-speech engine on this Mac. Never logs text, audio or bodies.
public struct GenesisSpeech: Sendable {
    public static let base = URL(string: "http://127.0.0.1:8757")!
    /// About 85 ms of audio at 24 kHz, so playback gets steady chunks instead of one per byte.
    private static let chunkBytes = 4096

    private let session: URLSession
    public init(session: URLSession) { self.session = session }

    /// Genesis's voices; [] when it does not answer within `timeout` or answers badly.
    public func voices(timeout: TimeInterval = 2) async -> [GenesisVoice] {
        let session = session
        return await withTaskGroup(of: [GenesisVoice]?.self) { group in
            group.addTask {
                guard let (data, response) = try? await session.data(from: Self.base.appending(path: "voices")),
                      (response as? HTTPURLResponse)?.statusCode == 200 else { return nil }
                return try? JSONDecoder().decode([GenesisVoice].self, from: data)
            }
            group.addTask {
                try? await Task.sleep(for: .seconds(timeout))
                return nil
            }
            let first = await group.next() ?? nil
            group.cancelAll()
            return first ?? []
        }
    }

    /// The sample rate and the audio as Float32 chunks, or nil when the Mac's voice must speak instead:
    /// no connection, a status other than 200, a missing X-Sample-Rate or one outside 8000 to 192000 Hz, or no first bytes within `firstAudioWithin`.
    public func open(text: String, voiceId: String, firstAudioWithin: Duration = .seconds(5)) async -> (sampleRate: Double, chunks: AsyncThrowingStream<[Float], Error>)? {
        var request = URLRequest(url: Self.base.appending(path: "speak/stream"))
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        guard let body = try? JSONSerialization.data(withJSONObject: ["text": text, "voice_id": voiceId]) else { return nil }
        request.httpBody = body
        request.timeoutInterval = 10 // an idle timeout: a stalled Genesis ends the speech in 10 s, a streaming reply never reaches it

        let (chunks, out) = AsyncThrowingStream<[Float], Error>.makeStream()
        let (head, headOut) = AsyncStream<Double?>.makeStream()
        let session = session
        // The reader owns the byte stream: it reports the rate once the first byte arrives, then feeds `chunks`.
        let reader = Task {
            do {
                let (bytes, response) = try await session.bytes(for: request)
                guard let http = response as? HTTPURLResponse, http.statusCode == 200,
                      let rate = http.value(forHTTPHeaderField: "X-Sample-Rate").flatMap(Double.init),
                      (8_000...192_000).contains(rate) else { // a rate outside real audio would crash the audio engine
                    headOut.yield(nil)
                    return
                }
                var pending = Data(), carry = Data(), started = false
                do {
                    for try await byte in bytes {
                        if !started { started = true; headOut.yield(rate) }
                        pending.append(byte)
                        if pending.count >= Self.chunkBytes {
                            out.yield(pcmFloats(pending, carry: &carry))
                            pending.removeAll(keepingCapacity: true)
                        }
                    }
                } catch {
                    if started {
                        if !pending.isEmpty { out.yield(pcmFloats(pending, carry: &carry)) }
                        out.finish(throwing: error)
                    }
                    throw error
                }
                guard started else { headOut.yield(nil); return }
                if !pending.isEmpty { out.yield(pcmFloats(pending, carry: &carry)) }
                out.finish()
            } catch {
                headOut.yield(nil) // a no-op once the rate was reported
            }
        }
        out.onTermination = { _ in reader.cancel() }
        let deadline = Task {
            try? await Task.sleep(for: firstAudioWithin)
            headOut.yield(nil)
        }

        // The first answer wins: the reader's rate, or nil from a failure or the deadline.
        let rate: Double? = await withTaskCancellationHandler {
            var first: Double?
            for await answer in head { first = answer; break }
            return first
        } onCancel: {
            headOut.yield(nil)
        }
        deadline.cancel()
        guard let rate else {
            reader.cancel()
            return nil
        }
        return (rate, chunks)
    }

    /// One whole line in memory, or nil: a line cut part-way is never kept. The request's 10 s idle timeout
    /// bounds the wait for a cold Genesis, which sends nothing until its first audio; the caller tries again.
    public func record(text: String, voiceId: String) async -> (sampleRate: Double, samples: [Float])? {
        guard let opened = await open(text: text, voiceId: voiceId, firstAudioWithin: .seconds(10)) else { return nil }
        var samples: [Float] = []
        do { for try await chunk in opened.chunks { samples += chunk } } catch { return nil }
        return (opened.sampleRate, samples)
    }
}

/// 16-bit little-endian mono PCM to Float32 in -1...1. An odd trailing byte stays in `carry` for the next chunk.
public func pcmFloats(_ data: Data, carry: inout Data) -> [Float] {
    let all = [UInt8](carry) + [UInt8](data)
    let pairs = all.count / 2
    carry = Data(all[(pairs * 2)...])
    return (0..<pairs).map { Float(Int16(bitPattern: UInt16(all[2 * $0]) | UInt16(all[2 * $0 + 1]) << 8)) / 32768 }
}
