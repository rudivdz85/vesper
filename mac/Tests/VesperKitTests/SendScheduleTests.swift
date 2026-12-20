import Testing
@testable import VesperKit

@Test func afterASuccessTheNextSendIsFifteenMinutesAway() {
    #expect(SendSchedule.nextDelay(afterFailures: 0) == 900)
}

@Test func afterFailuresTheNextSendFollowsTheBackoff() {
    #expect((1...7).map(SendSchedule.nextDelay(afterFailures:)) == [1, 2, 4, 8, 16, 30, 30])
}
