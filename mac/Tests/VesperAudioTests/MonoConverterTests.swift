import AVFoundation
import Testing
import VesperAudio

/// One second of a 440 Hz tone at half scale, the same in every channel, cut into buffers of `chunk` frames, as a tap gives them.
private func tone(rate: Double, channels: AVAudioChannelCount, chunk: Int) -> [AVAudioPCMBuffer] {
    let format = AVAudioFormat(standardFormatWithSampleRate: rate, channels: channels)!
    let total = Int(rate)
    return stride(from: 0, to: total, by: chunk).map { start in
        let n = min(chunk, total - start)
        let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(n))!
        buffer.frameLength = AVAudioFrameCount(n)
        for c in 0..<Int(channels) {
            for i in 0..<n { buffer.floatChannelData![c][i] = Float(0.5 * sin(2 * .pi * 440 * Double(start + i) / rate)) }
        }
        return buffer
    }
}

@Test func streamsMicrophoneRatesTo16kHzMono() throws {
    for (rate, chunk) in [(48_000.0, 4_800), (44_100.0, 4_096), (16_000.0, 1_600)] {
        let converter = try #require(MonoConverter(from: AVAudioFormat(standardFormatWithSampleRate: rate, channels: 2)!))
        let out = try tone(rate: rate, channels: 2, chunk: chunk).flatMap { try #require(converter.convert($0)) }
        // One second in, one second out: no sample lost between buffers, even at 44.1 kHz's uneven ratio.
        #expect(out.count == 16_000, "\(rate) Hz gave \(out.count)")
        #expect((0.4...0.6).contains(out.max() ?? 0), "\(rate) Hz: the tone is kept")
    }
}

@Test func refusesAnInputWithNoSound() {
    #expect(MonoConverter(from: AVAudioFormat(standardFormatWithSampleRate: 0, channels: 1)!) == nil)
}

@Test func int16ClipsWithoutTrapping() {
    #expect(MonoConverter.int16([0, 0.5, -0.5, 1, -1, 2, -2, .infinity, -.infinity])
            == [0, 16_384, -16_384, 32_767, -32_768, 32_767, -32_768, 32_767, -32_768])
    #expect(MonoConverter.int16([.nan]).count == 1) // no trap on a bad sample
}

@Test func samplesBecomeABufferInTheFeedFormat() throws {
    let buffer = try #require(MonoConverter.buffer([0.25, -0.5]))
    #expect(buffer.format == MonoConverter.format)
    #expect(Array(UnsafeBufferPointer(start: buffer.floatChannelData![0], count: Int(buffer.frameLength))) == [0.25, -0.5])
    #expect(MonoConverter.buffer([]) == nil)
}
