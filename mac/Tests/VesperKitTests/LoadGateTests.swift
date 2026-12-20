import Foundation
import Testing
@testable import VesperKit

private let base = URL(string: "http://127.0.0.1:47411/")!
private let item = URL(string: "http://127.0.0.1:47411/#/item/x")!

@Test func nothingLoadsBeforeTheRulesAreAttached() {
    var g = LoadGate(base: base)
    #expect(g.show(item) == nil)
    #expect(g.show(nil) == nil)
    #expect(g.retry() == nil)
}

@Test func whenTheRulesAreAttachedTheRememberedItemLoads() {
    var g = LoadGate(base: base)
    _ = g.show(item)
    #expect(g.rulesAttached() == item)
}

@Test func withNoClickBeforehandTheBasePageLoads() {
    var g = LoadGate(base: base)
    #expect(g.rulesAttached() == base)
}

@Test func theLastClickBeforeTheRulesWins() {
    var g = LoadGate(base: base)
    _ = g.show(item)
    _ = g.show(base.appending(path: "other"))
    #expect(g.rulesAttached() == base.appending(path: "other"))
}

@Test func afterTheRulesAreAttachedAClickLoadsAtOnceAndAPlainOpenLoadsNothing() {
    var g = LoadGate(base: base)
    _ = g.rulesAttached()
    #expect(g.show(item) == item)
    #expect(g.show(nil) == nil)
}

@Test func aRetryKeepsTheItemItWasTrying() {
    var g = LoadGate(base: base)
    _ = g.rulesAttached()
    _ = g.show(item)
    #expect(g.retry() == item)
}

@Test func ifTheRulesFailedNothingEverLoads() {
    var g = LoadGate(base: base)
    _ = g.show(item)
    g.rulesFailed()
    #expect(g.show(item) == nil)
    #expect(g.retry() == nil)
    #expect(g.rulesAttached() == nil)
}
