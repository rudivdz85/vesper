import AppKit

/// The soft sound when "Hey Vesper" passes its first voice check (spec 5.5): a macOS system sound, no file of Vesper's.
/// `impeccable`'s first of three (Tink, Pop, Frog); the owner picks in their test.
@MainActor
enum WakeSound {
    static let name = "Tink"

    /// Through the default output at the system volume, like her voice. Plays asynchronously.
    static func play() { NSSound(named: name)?.play() }
}
