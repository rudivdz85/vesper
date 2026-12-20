import AppKit

/// The app's menus. A menu-bar app shows no menu bar of its own, but its main menu still carries the key equivalents:
/// without an Edit menu, Command-V does nothing in the panel's fields.
@MainActor
public enum AppMenus {
    public static func main() -> NSMenu {
        let menu = NSMenu()
        let app = NSMenuItem()
        app.submenu = status()
        menu.addItem(app)

        let edit = NSMenu(title: "Edit")
        // No target: each goes to whatever has focus, such as a field in the page.
        edit.addItem(withTitle: "Undo", action: Selector(("undo:")), keyEquivalent: "z")
        edit.addItem(withTitle: "Redo", action: Selector(("redo:")), keyEquivalent: "z").keyEquivalentModifierMask = [.command, .shift]
        edit.addItem(.separator())
        edit.addItem(withTitle: "Cut", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        edit.addItem(withTitle: "Copy", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        edit.addItem(withTitle: "Paste", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        edit.addItem(withTitle: "Select All", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
        let editItem = NSMenuItem(title: "Edit", action: nil, keyEquivalent: "")
        editItem.submenu = edit
        menu.addItem(editItem)
        return menu
    }

    /// The status icon's menu, on a right-click or Control-click.
    public static func status() -> NSMenu {
        let menu = NSMenu()
        menu.addItem(withTitle: "Quit Vesper", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        return menu
    }

    /// A plain click toggles the panel; a right-click or a Control-click opens the menu.
    public nonisolated static func wantsMenu(type: NSEvent.EventType, modifiers: NSEvent.ModifierFlags) -> Bool {
        type == .rightMouseUp || type == .rightMouseDown || modifiers.contains(.control)
    }
}
