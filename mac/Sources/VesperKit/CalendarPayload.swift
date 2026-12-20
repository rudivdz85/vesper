import Foundation

/// The only fields of a calendar event that ever leave the app.
public struct CalendarEventInput: Sendable {
    public var id, title, calendar: String
    public var start, end: Date
    public var allDay: Bool

    public init(id: String, title: String, calendar: String, start: Date, end: Date, allDay: Bool) {
        self.id = id; self.title = title; self.calendar = calendar; self.start = start; self.end = end; self.allDay = allDay
    }

    /// EventKit gives every occurrence of a repeating event the same identifier, so the occurrence's original date joins it:
    /// one id per occurrence. The start would not do: it changes when one occurrence is moved, possibly onto another's.
    public init(identifier: String, occurrence: Date, title: String, start: Date, end: Date, calendar: String, allDay: Bool) {
        self.init(id: "\(identifier)@\(Int(occurrence.timeIntervalSince1970))", title: title, calendar: calendar, start: start, end: end, allDay: allDay)
    }
}

/// Holds event titles: never printed.
extension CalendarEventInput: CustomStringConvertible, CustomDebugStringConvertible, CustomReflectable {
    public var description: String { "CalendarEventInput(<hidden>)" }
    public var debugDescription: String { description }
    public var customMirror: Mirror { Mirror(self, children: []) }
}

public enum CalendarPayload {
    private struct Wire: Encodable {
        var id, title: String
        var startsAt, endsAt: Date
        var calendar: String
        var allDay: Bool
    }

    /// The core refuses a body with a repeated id, so a repeat is kept once (the first).
    public static func unique(_ events: [CalendarEventInput]) -> [CalendarEventInput] {
        var seen = Set<String>()
        return events.filter { seen.insert($0.id).inserted }
    }

    /// `{ "events": [...] }` with dates as ISO 8601 in UTC (`2026-12-15T08:00:00Z`), which the core's route accepts.
    public static func make(_ events: [CalendarEventInput]) throws -> Data {
        let wire = unique(events)
            .map { Wire(id: $0.id, title: $0.title, startsAt: $0.start, endsAt: $0.end, calendar: $0.calendar, allDay: $0.allDay) }
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .iso8601
        return try encoder.encode(["events": wire])
    }
}
