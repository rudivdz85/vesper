import AVFoundation
import Foundation

/// Reads a 16 kHz mono audio file (WAV or FLAC) into memory. Nothing is played.
func loadSamples(_ url: URL) throws -> [Float] {
    let file = try AVAudioFile(forReading: url)
    guard let buffer = AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: AVAudioFrameCount(file.length)) else { return [] }
    try file.read(into: buffer)
    return Array(UnsafeBufferPointer(start: buffer.floatChannelData![0], count: Int(buffer.frameLength)))
}

func fixture(_ name: String) throws -> [Float] {
    try loadSamples(Bundle.module.url(forResource: name, withExtension: "wav", subdirectory: "Fixtures")!)
}

/// mac/Models/voice, found from this file's place in the package; nil when it has not been fetched.
let voiceModels: URL? = {
    let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        .appendingPathComponent("Models/voice")
    return FileManager.default.fileExists(atPath: url.appendingPathComponent("wespeaker_v2.mlmodelc").path) ? url : nil
}()
