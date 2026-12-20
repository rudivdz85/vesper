import Foundation
import Testing
@testable import VesperKit

/// What the stub answers: optional head, then data and waits, then a clean end or a failure.
private struct Reply: Sendable {
    enum Part: Sendable { case data(Data), wait(Int) }
    var status = 200
    var headers: [String: String] = [:]
    var refuse = false
    var parts: [Part] = []
    var failAtEnd = false
}

private final class Stub: URLProtocol, @unchecked Sendable {
    // Shared state is safe: the suite is serialized, so one test touches it at a time.
    nonisolated(unsafe) static var reply = Reply()
    nonisolated(unsafe) static var seen: (method: String, path: String, contentType: String?, origin: String?, body: Data)?
    nonisolated(unsafe) static var latest: Stub? // the request the test made, not an earlier test's late one
    private let stopped = NSLock()
    private var isStopped = false

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        var body = request.httpBody ?? Data()
        if let stream = request.httpBodyStream {
            stream.open()
            var buf = [UInt8](repeating: 0, count: 4096)
            while stream.hasBytesAvailable {
                let n = stream.read(&buf, maxLength: buf.count)
                if n <= 0 { break }
                body.append(contentsOf: buf[0..<n])
            }
            stream.close()
        }
        Stub.latest = self
        Stub.seen = (request.httpMethod ?? "", request.url?.path ?? "", request.value(forHTTPHeaderField: "Content-Type"),
                     request.value(forHTTPHeaderField: "Origin"), body)
        let reply = Stub.reply
        if reply.refuse {
            client?.urlProtocol(self, didFailWithError: URLError(.cannotConnectToHost))
            return
        }
        // Like Genesis, answer audio/pcm unless a test says otherwise; with no Content-Type URLSession sniffs and holds back the start.
        let headers = ["Content-Type": "audio/pcm"].merging(reply.headers) { _, new in new }
        let response = HTTPURLResponse(url: request.url!, statusCode: reply.status, httpVersion: "HTTP/1.1", headerFields: headers)!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        DispatchQueue.global().async { [self] in
            for part in reply.parts {
                if stoppedNow { return }
                switch part {
                case .data(let d): client?.urlProtocol(self, didLoad: d)
                case .wait(let ms): Thread.sleep(forTimeInterval: Double(ms) / 1000)
                }
            }
            if stoppedNow { return }
            if reply.failAtEnd { client?.urlProtocol(self, didFailWithError: URLError(.networkConnectionLost)) }
            else { client?.urlProtocolDidFinishLoading(self) }
        }
    }

    var stoppedNow: Bool { stopped.lock(); defer { stopped.unlock() }; return isStopped }
    override func stopLoading() { stopped.lock(); isStopped = true; stopped.unlock() }
}

/// Whether URLSession stopped the stub's request within `limit`. Tests that use it keep the reply waiting longer than that.
private func cancelled(within limit: Duration) async -> Bool {
    let end = ContinuousClock.now + limit
    while ContinuousClock.now < end {
        if Stub.latest?.stoppedNow == true { return true }
        try? await Task.sleep(for: .milliseconds(10))
    }
    return false
}

private func speech(_ reply: Reply) -> GenesisSpeech {
    Stub.reply = reply
    Stub.seen = nil
    Stub.latest = nil
    let config = URLSessionConfiguration.ephemeral
    config.protocolClasses = [Stub.self]
    return GenesisSpeech(session: URLSession(configuration: config))
}

private func pcm(_ bytes: [UInt8]) -> Reply.Part { .data(Data(bytes)) }

private func collect(_ chunks: AsyncThrowingStream<[Float], Error>) async -> (chunks: [[Float]], error: Error?) {
    var out: [[Float]] = []
    do { for try await c in chunks { out.append(c) } } catch { return (out, error) }
    return (out, nil)
}

@Suite(.serialized) struct GenesisTests {
    @Test func postsTextAndVoice() async throws {
        let g = speech(Reply(headers: ["X-Sample-Rate": "24000"], parts: [pcm([0, 0x40])]))
        _ = await g.open(text: "Two people.", voiceId: "sabine")
        let seen = try #require(Stub.seen)
        #expect(seen.method == "POST")
        #expect(seen.path == "/speak/stream")
        #expect(seen.contentType == "application/json")
        #expect(seen.origin == nil)
        let json = try #require(JSONSerialization.jsonObject(with: seen.body) as? [String: String])
        #expect(json == ["text": "Two people.", "voice_id": "sabine"])
    }

    @Test func usesTheSampleRateGiven() async throws {
        let g = speech(Reply(headers: ["X-Sample-Rate": "22050"], parts: [pcm([0, 0x40])]))
        let opened = try #require(await g.open(text: "Hi.", voiceId: "sabine"))
        #expect(opened.sampleRate == 22050)
    }

    @Test func firstBytesAreDeliveredNotLost() async throws {
        let g = speech(Reply(headers: ["X-Sample-Rate": "24000"], parts: [pcm([0, 0x40, 0xFF]), pcm([0x7F])]))
        let opened = try #require(await g.open(text: "Hi.", voiceId: "sabine"))
        let got = await collect(opened.chunks)
        #expect(got.error == nil)
        #expect(got.chunks.flatMap { $0 } == [0.5, 32767.0 / 32768.0])
    }

    @Test func fallsBackOnErrors() async {
        let ok = ["X-Sample-Rate": "24000"]
        let cases: [(String, Reply, Duration)] = [
            ("404", Reply(status: 404, headers: ok), .seconds(5)),
            ("400", Reply(status: 400, headers: ok), .seconds(5)),
            ("refused", Reply(refuse: true), .seconds(5)),
            ("no rate", Reply(parts: [pcm([0, 0x40])]), .seconds(5)),
            ("rate 0", Reply(headers: ["X-Sample-Rate": "0"], parts: [pcm([0, 0x40])]), .seconds(5)),
            ("rate absurd", Reply(headers: ["X-Sample-Rate": "1e12"], parts: [pcm([0, 0x40])]), .seconds(5)),
            ("rate junk", Reply(headers: ["X-Sample-Rate": "fast"], parts: [pcm([0, 0x40])]), .seconds(5)),
            ("empty body", Reply(headers: ok), .seconds(5)),
            ("late", Reply(headers: ok, parts: [.wait(600), pcm([0, 0x40])]), .milliseconds(50)),
        ]
        for (name, reply, within) in cases {
            let opened = await speech(reply).open(text: "Hi.", voiceId: "sabine", firstAudioWithin: within)
            #expect(opened == nil, "\(name) should fall back")
        }
    }

    @Test func streamCutMidwayEndsTheChunksWithAnError() async throws {
        let g = speech(Reply(headers: ["X-Sample-Rate": "24000"], parts: [pcm([0, 0x40, 0, 0x40]), .wait(50)], failAtEnd: true))
        let opened = try #require(await g.open(text: "Hi.", voiceId: "sabine"))
        let got = await collect(opened.chunks)
        #expect(got.chunks == [[0.5, 0.5]])
        #expect(got.error != nil)
    }

    @Test func recordReadsTheWholeLine() async throws {
        let g = speech(Reply(headers: ["X-Sample-Rate": "24000"], parts: [pcm([0, 0x40]), pcm([0, 0x40])]))
        let line = try #require(await g.record(text: "On it.", voiceId: "sabine"))
        #expect(line.sampleRate == 24000)
        #expect(line.samples == [0.5, 0.5])
    }

    @Test func recordKeepsNothingFromALineCutMidway() async {
        let g = speech(Reply(headers: ["X-Sample-Rate": "24000"], parts: [pcm([0, 0x40, 0, 0x40]), .wait(50)], failAtEnd: true))
        let line = await g.record(text: "On it.", voiceId: "sabine")
        #expect(line == nil)
    }

    @Test func recordIsNilWhenGenesisFails() async {
        let line = await speech(Reply(status: 404, headers: ["X-Sample-Rate": "24000"])).record(text: "On it.", voiceId: "sabine")
        #expect(line == nil)
    }

    // The speaker stops Genesis in these two ways: it cancels its own task, or it drops the chunks.
    @Test func cancellingTheCallerEndsTheRequest() async {
        let g = speech(Reply(headers: ["X-Sample-Rate": "24000"], parts: [.wait(3000), pcm([0, 0x40])]))
        let caller = Task { await g.open(text: "Hi.", voiceId: "sabine") }
        try? await Task.sleep(for: .milliseconds(100))
        #expect(Stub.latest?.stoppedNow == false)
        caller.cancel()
        #expect(await caller.value == nil)
        #expect(await cancelled(within: .seconds(1)))
    }

    @Test func droppingTheChunksEndsTheRequest() async {
        let g = speech(Reply(headers: ["X-Sample-Rate": "24000"], parts: [pcm([0, 0x40]), .wait(3000), pcm([0, 0x40])]))
        var opened = await g.open(text: "Hi.", voiceId: "sabine")
        #expect(opened != nil)
        #expect(Stub.latest?.stoppedNow == false)
        opened = nil
        #expect(await cancelled(within: .seconds(1)))
    }

    @Test func largeAudioIsGroupedAndComplete() async throws {
        let bytes = [UInt8](repeating: 0x40, count: 20_001) // odd on purpose: the last byte is dropped, not invented
        let g = speech(Reply(headers: ["X-Sample-Rate": "24000"], parts: [pcm(bytes)]))
        let opened = try #require(await g.open(text: "Hi.", voiceId: "sabine"))
        let got = await collect(opened.chunks)
        #expect(got.error == nil)
        #expect(got.chunks.count > 1 && got.chunks.count < 20)
        #expect(got.chunks.reduce(0) { $0 + $1.count } == 10_000)
    }

    @Test func voicesParseIdAndNameOnly() async {
        let body = #"[{"id":"sabine","name":"Sabine","description":"d","language":"en","origin":"o","created":"c","controls":{}}]"#
        let g = speech(Reply(parts: [.data(Data(body.utf8))]))
        #expect(await g.voices() == [GenesisVoice(id: "sabine", name: "Sabine")])
        #expect(Stub.seen?.method == "GET")
        #expect(Stub.seen?.path == "/voices")
    }

    @Test func voicesAreEmptyOnBadJsonBadStatusOrTimeout() async {
        #expect(await speech(Reply(parts: [.data(Data("nope".utf8))])).voices() == [])
        #expect(await speech(Reply(status: 500, parts: [.data(Data("[]".utf8))])).voices() == [])
        let slow = speech(Reply(parts: [.wait(600), .data(Data(#"[{"id":"a","name":"A"}]"#.utf8))]))
        #expect(await slow.voices(timeout: 0.05) == [])
    }
}

@Test func samplesSplitAcrossChunksAreKept() {
    var carry = Data()
    #expect(pcmFloats(Data([0x00, 0x40]), carry: &carry) == [0.5])
    #expect(carry.isEmpty)
    #expect(pcmFloats(Data([0xFF]), carry: &carry) == [])
    #expect(carry.count == 1)
    #expect(pcmFloats(Data([0x7F]), carry: &carry) == [32767.0 / 32768.0])
    #expect(carry.isEmpty)
    #expect(pcmFloats(Data([0x00, 0x80]), carry: &carry) == [-1])
}

