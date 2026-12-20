import CoreGraphics
import Testing
@testable import VesperKit

private let size = CGSize(width: 420, height: 568)
private let screen = CGRect(x: 0, y: 0, width: 1440, height: 875) // visible frame, below a 25pt menu bar

@Test func aGoodAnchorCentresThePanelUnderTheIcon() {
    let icon = CGRect(x: 900, y: 875, width: 30, height: 24)
    #expect(panelTopLeft(anchor: icon, screen: screen, size: size) == CGPoint(x: 915 - 210, y: 875))
}

@Test func anAnchorNearTheRightEdgeKeepsThePanelOnScreen() {
    let icon = CGRect(x: 1420, y: 875, width: 20, height: 24)
    #expect(panelTopLeft(anchor: icon, screen: screen, size: size) == CGPoint(x: 1440 - 420, y: 875))
}

@Test func anAnchorAboveTheScreenIsPulledDown() { // hidden menu bar: the icon sits above the visible frame
    let icon = CGRect(x: 900, y: 900, width: 30, height: 24)
    #expect(panelTopLeft(anchor: icon, screen: screen, size: size) == CGPoint(x: 705, y: 875))
}

@Test func noAnchorOrAnEmptyOneUsesTheTopRightCorner() {
    let corner = CGPoint(x: 1440 - 420, y: 875)
    #expect(panelTopLeft(anchor: nil, screen: screen, size: size) == corner)
    #expect(panelTopLeft(anchor: .zero, screen: screen, size: size) == corner)
}

@Test func anAnchorOnAnotherScreenOrFarFromTheTopUsesTheTopRightCorner() {
    let corner = CGPoint(x: 1440 - 420, y: 875)
    #expect(panelTopLeft(anchor: CGRect(x: 3000, y: 875, width: 30, height: 24), screen: screen, size: size) == corner)
    #expect(panelTopLeft(anchor: CGRect(x: 900, y: 300, width: 30, height: 24), screen: screen, size: size) == corner)
    #expect(panelTopLeft(anchor: CGRect(x: 900, y: 5000, width: 30, height: 24), screen: screen, size: size) == corner)
}

@Test func aSecondScreenWithANonZeroOriginIsHonoured() {
    let second = CGRect(x: 1440, y: -200, width: 1920, height: 1055) // maxY 855
    let icon = CGRect(x: 1500, y: 855, width: 30, height: 24)
    #expect(panelTopLeft(anchor: icon, screen: second, size: size) == CGPoint(x: 1440, y: 855)) // clamped at its left edge
    #expect(panelTopLeft(anchor: nil, screen: second, size: size) == CGPoint(x: 3360 - 420, y: 855))
}

@Test func thePanelNeverHangsBelowTheScreenWhenItFits() {
    let short = CGRect(x: 0, y: 0, width: 1440, height: 700)
    let icon = CGRect(x: 900, y: 600, width: 30, height: 24)
    let low = CGRect(x: 900, y: 530, width: 30, height: 24) // would put the bottom below the screen
    #expect(panelTopLeft(anchor: icon, screen: short, size: size).y == 600)
    #expect(panelTopLeft(anchor: low, screen: short, size: size).y == 568) // bottom at 0
}

// The owner's layout: a notched laptop (37 pt menu bar) and an external screen to its right (25 pt menu bar).
private let laptop = ScreenArea(frame: CGRect(x: 0, y: 0, width: 1470, height: 956), visible: CGRect(x: 0, y: 70, width: 1470, height: 849))
private let external = ScreenArea(frame: CGRect(x: 1470, y: -358, width: 2560, height: 1440), visible: CGRect(x: 1470, y: -358, width: 2560, height: 1415))
private let iconOnExternal = CGRect(x: 3800, y: 1057, width: 30, height: 25) // 230 pt from its right edge, on its menu bar

@Test func thePointersScreenIsUsedAndTheIconStaysPutWhenItIsThere() {
    let place = placementTarget(pointer: CGPoint(x: 2500, y: 400), screens: [laptop, external], icon: iconOnExternal, iconScreen: external)
    #expect(place?.screen == external.visible)
    #expect(place?.anchor == iconOnExternal)
}

@Test func onAnotherScreenTheIconMovesToTheSamePlaceOnItsMenuBar() {
    let place = placementTarget(pointer: CGPoint(x: 700, y: 400), screens: [laptop, external], icon: iconOnExternal, iconScreen: external)
    #expect(place?.screen == laptop.visible)
    #expect(place?.anchor == CGRect(x: 1240, y: 919, width: 30, height: 25)) // 230 pt from the right, at the top of the visible frame
}

@Test func aPointerOnTheTopEdgeCountsForThatScreen() { // clicking the icon itself
    let place = placementTarget(pointer: CGPoint(x: 700, y: 956), screens: [external, laptop], icon: iconOnExternal, iconScreen: external)
    #expect(place?.screen == laptop.visible)
}

@Test func aPointerOnNoScreenUsesTheIconsScreen() {
    let place = placementTarget(pointer: CGPoint(x: -5000, y: 0), screens: [laptop, external], icon: iconOnExternal, iconScreen: external)
    #expect(place?.screen == external.visible)
    #expect(place?.anchor == iconOnExternal)
}

@Test func withoutAnIconTheScreenIsStillChosen() { // panelTopLeft then uses its top right corner
    let place = placementTarget(pointer: CGPoint(x: 700, y: 400), screens: [laptop, external], icon: nil, iconScreen: nil)
    #expect(place?.screen == laptop.visible)
    #expect(place?.anchor == nil)
}

@Test func noScreensAtAllGiveNothing() {
    #expect(placementTarget(pointer: .zero, screens: [], icon: nil, iconScreen: nil) == nil)
}
