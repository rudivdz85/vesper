import AppKit
import CoreAudio
import CoreGraphics
import Foundation
import IOKit.ps

/// What is going on around Vesper when she would speak or listen. None of it needs a permission; nil means unknown,
/// which keeps her silent and makes her listen less.
@MainActor
final class Surroundings: NSObject {
    private(set) var screenLocked: Bool?
    /// False from the workspace's screens-did-sleep until its screens-did-wake.
    private(set) var screenAwake: Bool?
    /// Unknown until the calendar is read for it.
    var calendarBusy: () -> Bool? = { nil }
    /// Called when the screen locks.
    var onLock: () -> Void = {}
    /// Called after the screen locks, unlocks, sleeps or wakes.
    var onChange: () -> Void = {}

    override init() {
        super.init()
        // An undocumented key, present and true only while locked. Nil when there is no window-server session to read.
        screenLocked = (CGSessionCopyCurrentDictionary() as? [String: Any]).map { $0["CGSSessionScreenIsLocked"] as? Bool ?? false }
        screenAwake = CGDisplayIsAsleep(CGMainDisplayID()) == 0
        // AppKit holds distributed notifications while the app is inactive, which a menu-bar app nearly always is.
        let center = DistributedNotificationCenter.default()
        center.addObserver(self, selector: #selector(locked), name: .init("com.apple.screenIsLocked"), object: nil, suspensionBehavior: .deliverImmediately)
        center.addObserver(self, selector: #selector(unlocked), name: .init("com.apple.screenIsUnlocked"), object: nil, suspensionBehavior: .deliverImmediately)
        // The workspace's own center is an ordinary one, so nothing is held back; Apple says these arrive only there.
        let workspace = NSWorkspace.shared.notificationCenter
        workspace.addObserver(self, selector: #selector(screensSlept), name: NSWorkspace.screensDidSleepNotification, object: nil)
        workspace.addObserver(self, selector: #selector(screensWoke), name: NSWorkspace.screensDidWakeNotification, object: nil)
    }

    // The centers pick the thread, so these hop to the main actor.
    @objc private nonisolated func locked(_: Notification) { Task { @MainActor in screenLocked = true; onLock(); onChange() } }
    @objc private nonisolated func unlocked(_: Notification) { Task { @MainActor in screenLocked = false; onChange() } }
    @objc private nonisolated func screensSlept(_: Notification) { Task { @MainActor in screenAwake = false; onChange() } }
    @objc private nonisolated func screensWoke(_: Notification) { Task { @MainActor in screenAwake = true; onChange() } }

    /// Whether another process is recording from any input device. Per process rather than the device's
    /// "running somewhere" flag, which a headset that is one device for both also sets while sound only plays.
    func microphoneInUse() -> Bool? {
        let me = getpid()
        return try? AudioHardwareSystem.shared.processes.contains { try $0.isRunningInput && $0.pid != me }
    }

    /// Whether the Mac draws from the charger (not the battery, not a UPS).
    func onCharger() -> Bool? {
        guard let info = IOPSCopyPowerSourcesInfo()?.takeRetainedValue(),
              let source = IOPSGetProvidingPowerSourceType(info)?.takeUnretainedValue() else { return nil }
        return source as String == kIOPMACPowerKey
    }

    /// Since the last keyboard, mouse or trackpad input. Apple documents no permission for this reading: event
    /// listening access (Input Monitoring) is for event taps.
    func sinceLastInput() -> Duration? {
        let seconds = CGEventSource.secondsSinceLastEventType(.hidSystemState, eventType: CGEventType(rawValue: ~0)!) // kCGAnyInputEventType
        return seconds.isFinite && seconds >= 0 ? .seconds(seconds) : nil
    }

    /// This Mac's own microphone: the built-in device that has an input stream. Nil on a Mac without one, or unreadable.
    static func builtInMicrophone() -> AudioDeviceID? {
        try? AudioHardwareSystem.shared.devices.first {
            try $0.transportType == kAudioDeviceTransportTypeBuiltIn && $0.streams.contains { try $0.direction == .input }
        }?.id
    }
}
