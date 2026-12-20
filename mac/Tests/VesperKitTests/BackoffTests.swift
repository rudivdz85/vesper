import Testing
@testable import VesperKit

@Test func backoff() { #expect((0...7).map(Backoff.delay(afterFailures:)) == [1, 2, 4, 8, 16, 30, 30, 30]) }

@Test func aConnectionThatDroppedQuicklyKeepsTheFailureCount() {
    #expect(Backoff.failures(3, afterConnectionLasting: 0) == 3)
    #expect(Backoff.failures(3, afterConnectionLasting: 59.9) == 3)
}

@Test func aConnectionThatStayedUpAMinuteStartsTheBackoffOver() {
    #expect(Backoff.failures(3, afterConnectionLasting: 60) == 0)
    #expect(Backoff.failures(3, afterConnectionLasting: 3600) == 0)
}
