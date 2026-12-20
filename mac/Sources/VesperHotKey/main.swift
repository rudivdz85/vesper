import AppKit
import VesperKit

// Login item: holds Control-Option-Space while Vesper is quit, and launches Vesper on it. Once Vesper runs, it lets go and the app takes the key.
let appId = "app.vesper.mac"
let app = NSApplication.shared
app.setActivationPolicy(.accessory)

func vesperRuns() -> Bool { !NSRunningApplication.runningApplications(withBundleIdentifier: appId).isEmpty }

@MainActor func hold() {
    guard !vesperRuns() else { return }
    HotKey.register(pressed: {
        MainActor.assumeIsolated { // Carbon delivers hot keys on the main thread
            HotKey.unregister() // free the key before Vesper starts and asks for it
            guard let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: appId) else { return hold() }
            NSWorkspace.shared.openApplication(at: url, configuration: NSWorkspace.OpenConfiguration())
        }
    }, released: {})
}

let notes = NSWorkspace.shared.notificationCenter
notes.addObserver(forName: NSWorkspace.didTerminateApplicationNotification, object: nil, queue: .main) { note in
    if (note.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication)?.bundleIdentifier == appId { MainActor.assumeIsolated { hold() } }
}
DistributedNotificationCenter.default().addObserver(forName: .init("app.vesper.releaseHotKey"), object: nil, queue: .main) { _ in
    MainActor.assumeIsolated { HotKey.unregister() }
}
hold()
app.run()
