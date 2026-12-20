import Foundation
import os
import VesperKit

/// The system log, so a line can be read with `log show` when the app was opened from Finder (stderr goes nowhere then).
private let systemLog = Logger(subsystem: "app.vesper.mac", category: "app")

/// Fixed sentences only. Never pass it a token, a title, notification text or anything read from a calendar.
func logLine(_ sentence: StaticString) {
    FileHandle.standardError.write(Data("vesper: \(sentence)\n".utf8))
    systemLog.notice("\(sentence.description, privacy: .public)")
}

/// One of `WakeRule.logLine`'s fixed sentences: the type lets nothing else through.
func logLine(_ refusal: WakeRefusal?) {
    let sentence = WakeRule.logLine(refusal)
    FileHandle.standardError.write(Data("vesper: \(sentence)\n".utf8))
    systemLog.notice("\(sentence, privacy: .public)")
}

/// A line the core wrote on purpose (`CoreSupervisor.onLogLine`): the core keeps those to numbers and fixed words.
func logCoreLine(_ line: String) {
    systemLog.notice("\(line, privacy: .public)")
}

/// A voice check's line with its score, the one number it may carry (spec 5.4); nil: the clip was too short to judge.
func logLine(_ sentence: StaticString, score: Float?) {
    let line = "\(sentence) (" + (score.map { String(format: "score %.2f", $0) } ?? "too short to judge") + ")"
    FileHandle.standardError.write(Data("vesper: \(line)\n".utf8))
    systemLog.notice("\(line, privacy: .public)")
}

/// Same, with one number (an HTTP status).
func logLine(_ sentence: StaticString, status: Int) {
    FileHandle.standardError.write(Data("vesper: \(sentence) (HTTP \(status))\n".utf8))
    systemLog.notice("\(sentence.description, privacy: .public) (HTTP \(status))")
}
