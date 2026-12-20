import Foundation

/// What the status item shows. Only `iconState` is read from the view; nothing else is kept.
public enum IconState: Equatable, Sendable {
    case idle, needsYou, sourceFailing

    /// The answer to a request for the view. No answer, or one that is not a 200, means the core cannot be read,
    /// so the icon says a source is failing rather than looking calm.
    public init(viewResponse data: Data?, statusCode: Int?) {
        guard let data, statusCode == 200 else { self = .sourceFailing; return }
        self.init(viewJSON: data)
    }

    /// Anything unreadable, unknown or missing means nothing needs you.
    public init(viewJSON: Data) {
        let state = (try? JSONSerialization.jsonObject(with: viewJSON) as? [String: Any])?["iconState"] as? String
        self = switch state {
        case "needs_you": .needsYou
        case "source_failing": .sourceFailing
        default: .idle
        }
    }
}
