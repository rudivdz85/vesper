import Foundation
import Testing
@testable import VesperKit

@Test func theLinesAreTheOwnersExactCopy() {
    #expect(Acknowledgement.lines == ["On it.", "One moment.", "Let me check.", "Checking now.", "Give me a second.", "Let me look into that."])
}

@Test func aPickIsNeverTheLastLineAndReachesEveryLine() {
    var last: Int? = nil, seen = Set<Int>()
    for _ in 0..<600 {
        let i = Acknowledgement.pick(after: last)
        #expect(Acknowledgement.lines.indices.contains(i))
        #expect(i != last)
        seen.insert(i); last = i
    }
    #expect(seen.count == Acknowledgement.lines.count)
}

@Test func theWaitCountsFromTheKeyUp() {
    let up = ContinuousClock.now
    #expect(Acknowledgement.delay(keyUp: up, now: up) == .milliseconds(500))
    #expect(Acknowledgement.delay(keyUp: up, now: up + .milliseconds(200)) == .milliseconds(300))
    #expect(Acknowledgement.delay(keyUp: up, now: up + .milliseconds(900)) == .zero)
}

// Genesis may still be starting at login, so a failed recording is tried again, but a Mac without Genesis is not asked forever.
@Test func aFailedRecordingIsTriedAgainAFewTimesOnly() {
    let expected: [Duration?] = [.seconds(1), .seconds(2), .seconds(4), .seconds(8), .seconds(16), nil, nil]
    let delays = (0...6).map { Acknowledgement.retryDelay(afterFailures: $0) }
    #expect(delays == expected)
}
