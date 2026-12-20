import Foundation
import Testing
@testable import VesperKit

@Test func iconStateReadsTheViewsIconState() {
    #expect(IconState(viewJSON: Data(#"{"iconState":"needs_you","today":[]}"#.utf8)) == .needsYou)
    #expect(IconState(viewJSON: Data(#"{"iconState":"source_failing"}"#.utf8)) == .sourceFailing)
    #expect(IconState(viewJSON: Data(#"{"iconState":"idle"}"#.utf8)) == .idle)
}

@Test func unknownOrMissingIconStateMeansNothingNeedsYou() {
    for body in [#"{"iconState":"on_fire"}"#, #"{"iconState":3}"#, #"{}"#, #"[]"#, "not json", ""] {
        #expect(IconState(viewJSON: Data(body.utf8)) == .idle)
    }
}

@Test func aViewThatCannotBeReadShowsTheFailingIcon() {
    #expect(IconState(viewResponse: nil, statusCode: nil) == .sourceFailing) // the core is not answering
    #expect(IconState(viewResponse: Data(#"{"iconState":"idle"}"#.utf8), statusCode: 500) == .sourceFailing)
    #expect(IconState(viewResponse: Data(#"{"iconState":"needs_you"}"#.utf8), statusCode: 200) == .needsYou)
}
