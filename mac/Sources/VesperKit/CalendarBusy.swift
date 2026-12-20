import Foundation

public struct BusyEventInput: Equatable, Sendable {
    public var start: Date, end: Date, allDay: Bool, free: Bool, declined: Bool
    public init(start: Date, end: Date, allDay: Bool, free: Bool, declined: Bool) {
        self.start = start; self.end = end; self.allDay = allDay; self.free = free; self.declined = declined
    }
}

public enum CalendarBusy {
    /// Whether a timed event that counts is happening now: started at or before `now`, ends after it, not free, not declined.
    public static func isBusy(_ events: [BusyEventInput], at now: Date) -> Bool {
        events.contains { !$0.allDay && !$0.free && !$0.declined && $0.start <= now && $0.end > now }
    }
}
