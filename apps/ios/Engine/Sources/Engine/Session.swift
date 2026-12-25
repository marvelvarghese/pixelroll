import Foundation

/** What a phone holds. Without `renewal` it is a session of 30 days, from a server that knows no phones yet. */
public struct Held: Codable, Equatable, Sendable {
    public var token: String
    public var renewal: String?
    public var device: String?
    public var renewAt: Double
    public init(token: String, renewal: String? = nil, device: String? = nil, renewAt: Double = 0) { self.token = token; self.renewal = renewal; self.device = device; self.renewAt = renewAt }
    /** Of an hour. Counted on the phone's own clock, which may be wrong about the time of day. */
    public static let renewAfter = 50.0 * 60
    public init(_ s: SignedIn, now: Double = Date().timeIntervalSince1970) { self.init(token: s.token, renewal: s.renewalToken, device: s.deviceId, renewAt: now + Held.renewAfter) }
}

/** Where it is kept. `swap` does nothing, and says so, when `old` is not there any more: someone signed out meanwhile. */
public protocol Keep: Sendable {
    func read() -> Held?
    func swap(_ old: Held, _ new: Held) -> Bool
}

/**
 * Keeps a phone signed in. One renewal at a time: the server takes a second one
 * with a token that is over for a copy, and ends the phone. What comes back is
 * kept before it is used, so that a phone that dies in between has either the
 * old token, still good, or the new one.
 */
public actor Session: Tokens {
    private let api: Api
    private let keep: Keep
    private let now: @Sendable () -> Double
    private var renewing: Task<String?, Error>?

    public init?(_ server: String, net: Net, keep: Keep, now: @escaping @Sendable () -> Double = { Date().timeIntervalSince1970 }) {
        guard let api = Api(server, net: net, tokens: Fixed(nil)) else { return nil }
        self.api = api
        self.keep = keep
        self.now = now
    }

    private func fine(_ h: Held, _ refused: String?) -> Bool { h.renewal == nil || (h.token != refused && now() < h.renewAt) }

    public func token(refused: String?) async throws -> String? {
        // Whoever comes while it is being renewed waits for that, and finds the work done.
        while let r = renewing { _ = try? await r.value }
        guard let held = keep.read() else { return nil }
        if fine(held, refused) { return held.token }
        let t = Task {
            // Taken away here and not by who waits: whoever waits would find it still there, and wait for it for ever.
            defer { renewing = nil }
            return try await renew(held, refused)
        }
        renewing = t
        return try await t.value
    }

    private func renew(_ held: Held, _ refused: String?) async throws -> String? {
        let new: Held
        do {
            let t = try await api.renew(held.renewal!)
            new = Held(token: t.token, renewal: t.renewalToken, device: t.deviceId, renewAt: now() + Held.renewAfter)
        } catch {
            if let e = error as? ApiError, e.signedOut {
                // The phone was ended, or was silent for too long. Its requests are refused from now on, and it does not ask again.
                var over = held
                over.renewal = nil
                _ = keep.swap(held, over)
            } else if held.token == refused { throw error }
            // Renewed ahead of time: the one it has is good for some minutes yet.
            return held.token
        }
        return keep.swap(held, new) ? new.token : keep.read()?.token
    }
}
