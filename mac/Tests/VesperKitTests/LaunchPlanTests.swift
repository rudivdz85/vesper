import Foundation
import Testing
@testable import VesperKit

private let resources = URL(fileURLWithPath: "/Apps/Vesper.app/Contents/Resources")
private let core = "/Apps/Vesper.app/Contents/Resources/vesper-core"
private let ui = "/Apps/Vesper.app/Contents/Resources/ui"
private let drizzle = "/Apps/Vesper.app/Contents/Resources/drizzle"

/// `present` is exactly the set of paths that exist; every other path does not.
private func plan(resources: URL? = resources, env: [String: String] = [:], record: [String: String] = [:], present: Set<String>) -> LaunchPlan? {
    LaunchPlan.resolve(resources: resources, env: env, record: record, fileExists: { present.contains($0) })
}

@Test func aBundledCoreIsStartedWithTheResourcesBesideIt() {
    let p = plan(present: [core, ui, drizzle])
    #expect(p?.command == [core])
    #expect(p?.workingDirectory == nil)
    #expect(p?.uiDir == ui)
    #expect(p?.migrationsDir == drizzle)
}

@Test func aBundledCoreWinsOverARepoInTheEnvironment() {
    let p = plan(env: ["VESPER_REPO": "/r", "VESPER_BUN": "/b"], record: ["repo": "/r2", "bun": "/b2"], present: [core, ui, drizzle])
    #expect(p?.command == [core])
}

@Test func aCoreWithoutItsInterfaceOrMigrationsCannotStartEvenWithARepoSet() {
    let env = ["VESPER_REPO": "/r", "VESPER_BUN": "/b"]
    #expect(plan(env: env, present: [core, drizzle]) == nil)
    #expect(plan(env: env, present: [core, ui]) == nil)
    #expect(plan(env: env, present: [core]) == nil)
}

@Test func theInterfaceAndMigrationsAloneAreNotACore() {
    #expect(plan(present: [ui, drizzle]) == nil)
}

@Test func withoutAResourcesFolderTheRepoIsUsed() {
    let p = plan(resources: nil, env: ["VESPER_REPO": "/r", "VESPER_BUN": "/b"], present: [core, ui, drizzle])
    #expect(p?.command == ["/b", "run", "src/main.ts"])
}

@Test func withoutABundledCoreTheRepoFromTheEnvironmentIsUsed() {
    let p = plan(env: ["VESPER_REPO": "/r", "VESPER_BUN": "/b"], record: ["repo": "/r2", "bun": "/b2"], present: [])
    #expect(p?.command == ["/b", "run", "src/main.ts"])
    #expect(p?.workingDirectory == URL(fileURLWithPath: "/r/core"))
    #expect(p?.uiDir == "/r/ui/dist")
    #expect(p?.migrationsDir == "/r/core/drizzle")
}

@Test func withoutABundledCoreTheLaunchRecordIsUsed() {
    let p = plan(record: ["repo": "/r2", "bun": "/b2"], present: [])
    #expect(p?.command == ["/b2", "run", "src/main.ts"])
    #expect(p?.migrationsDir == "/r2/core/drizzle")
}

@Test func theRepoAndBunMayComeFromDifferentPlaces() {
    #expect(plan(env: ["VESPER_REPO": "/r"], record: ["bun": "/b2"], present: [])?.command == ["/b2", "run", "src/main.ts"])
    #expect(plan(env: ["VESPER_BUN": "/b"], record: ["repo": "/r2"], present: [])?.workingDirectory == URL(fileURLWithPath: "/r2/core"))
}

@Test func withNeitherABundledCoreNorBothRepoAndBunThereIsNoPlan() {
    #expect(plan(present: []) == nil)
    #expect(plan(env: ["VESPER_REPO": "/r"], present: []) == nil)
    #expect(plan(env: ["VESPER_BUN": "/b"], present: []) == nil)
}
