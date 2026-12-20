import Carbon.HIToolbox
import Foundation

/// Control-Option-Space, from any app: its press and its release. Carbon hot keys need no permission.
/// One process holds it at a time: the VesperHotKey login item while Vesper is quit, the app otherwise.
// shortcut: fixed hotkey, make it a setting when asked
@MainActor
public enum HotKey {
    private static var pressed: (() -> Void)?
    private static var released: (() -> Void)?
    private static var ref: EventHotKeyRef?
    private static var handlerInstalled = false

    /// False when another process holds the key.
    @discardableResult
    public static func register(pressed: @escaping () -> Void, released: @escaping () -> Void) -> Bool {
        self.pressed = pressed
        self.released = released
        var installed = handlerInstalled ? noErr : OSStatus(-1)
        var specs = [EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed)),
                     EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyReleased))]
        if !handlerInstalled { installed = InstallEventHandler(GetApplicationEventTarget(), { _, event, _ in
            let isPress = GetEventKind(event) == UInt32(kEventHotKeyPressed)
            MainActor.assumeIsolated { isPress ? HotKey.pressed?() : HotKey.released?() } // Carbon delivers hot keys on the main thread
            return noErr
        }, specs.count, &specs, nil, nil); handlerInstalled = installed == noErr } // once: a retry must not stack handlers
        let id = EventHotKeyID(signature: 0x5653_5052, id: 1) // "VSPR"
        let registered = installed == noErr
            ? RegisterEventHotKey(UInt32(kVK_Space), UInt32(controlKey | optionKey), id, GetApplicationEventTarget(), 0, &ref)
            : installed
        if registered != noErr {
            FileHandle.standardError.write(Data("vesper: could not register Control-Option-Space, carrying on without the hotkey\n".utf8))
            ref = nil
        }
        return registered == noErr
    }

    public static func unregister() {
        if let ref { UnregisterEventHotKey(ref) }
        ref = nil
    }
}
