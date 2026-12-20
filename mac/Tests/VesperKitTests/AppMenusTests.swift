import AppKit
import Testing
@testable import VesperKit

/// "title key modifiers action", so a whole menu compares as one list.
@MainActor private func describe(_ menu: NSMenu) -> [String] {
    menu.items.filter { !$0.isSeparatorItem }.map { item in
        let mods = (item.keyEquivalentModifierMask.contains(.shift) ? "⇧" : "") + (item.keyEquivalentModifierMask.contains(.command) ? "⌘" : "")
        return "\(item.title) \(mods)\(item.keyEquivalent) \(item.action.map(NSStringFromSelector) ?? "-")"
    }
}

@MainActor @Test func theMainMenuHasQuitVesperAndAStandardEditMenu() {
    let menu = AppMenus.main()
    #expect(describe(menu.items[0].submenu!) == ["Quit Vesper ⌘q terminate:"])
    let edit = menu.items.first { $0.title == "Edit" }?.submenu
    #expect(edit.map(describe) == ["Undo ⌘z undo:", "Redo ⇧⌘z redo:", "Cut ⌘x cut:", "Copy ⌘c copy:", "Paste ⌘v paste:", "Select All ⌘a selectAll:"])
    // Sent to whatever has focus, so they work in the page's fields.
    #expect(edit?.items.allSatisfy { $0.target == nil } == true)
}

@MainActor @Test func theStatusMenuOffersQuitVesper() {
    #expect(describe(AppMenus.status()) == ["Quit Vesper ⌘q terminate:"])
}

@Test func aRightClickOrAControlClickOpensTheMenuAndAPlainClickTogglesThePanel() {
    #expect(AppMenus.wantsMenu(type: .rightMouseUp, modifiers: []))
    #expect(AppMenus.wantsMenu(type: .leftMouseUp, modifiers: .control))
    #expect(!AppMenus.wantsMenu(type: .leftMouseUp, modifiers: []))
    #expect(!AppMenus.wantsMenu(type: .leftMouseUp, modifiers: .command))
}
