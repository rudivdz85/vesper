import Foundation
import Testing
@testable import VesperKit

private func at(_ s: String) -> Date {
    let f = DateFormatter()
    f.locale = Locale(identifier: "en_US_POSIX")
    f.dateFormat = "yyyy-MM-dd HH:mm"
    return f.date(from: s)!
}
private let now = at("2026-12-18 10:30")
private func event(_ from: String, _ to: String, allDay: Bool = false, free: Bool = false, declined: Bool = false) -> BusyEventInput {
    BusyEventInput(start: at("2026-12-18 \(from)"), end: at("2026-12-18 \(to)"), allDay: allDay, free: free, declined: declined)
}

@Test func timedEventNowIsBusy() {
    #expect(CalendarBusy.isBusy([event("10:00", "11:00")], at: now))
}

@Test func startIsInclusiveEndIsNot() {
    #expect(CalendarBusy.isBusy([event("10:30", "11:00")], at: now))
    #expect(!CalendarBusy.isBusy([event("10:00", "10:30")], at: now))
}

@Test func freeDeclinedAndAllDayDoNotCount() {
    #expect(!CalendarBusy.isBusy([event("10:00", "11:00", free: true)], at: now))
    #expect(!CalendarBusy.isBusy([event("10:00", "11:00", declined: true)], at: now))
    #expect(!CalendarBusy.isBusy([event("00:00", "23:59", allDay: true)], at: now))
}

@Test func noEventsIsNotBusy() {
    #expect(!CalendarBusy.isBusy([], at: now))
}

@Test func onlyEventsAroundNowCountAndOneBusyEventIsEnough() {
    #expect(!CalendarBusy.isBusy([event("09:00", "10:00"), event("11:00", "12:00")], at: now))
    #expect(CalendarBusy.isBusy([event("10:00", "11:00", free: true), event("10:15", "10:45")], at: now))
}
