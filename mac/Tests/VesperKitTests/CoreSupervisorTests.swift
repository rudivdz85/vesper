import Foundation
import Testing
@testable import VesperKit

private let config = BootConfig(port: 1, token: "t", dataDir: "/d", uiDir: "/u", migrationsDir: "/m", secrets: [:])

/// The exit statuses `onExit` reported.
private final class Seen: @unchecked Sendable {
    let lock = NSLock(); var statuses: [Int32] = []
    func add(_ s: Int32) { lock.lock(); statuses.append(s); lock.unlock() }
}

@Test func reportsAnExitThatStopDidNotCause() async throws {
    let seen = Seen()
    let s = CoreSupervisor(command: ["/usr/bin/false"], workingDirectory: nil, config: config)
    s.onExit = { seen.add($0) }
    s.start()
    try await Task.sleep(for: .seconds(1))
    #expect(seen.statuses == [1])
}

@Test func stopClosesTheChildsInputAndIsNotReportedAsAnExit() async throws {
    let seen = Seen()
    // cat exits when its standard input closes, which is how the real core is told to stop.
    let s = CoreSupervisor(command: ["/bin/cat"], workingDirectory: nil, config: config)
    s.onExit = { seen.add($0) }
    s.start()
    s.stop()
    try await Task.sleep(for: .milliseconds(300))
    #expect(seen.statuses.isEmpty)
}

@Test func aMissingProgramIsReportedAsAnExit() {
    let seen = Seen()
    let s = CoreSupervisor(command: ["/nonexistent/core"], workingDirectory: nil, config: config)
    s.onExit = { seen.add($0) }
    s.start()
    #expect(seen.statuses == [-1])
}

@Test func theChildKeepsOnlyHomeAndTmpdir() {
    // A pure function, so the test never mutates the process environment other tests read.
    #expect(CoreSupervisor.childEnvironment(["HOME": "/h", "TMPDIR": "/t", "PATH": "/bin", "LANG": "en_US.UTF-8"]) == ["HOME": "/h", "TMPDIR": "/t"])
    #expect(CoreSupervisor.childEnvironment([:]) == [:])
}

@Test func theChildDoesNotInheritNamesThatCouldRedirectTheApiKeyOrSwitchOffChecks() {
    let dangerous = ["VESPER_BOOT": "{}", "ANTHROPIC_BASE_URL": "http://x", "ANTHROPIC_API_KEY": "k", "HTTPS_PROXY": "http://x", "https_proxy": "http://x",
                     "ALL_PROXY": "http://x", "NODE_TLS_REJECT_UNAUTHORIZED": "0", "NODE_EXTRA_CA_CERTS": "/x.pem", "NODE_OPTIONS": "--x",
                     "SSL_CERT_FILE": "/x.pem", "BUN_CONFIG_VERBOSE_FETCH": "curl", "DYLD_INSERT_LIBRARIES": "/x.dylib"]
    #expect(CoreSupervisor.childEnvironment(dangerous.merging(["HOME": "/h"]) { a, _ in a }) == ["HOME": "/h"])
}

@Test func aConfigLineThatCannotBeWrittenEndsTheChild() async throws {
    signal(SIGPIPE, SIG_IGN) // as the app does: a closed pipe is an error, not a signal
    let seen = Seen()
    // Bigger than a pipe buffer, so the write is still waiting when the child closes its input.
    let big = BootConfig(port: 1, token: "t", dataDir: "/d", uiDir: "/u", migrationsDir: "/m", secrets: ["anthropic": String(repeating: "k", count: 1 << 20)])
    let s = CoreSupervisor(command: ["/bin/sh", "-c", "exec 0<&-; sleep 10"], workingDirectory: nil, config: big)
    s.onExit = { seen.add($0) }
    s.start()
    try await Task.sleep(for: .seconds(1))
    #expect(seen.statuses == [SIGTERM])
}

/// The lines `onLogLine` was given.
private final class Lines: @unchecked Sendable {
    let lock = NSLock(); var all: [String] = []
    func add(_ s: String) { lock.lock(); all.append(s); lock.unlock() }
}

@Test func passesOnOnlyTheCoresOwnLogLines() async throws {
    let lines = Lines()
    // Anything without the prefix (a crash trace, a library's output) could quote mail, so it never reaches the system log.
    let s = CoreSupervisor(command: ["/bin/sh", "-c", "echo 'vesper-core: one'; echo 'a stack trace'; echo 'vesper-core: two' >&2"], workingDirectory: nil, config: config)
    s.onLogLine = { lines.add($0) }
    s.start()
    // Other tests run alongside, so the reader may start late: wait for the lines, up to five seconds.
    for _ in 0..<50 where lines.all.count < 2 { try await Task.sleep(for: .milliseconds(100)) }
    try await Task.sleep(for: .milliseconds(200)) // room for a wrongly passed third line to show up
    #expect(lines.all == ["vesper-core: one", "vesper-core: two"])
}

@Test func linesAreSplitAcrossChunksAndAPartialLineWaits() {
    var s = LineSplitter()
    #expect(s.add(Data("vesper-core: o".utf8)).isEmpty)
    #expect(s.add(Data("ne\nx\nvesper".utf8)) == ["vesper-core: one", "x"])
    #expect(s.add(Data("-core: two\n".utf8)) == ["vesper-core: two"])
}
