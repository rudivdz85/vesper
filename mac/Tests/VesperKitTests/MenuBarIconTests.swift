import AppKit
import Testing
@testable import VesperKit

/// Draws the icon offscreen (no window) at `scale` pixels per point.
@MainActor
private func render(_ state: IconState, scale: CGFloat) -> NSBitmapImageRep {
    let side = Int(18 * scale)
    let rep = NSBitmapImageRep(
        bitmapDataPlanes: nil, pixelsWide: side, pixelsHigh: side, bitsPerSample: 8, samplesPerPixel: 4,
        hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
    rep.size = NSSize(width: 18, height: 18)
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
    MenuBarIcon.image(for: state).draw(in: NSRect(x: 0, y: 0, width: 18, height: 18))
    NSGraphicsContext.restoreGraphicsState()
    return rep
}

/// Alpha at a point given y-down in points, as the geometry is; the bitmap's rows also run top to bottom.
@MainActor
private func alpha(_ state: IconState, at p: NSPoint, scale: CGFloat = 2) -> CGFloat {
    render(state, scale: scale).colorAt(x: Int(p.x * scale), y: Int(p.y * scale))!.alphaComponent
}

@MainActor
private func totalAlpha(_ state: IconState, scale: CGFloat) -> CGFloat {
    let rep = render(state, scale: scale)
    var sum: CGFloat = 0
    for y in 0..<rep.pixelsHigh { for x in 0..<rep.pixelsWide { sum += rep.colorAt(x: x, y: y)!.alphaComponent } }
    return sum
}

private func centre(_ poly: [NSPoint]) -> NSPoint {
    NSPoint(x: poly.map(\.x).reduce(0, +) / CGFloat(poly.count), y: poly.map(\.y).reduce(0, +) / CGFloat(poly.count))
}

private typealias G = MenuBarIcon.Geometry

@MainActor @Test func everyStateIsATemplateWithItsLabel() {
    let expected: [(IconState, String)] = [
        (.idle, "Vesper"), (.needsYou, "Vesper, something needs you"), (.sourceFailing, "Vesper, a source is failing"),
    ]
    for (state, label) in expected {
        let image = MenuBarIcon.image(for: state)
        #expect(image.isTemplate)
        #expect(image.size == NSSize(width: 18, height: 18))
        #expect(image.accessibilityDescription == label)
    }
}

@MainActor @Test func restingLeavesTheDotCornerClear() {
    let c = G.dotCentre, r = G.dotR
    for p in [c, NSPoint(x: c.x - r, y: c.y), NSPoint(x: c.x + r - 0.01, y: c.y), NSPoint(x: c.x, y: c.y + r), NSPoint(x: c.x, y: c.y - r + 0.01)] {
        #expect(alpha(.idle, at: p) == 0)
    }
}

@MainActor @Test func needsYouShowsTheDotCutFree() {
    #expect(alpha(.needsYou, at: G.dotCentre) > 0.9)
    let d = (G.dotR + G.dotGap / 2) / 2.squareRoot() // halfway across the gap, toward the mark at the lower left
    #expect(alpha(.needsYou, at: NSPoint(x: G.dotCentre.x - d, y: G.dotCentre.y + d)) < 0.1)
}

@MainActor @Test func failingHollowsTheButtonAndBreaksTheLapels() {
    #expect(alpha(.idle, at: G.buttonCentre) > 0.9)
    #expect(alpha(.sourceFailing, at: G.buttonCentre) < 0.1)
    for band in G.bands {
        #expect(alpha(.idle, at: centre(band)) > 0.9) // the break falls on a lapel
        #expect(alpha(.sourceFailing, at: centre(band)) < 0.1)
    }
}

/// A non-Retina menu bar draws 18 x 18 pixels; a 1.1-point gap is about one pixel there.
@MainActor @Test func statesStayDistinctAtOneX() {
    let sums = [IconState.idle, .needsYou, .sourceFailing].map { totalAlpha($0, scale: 1) }
    for i in 0..<3 { for j in (i + 1)..<3 { #expect(abs(sums[i] - sums[j]) >= 2) } }
    #expect(alpha(.needsYou, at: G.dotCentre, scale: 1) > 0.5)
    for band in G.bands { #expect(alpha(.sourceFailing, at: centre(band), scale: 1) < 0.5) } // each break still shows
}
