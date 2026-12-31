import Foundation

/**
 * Tells the server what was done here, in the order it was done, and then keeps
 * the phone's copy of the library as the server has it, from the change feed. Can
 * stop anywhere and go on.
 */
public actor Sync {
    let api: Api, org: String, store: Store
    private var running: Task<Void, Error>?
    public init(_ api: Api, org: String, store: Store) { self.api = api; self.org = org; self.store = store }

    /** Whoever comes second waits for the first. */
    public func run() async throws {
        if let running { return try await running.value }
        let t = Task {
            defer { running = nil }
            try await tell(); try await read(); try await readAlbums()
            // The photos are there without it, and the next time it goes on.
            try? await learn()
        }
        running = t
        try await t.value
    }

    private func tell() async throws {
        while let p = store.waiting().first {
            store.trying(p.n)
            do {
                switch p.what {
                case .favourite: _ = try await api.update(org, p.ids, ["favourite": p.value == "1"])
                case .visibility: _ = try await api.update(org, p.ids, ["visibility": p.value ?? "timeline"])
                case .description: _ = try await api.update(org, p.ids, ["description": p.value.flatMap { $0.isEmpty ? nil : $0 } ?? NSNull()])
                case .taken: _ = try await api.update(org, p.ids, ["takenAt": Iso.string(Date(timeIntervalSince1970: Double(p.value ?? "") ?? 0))])
                case .trash: _ = try await api.trash(org, p.ids)
                case .restore: _ = try await api.restore(org, p.ids)
                }
            } catch let e as ApiError where !e.passing && !e.signedOut {
                // Refused for good: a photo that was deleted for good elsewhere stays deleted. The feed says how it is.
            }
            store.told(p.n)
        }
    }

    private func read() async throws {
        if store.word("cursor") == nil { try await readAll() }
        while true {
            let page = try await api.changes(org, since: store.word("cursor") ?? "now")
            if page.reset ?? false { try await readAll(); continue }
            var keep = [Asset]()
            for c in page.changes where c.kind == "asset" {
                if c.op == "delete" { if let id = c.id { store.keep(assets: keep, changed: true); keep = []; store.drop(id) } } else if let a = c.asset?.asset {
                    // One that this app cannot read stays as it was: that is no word of its being deleted.
                    if a.visibility == "hidden" { store.keep(assets: keep, changed: true); keep = []; store.drop(a.id) } else { keep.append(a) }
                }
            }
            if !keep.isEmpty { store.keep(assets: keep, changed: true) }
            if page.changes.contains(where: { $0.kind.hasPrefix("album") }) { store.word("albums", nil) }
            store.word("cursor", page.cursor)
            if !(page.more ?? false) { break }
        }
        store.word("read", String(Date().timeIntervalSince1970))
    }

    /** The cursor is taken first: what changes while this reads is in the feed after it. Goes on from the page it was stopped at. */
    private func readAll() async throws {
        var start = store.word("reading")
        if start == nil {
            start = try await api.changes(org, since: "now").cursor
            store.forgetLibrary()
            store.word("reading", start)
        }
        for l in try await api.setup(org).libraries {
            var at = store.word("page:\(l.id)") ?? ""
            while at != "done" {
                let page = try await api.search(org, library: l.id, ["visibility": "timeline"], cursor: at.isEmpty ? nil : at)
                store.keep(assets: page.data.all)
                at = page.meta?.cursor ?? "done"
                store.word("page:\(l.id)", at)
            }
        }
        try await archived()
        try await findUnknown()
        for l in try await api.setup(org).libraries { store.word("page:\(l.id)", nil) }
        store.word("cursor", start)
        store.word("reading", nil)
    }
    private func archived() async throws {
        var at: String?
        // The locked ones are given to their owner only.
        for v in ["archive", "locked"] { repeat { let p = try await api.search(org, library: nil, ["visibility": v], cursor: at); store.keep(assets: p.data.all); at = p.meta?.cursor } while at != nil }
    }
    /** What the phone sent and is not there may be in the trash; what the server does not know was deleted. */
    private func findUnknown() async throws {
        if store.unknown().isEmpty { return }
        var at: String?
        repeat { let p = try await api.trashed(org, cursor: at); store.keep(assets: p.data.all); at = p.meta?.cursor } while at != nil
        let left = store.unknown()
        var n = 0
        while n < left.count {
            let some = Array(left[n ..< min(n + 500, left.count)])
            n += 500
            let known = try await api.known(org, some)
            for id in some where !known.contains(id) { store.drop(id) }
        }
    }

    /** For the search on the phone. A library that was read before this was there is asked about as well, by itself; it goes on where it was stopped. */
    private func learn() async throws {
        var last = [String]()
        while case let ids = store.toAsk(500), !ids.isEmpty, ids != last {
            last = ids
            let said = try await api.about(org, ids)
            store.learn(Dictionary(ids.map { ($0, said[$0]) }, uniquingKeysWith: { a, _ in a }))
        }
    }

    private func readAlbums() async throws {
        if store.word("albums") == "read" { return }
        var all = [(AlbumRow, [String]?)]()
        for a in try await api.albums(org) {
            var photos = [String](), at: String?
            repeat { let p = try await api.albumAssets(org, a.id, cursor: at); store.keep(assets: p.data.all); photos += p.data.all.map(\.id); at = p.meta?.cursor } while at != nil
            all.append((AlbumRow(id: a.id, title: a.name, source: .library, count: photos.count, cover: a.coverAssetId ?? photos.first, shared: a.shared ?? false, role: a.role), photos))
        }
        store.albums(.library, all)
        store.word("albums", "read")
    }
}
