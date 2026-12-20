import Foundation
import Testing
@testable import VesperKit

private let start = Date(timeIntervalSince1970: 1_797_321_600) // 2026-12-15T08:00:00Z
private func sample(id: String = "a1", start: Date = start) -> CalendarEventInput {
    CalendarEventInput(id: id, title: "Ops call", calendar: "Work", start: start, end: start.addingTimeInterval(3600), allDay: false)
}
private func events(_ data: Data) throws -> [[String: Any]] {
    try (JSONSerialization.jsonObject(with: data) as! [String: [[String: Any]]])["events"]!
}

@Test func calendarShape() throws {
    let json = try JSONSerialization.jsonObject(with: CalendarPayload.make([sample()])) as! [String: [[String: Any]]]
    #expect(Set(json["events"]![0].keys) == ["id", "title", "startsAt", "endsAt", "calendar", "allDay"])
}

@Test func datesAreISO8601WithAnExplicitOffset() throws {
    let e = try events(CalendarPayload.make([sample()]))[0]
    #expect(e["startsAt"] as? String == "2026-12-15T08:00:00Z")
    #expect(e["endsAt"] as? String == "2026-12-15T09:00:00Z")
    #expect(e["allDay"] as? Bool == false)
}

@Test func occurrencesOfARepeatingEventGetDifferentIds() throws {
    func occurrence(_ day: Int) -> CalendarEventInput {
        CalendarEventInput(identifier: "same-series", occurrence: start.addingTimeInterval(Double(day) * 86_400), title: "Ops call", start: start.addingTimeInterval(Double(day) * 86_400), end: start.addingTimeInterval(Double(day) * 86_400 + 3600), calendar: "Work", allDay: false)
    }
    let ids = try events(CalendarPayload.make([occurrence(0), occurrence(1)])).map { $0["id"] as! String }
    #expect(Set(ids).count == 2)
    #expect(occurrence(0).id == occurrence(0).id) // the same occurrence keeps its id between reads
}

@Test func aRepeatedIdIsSentOnce() throws {
    #expect(try events(CalendarPayload.make([sample(), sample()])).count == 1)
}

@Test func aMovedOccurrenceKeepsItsIdAndNeverTakesAnotherOnes() {
    let day2 = start.addingTimeInterval(86_400)
    func event(occurrence: Date, start: Date) -> CalendarEventInput {
        CalendarEventInput(identifier: "same-series", occurrence: occurrence, title: "Ops call", start: start, end: start.addingTimeInterval(3600), calendar: "Work", allDay: false)
    }
    let moved = event(occurrence: day2, start: start) // day 2's occurrence moved onto day 1's start time
    #expect(moved.id != event(occurrence: start, start: start).id)
    #expect(moved.id == event(occurrence: day2, start: day2).id) // moving it does not change its id
}

@Test func uniqueKeepsTheFirstOfEachId() {
    #expect(CalendarPayload.unique([sample(id: "a"), sample(id: "b"), sample(id: "a")]).map(\.id) == ["a", "b"])
}
