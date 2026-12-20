import CoreGraphics

/// The panel's top-left point, in screen coordinates (y up). `screen` is the visible frame.
/// Under a usable icon: centred on it, inside the screen, never above the top. Otherwise (no icon, an empty frame,
/// another screen, a hidden menu bar that left it far away) the top right corner, so the panel is always seen.
public func panelTopLeft(anchor: CGRect?, screen: CGRect, size: CGSize) -> CGPoint {
    guard let anchor, !anchor.isEmpty, anchor.maxX > screen.minX, anchor.minX < screen.maxX,
          anchor.minY >= screen.maxY - screen.height / 4, anchor.minY <= screen.maxY + 100 else {
        return CGPoint(x: screen.maxX - size.width, y: screen.maxY)
    }
    let x = min(max(anchor.midX - size.width / 2, screen.minX), screen.maxX - size.width)
    let y = min(max(anchor.minY, screen.minY + size.height), screen.maxY) // the bottom stays on screen, the top wins if it cannot fit
    return CGPoint(x: x, y: y)
}

/// A screen as placement sees it: its whole frame, and the visible part below the menu bar.
public struct ScreenArea: Equatable, Sendable {
    public let frame: CGRect, visible: CGRect
    public init(frame: CGRect, visible: CGRect) { self.frame = frame; self.visible = visible }
}

/// The screen the owner is busy on is the one with the pointer (their decision, 2026-12-19), else the icon's own screen.
/// Every menu bar holds the icon the same distance from its right edge, so the icon's frame moves there too.
public func placementTarget(pointer: CGPoint, screens: [ScreenArea], icon: CGRect?, iconScreen: ScreenArea?) -> (screen: CGRect, anchor: CGRect?)? {
    // Inclusive edges: a click on the icon puts the pointer on the screen's top edge.
    let pointed = screens.first { s in (s.frame.minX...s.frame.maxX).contains(pointer.x) && (s.frame.minY...s.frame.maxY).contains(pointer.y) }
    guard let target = pointed ?? iconScreen ?? screens.first else { return nil }
    guard let icon, let iconScreen, iconScreen != target else { return (target.visible, icon) }
    return (target.visible, icon.offsetBy(dx: target.frame.maxX - iconScreen.frame.maxX, dy: target.visible.maxY - iconScreen.visible.maxY))
}
