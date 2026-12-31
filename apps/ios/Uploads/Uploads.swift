import Engine
import ExtensionFoundation
import Photos
import UniformTypeIdentifiers

/**
 * The phone's own background upload (iOS 26.1). The system starts this when it
 * thinks the time is right, app open or not, and sends the files itself: here is
 * only said which, and where to. It needs the whole library, and a real phone.
 *
 * Only so many may wait at once, so the list is filled again each time. A file
 * that is too large for one request is left to the app (App/Backup.swift).
 */
@main
final class Uploads: PHBackgroundResourceUploadExtension {
    /** What the server takes in one request, with some room. */
    private static let most: Int64 = 90 << 20
    private var stopped = false
    required init() {}

    func notifyTermination() { stopped = true }

    func process() -> PHBackgroundResourceUploadProcessingResult {
        guard Shared.settings.bool(forKey: "backup"), let a = Account.current, a.hasStorage, let library = a.library, let store = try? Shared.store() else { return .completed }
        guard let session = Session(a.server, net: WebNet(), keep: Keychain.shared), let token = wait({ try await session.token(refused: nil) }) ?? nil else { return .failure }
        func to(_ r: PHAssetResource, _ taken: Date) -> URLRequest {
            var q = URLRequest(url: URL(string: a.server + Uploader.path(org: a.org, library: library))!)
            q.httpMethod = "POST"
            let type = UTType(r.uniformTypeIdentifier)?.preferredMIMEType ?? "application/octet-stream"
            for (k, v) in Uploader.headers(name: r.originalFilename, type: type, taken: taken, device: Account.device, deviceAssetId: r.assetLocalIdentifier, folder: nil) { q.setValue(v, forHTTPHeaderField: k) }
            // iOS sends these as resumable uploads, and the server wants to know the size before it takes one.
            if let n = (r.value(forKey: "fileSize") as? NSNumber)?.int64Value, n > 0 { q.setValue(String(n), forHTTPHeaderField: "upload-length") }
            q.setValue("Bearer \(token)", forHTTPHeaderField: "authorization")
            q.allowsExpensiveNetworkAccess = !Shared.settings.bool(forKey: "wifiOnly")
            q.allowsConstrainedNetworkAccess = q.allowsExpensiveNetworkAccess
            return q
        }
        do {
            // Once more with a new session: the one it had may have been over.
            var again = Set<String>()
            let retry = PHAssetResourceUploadJob.fetchJobs(action: .retry, options: nil)
            if retry.count > 0 {
                try PHPhotoLibrary.shared().performChangesAndWait {
                    retry.enumerateObjects { j, _, _ in again.insert(j.localIdentifier); PHAssetResourceUploadJobChangeRequest(for: j)?.retry(destination: to(j.resource, Self.taken(j.resource))) }
                }
            }
            var over = [String]()
            let done = PHAssetResourceUploadJob.fetchJobs(action: .acknowledge, options: nil)
            if done.count > 0 {
                try PHPhotoLibrary.shared().performChangesAndWait {
                    done.enumerateObjects { j, _, _ in if again.contains(j.localIdentifier) { return }; over.append(j.resource.assetLocalIdentifier); PHAssetResourceUploadJobChangeRequest(for: j)?.acknowledge() }
                }
            }
            // Whether it got there is the server's to say: the app asks it by checksum. Nothing is called safe here.
            store.handed(over, until: .distantPast)

            var sent = 0
            while !stopped {
                let due = store.due(limit: 20)
                if due.isEmpty { return .completed }
                var jobs = [(String, PHAssetResource, Date)](), large = [String]()
                PHAsset.fetchAssets(withLocalIdentifiers: due.map(\.id), options: nil).enumerateObjects { x, _, _ in
                    guard let r = PHAssetResource.assetResources(for: x).first(where: { $0.type == .photo || $0.type == .video }), (store.details(x.localIdentifier)?.size ?? 0) < Self.most else { large.append(x.localIdentifier); return }
                    jobs.append((x.localIdentifier, r, x.creationDate ?? Date()))
                }
                store.handed(large, until: Date().addingTimeInterval(3600))
                if jobs.isEmpty { return .completed }
                try PHPhotoLibrary.shared().performChangesAndWait { for (_, r, t) in jobs { PHAssetResourceUploadJobChangeRequest.createJob(destination: to(r, t), resource: r) } }
                store.handed(jobs.map(\.0), until: Date().addingTimeInterval(86_400))
                sent += jobs.count
                if sent >= PHAssetResourceUploadJob.jobLimit { return .processing }
            }
            return .processing
        } catch let e as PHPhotosError where e.code == .limitExceeded { return .processing } catch { return .failure }
    }
    private static func taken(_ r: PHAssetResource) -> Date { PHAsset.fetchAssets(withLocalIdentifiers: [r.assetLocalIdentifier], options: nil).firstObject?.creationDate ?? Date() }

    /** The system asks and wants its answer before this ends. */
    private func wait<T: Sendable>(_ f: @escaping @Sendable () async throws -> T) -> T? {
        let s = DispatchSemaphore(value: 0)
        nonisolated(unsafe) var out: T?
        Task.detached { out = try? await f(); s.signal() }
        return s.wait(timeout: .now() + 25) == .success ? out : nil
    }
}
