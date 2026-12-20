import Foundation

/// How to start the core and where it finds the interface and the migrations.
public struct LaunchPlan: Equatable, Sendable {
    public var command: [String]; public var workingDirectory: URL?; public var uiDir: String; public var migrationsDir: String

    /// A `vesper-core` in Resources wins (the release bundle); it needs `ui` and `drizzle` beside it, and a bundle
    /// missing either cannot start (nil) rather than start a core that fails to migrate. Otherwise the repository
    /// and `bun` from the environment, then from the record `bundle.sh` leaves in a development bundle. Nil when neither exists.
    public static func resolve(resources: URL?, env: [String: String], record: [String: String], fileExists: (String) -> Bool) -> LaunchPlan? {
        if let resources, fileExists(resources.appendingPathComponent("vesper-core").path) {
            let ui = resources.appendingPathComponent("ui").path, drizzle = resources.appendingPathComponent("drizzle").path
            guard fileExists(ui), fileExists(drizzle) else { return nil }
            return LaunchPlan(command: [resources.appendingPathComponent("vesper-core").path], workingDirectory: nil, uiDir: ui, migrationsDir: drizzle)
        }
        guard let repoPath = env["VESPER_REPO"] ?? record["repo"], let bun = env["VESPER_BUN"] ?? record["bun"] else { return nil }
        let repo = URL(fileURLWithPath: repoPath)
        return LaunchPlan(command: [bun, "run", "src/main.ts"], workingDirectory: repo.appendingPathComponent("core"),
                          uiDir: repo.appendingPathComponent("ui/dist").path, migrationsDir: repo.appendingPathComponent("core/drizzle").path)
    }
}
