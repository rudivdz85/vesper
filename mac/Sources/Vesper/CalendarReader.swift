import EventKit
import Foundation
import VesperKit

/// Sends the next seven days of the Mac's calendar to the core. Only an id, the title, start, end, the calendar's name
/// and the all-day flag leave EventKit: never notes, attendees, organiser, location or links. Attendee status is read here, locally,
/// only to answer `busyNow()` with a yes or no. Nothing from an event is logged.
@MainActor
final class CalendarReader {
    private let store = EKEventStore()
    private let token: String
    private let session = URLSession(configuration: .ephemeral) // nothing cached, nothing on disk
    private var granted = false
    private var timer: Task<Void, Never>?
    private var observer: NSObjectProtocol?
    private var failures = 0 // sends that failed in a row

    init(token: String) { self.token = token }

    func start() async {
        guard (try? await store.requestFullAccessToEvents()) == true else {
            logLine("calendar access was not granted, nothing is read or sent")
            return
        }
        granted = true
        observer = NotificationCenter.default.addObserver(forName: .EKEventStoreChanged, object: store, queue: .main) { [weak self] _ in
            // Several changes close together become one send.
            MainActor.assumeIsolated { self?.schedule(after: 2) }
        }
        schedule(after: 0)
    }

    /// Called when the event stream connects: the core is up then, so a send that failed while it started goes now.
    func sendNow() { schedule(after: 0) }

    /// Whether a calendar event is happening now, for the speaker. Nil unless access is granted now: it never asks for it itself.
    /// The 24 h look-back finds a timed event that began earlier and is still running.
    func busyNow() -> Bool? {
        guard granted, EKEventStore.authorizationStatus(for: .event) == .fullAccess else { return nil } // withdrawn since launch: unknown, never "not busy"
        let now = Date()
        let events = store.events(matching: store.predicateForEvents(withStart: now.addingTimeInterval(-86_400), end: now.addingTimeInterval(60), calendars: nil)).map {
            BusyEventInput(start: $0.startDate, end: $0.endDate, allDay: $0.isAllDay, free: $0.availability == .free,
                           declined: $0.attendees?.first { $0.isCurrentUser }?.participantStatus == .declined)
        }
        return CalendarBusy.isBusy(events, at: now)
    }

    /// One pending send at a time: a new request replaces the one waiting.
    private func schedule(after delay: TimeInterval) {
        guard granted else { return }
        timer?.cancel()
        timer = Task {
            try? await Task.sleep(for: .seconds(delay))
            if !Task.isCancelled { await send() }
        }
    }

    private func send() async {
        let start = Calendar.current.startOfDay(for: Date())
        guard let end = Calendar.current.date(byAdding: .day, value: 7, to: start) else { return }
        let read = store.events(matching: store.predicateForEvents(withStart: start, end: end, calendars: nil)).map {
            CalendarEventInput(identifier: $0.eventIdentifier ?? $0.calendarItemIdentifier, occurrence: ($0.occurrenceDate as Date?) ?? $0.startDate,
                               title: $0.title ?? "", start: $0.startDate, end: $0.endDate, calendar: $0.calendar?.title ?? "", allDay: $0.isAllDay)
        }
        let events = CalendarPayload.unique(read)
        if events.count < read.count { logLine("some calendar events shared an id, each was sent once") }
        guard let body = try? CalendarPayload.make(events) else { logLine("could not build the calendar body"); return }
        var request = URLRequest(url: URL(string: Bridge.base + "/api/calendar")!)
        request.httpMethod = "PUT"
        request.httpBody = body
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        var ok = false
        do {
            let (_, response) = try await session.data(for: request)
            let status = (response as? HTTPURLResponse)?.statusCode ?? 0
            if status == 200 { ok = true } else { logLine("sending the calendar failed", status: status) }
        } catch {
            if Task.isCancelled { return } // a newer send replaced this one
            logLine("sending the calendar failed (the core could not be reached)")
        }
        failures = ok ? 0 : failures + 1
        schedule(after: SendSchedule.nextDelay(afterFailures: failures))
    }
}
