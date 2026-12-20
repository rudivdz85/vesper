import Testing
@testable import VesperKit

@Test func keepsTheLastSamplesOldestFirst() {
    var ring = SampleRing(capacity: 4)
    ring.append([1, 2, 3])
    #expect(ring.samples == [1, 2, 3])
    ring.append([4, 5])
    #expect(ring.samples == [2, 3, 4, 5])
}

@Test func aChunkLongerThanTheRingKeepsItsTail() {
    var ring = SampleRing(capacity: 3)
    ring.append([1, 2, 3, 4, 5])
    #expect(ring.samples == [3, 4, 5])
}
