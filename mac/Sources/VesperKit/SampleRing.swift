/// The last `capacity` audio samples, oldest first, in memory only: the 2 s before "Hey Vesper" for the voice check,
/// and the pre-roll a wake question starts with.
public struct SampleRing: Sendable {
    public let capacity: Int
    public private(set) var samples: [Float] = []

    public init(capacity: Int) { self.capacity = capacity }

    public mutating func append(_ new: [Float]) {
        samples.append(contentsOf: new)
        if samples.count > capacity { samples.removeFirst(samples.count - capacity) }
    }
}
