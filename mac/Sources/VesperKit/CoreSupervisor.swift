import Foundation

/// Runs the core as a child process. The config line goes to its standard input and the pipe stays
/// open: closing it is how the core is told to stop (and how it learns the app died).
public final class CoreSupervisor: @unchecked Sendable {
    private let command: [String]
    private let workingDirectory: URL?
    private let config: BootConfig
    private let process = Process()
    private let stdin = Pipe()
    private let exited = DispatchSemaphore(value: 0)
    private let lock = NSLock()
    private var stopping = false
    private var splitter = LineSplitter()

    /// Called with the exit status when the child ends for any reason other than `stop()`.
    public var onExit: (@Sendable (Int32) -> Void)?
    /// Called with each line the core wrote on purpose (prefixed `vesper-core: `, numbers and fixed words only).
    /// Its other output can quote mail (a crash trace), so it only goes to stderr, as before. Set before `start()`.
    public var onLogLine: (@Sendable (String) -> Void)?

    public init(command: [String], workingDirectory: URL?, config: BootConfig) {
        self.command = command; self.workingDirectory = workingDirectory; self.config = config
    }

    public func start() {
        process.executableURL = URL(fileURLWithPath: command[0])
        process.arguments = Array(command.dropFirst())
        process.currentDirectoryURL = workingDirectory
        process.environment = Self.childEnvironment(ProcessInfo.processInfo.environment)
        process.standardInput = stdin
        let output = Pipe()
        process.standardOutput = output
        process.standardError = output
        // Handed over as it arrives: the core never closes its output, so a reader that waits for a full buffer would hold lines back.
        output.fileHandleForReading.readabilityHandler = { [self] h in
            let data = h.availableData
            guard !data.isEmpty else { h.readabilityHandler = nil; return } // the child closed its output
            try? FileHandle.standardError.write(contentsOf: data) // a closed stderr must not take the app down
            lock.lock(); let lines = splitter.add(data); lock.unlock()
            for line in lines where line.hasPrefix("vesper-core: ") { onLogLine?(line) }
        }
        process.terminationHandler = { [self] p in
            exited.signal()
            lock.lock(); let wasStopped = stopping; lock.unlock()
            if !wasStopped { onExit?(p.terminationStatus) }
        }
        do { try process.run() } catch {
            output.fileHandleForReading.readabilityHandler = nil // no child will close it, and the handler holds `self`
            // Never print `error`: it could quote the config line.
            FileHandle.standardError.write(Data("vesper: the core did not start\n".utf8))
            onExit?(-1)
            return
        }
        do { try stdin.fileHandleForWriting.write(contentsOf: config.line()) } catch {
            // Never print `error`. A core without its config is no use: end it and let the restart loop take over.
            FileHandle.standardError.write(Data("vesper: could not hand the config to the core\n".utf8))
            process.terminate()
        }
    }

    /// The core gets a small fixed environment, not the app's: its config arrives on standard input, and
    /// variables such as `ANTHROPIC_BASE_URL`, `HTTPS_PROXY`, `NODE_EXTRA_CA_CERTS`, `NODE_TLS_REJECT_UNAUTHORIZED`,
    /// `NODE_OPTIONS` or `BUN_*` could send the API key and masked mail elsewhere or switch off certificate checks.
    /// `HOME` is where Bun and the system look for the user's folders; `TMPDIR` is the per-user temporary folder
    /// (SQLite and Bun's own temporary files). Nothing else was needed to start the compiled or the development core.
    static let childEnvironmentNames: Set<String> = ["HOME", "TMPDIR"]

    static func childEnvironment(_ env: [String: String]) -> [String: String] {
        env.filter { childEnvironmentNames.contains($0.key) }
    }

    public func stop() {
        lock.lock(); stopping = true; lock.unlock()
        try? stdin.fileHandleForWriting.close()
        guard process.isRunning else { return }
        if exited.wait(timeout: .now() + 2) == .timedOut {
            process.terminate()
            _ = exited.wait(timeout: .now() + 2)
        }
    }
}

/// Cuts a byte stream into lines; a partial line waits for the rest.
struct LineSplitter {
    private var pending = Data()

    mutating func add(_ data: Data) -> [String] {
        pending.append(data)
        var lines: [String] = []
        while let end = pending.firstIndex(of: 0x0A) {
            lines.append(String(decoding: pending[pending.startIndex..<end], as: UTF8.self))
            pending.removeSubrange(pending.startIndex...end)
        }
        return lines
    }
}
