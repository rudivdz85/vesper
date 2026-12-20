import AVFoundation

/// Live microphone buffers in, 16 kHz mono samples out: what the phrase detector, the voice print and a wake question read.
/// The converter keeps its state from one buffer to the next, so a stream converts without clicks. One thread at a time.
public final class MonoConverter: Sendable {
    public static let format = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: 16_000, channels: 1, interleaved: false)!
    private let converter: AVAudioConverter
    private let ratio: Double

    /// Nil when `source` carries no sound (no rate or no channels: the input is off) or cannot be converted.
    public init?(from source: AVAudioFormat) {
        guard source.sampleRate > 0, source.channelCount > 0, let converter = AVAudioConverter(from: source, to: Self.format) else { return nil }
        converter.primeMethod = .none // live input: no leading silence, no drift
        self.converter = converter
        ratio = Self.format.sampleRate / source.sampleRate
    }

    /// `buffer` at 16 kHz mono; nil when the conversion fails.
    public func convert(_ buffer: AVAudioPCMBuffer) -> [Float]? {
        let capacity = AVAudioFrameCount((Double(buffer.frameLength) * ratio).rounded(.up))
        guard let out = AVAudioPCMBuffer(pcmFormat: Self.format, frameCapacity: capacity) else { return nil }
        nonisolated(unsafe) let buffer = buffer
        nonisolated(unsafe) var given = false
        // The converter may ask more than once; it gets this one buffer, then "no data now" until the next.
        let status = converter.convert(to: out, error: nil) { _, status in
            status.pointee = given ? .noDataNow : .haveData
            defer { given = true }
            return given ? nil : buffer
        }
        guard status != .error, let samples = out.floatChannelData else { return nil }
        return Array(UnsafeBufferPointer(start: samples[0], count: Int(out.frameLength)))
    }

    /// What `PhraseDetector.score` reads: 16-bit samples, clipped at full scale. A NaN becomes a clipped sample, never a trap.
    public static func int16(_ samples: [Float]) -> [Int16] {
        samples.map { Int16(clamping: Int((Float.minimum(Float.maximum($0, -1), 1) * 32_768).rounded())) }
    }

    /// `samples` as one buffer in `format`; nil when there are none.
    public static func buffer(_ samples: [Float]) -> AVAudioPCMBuffer? {
        guard !samples.isEmpty, let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(samples.count)) else { return nil }
        buffer.frameLength = buffer.frameCapacity
        buffer.floatChannelData?[0].update(from: samples, count: samples.count)
        return buffer
    }
}
