import Testing
@testable import VesperKit

@Test func beforeAnyPageHasShownEscapeClosesThePanel() {
    #expect(PageState().swallowsEscape)
}

@Test func whileThePageIsShowingEscapeBelongsToThePage() {
    var p = PageState()
    p.committed()
    #expect(!p.swallowsEscape)
}

@Test func ifThePageIsLostEscapeClosesThePanelAgain() {
    var p = PageState()
    p.committed()
    p.lost() // a load that failed after it started, or the web view's process ended
    #expect(p.swallowsEscape)
}

@Test func aPageThatCameBackIsShowingAgain() {
    var p = PageState()
    p.committed()
    p.lost()
    p.committed()
    #expect(!p.swallowsEscape)
}
