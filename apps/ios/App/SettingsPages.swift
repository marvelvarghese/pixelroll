import Engine
import PhotosUI
import SwiftUI

/** PixelRoll's servers. A release names its own when it is built; this one knows stage only. */
enum Servers {
    static let standard = Bundle.main.object(forInfoDictionaryKey: "PixelRollServer") as? String ?? ""
    private static let web = Bundle.main.object(forInfoDictionaryKey: "PixelRollWeb") as? String ?? ""
    /** A build for one's own phone that signs in to PixelRoll's test server. That one mails nobody a code but gives it to whoever asks, so no photo may go there: this build has no backup and frees no space. */
    static let trial: Bool = {
        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("-trial") { return true }
        #endif
        return Bundle.main.object(forInfoDictionaryKey: "PixelRollTrial") as? String == "YES"
    }()
    /** The web page of a server; another server's is not known to the app. */
    static func page(of server: String) -> String? { server == standard && !web.isEmpty ? web : nil }
}

/** What PixelRoll adds beyond a photos app, behind the account picture. */
struct SettingsPage: View {
    enum Page: Hashable { case backup, free, storage, addStorage, photos, notifications, appearance, libraries, plan, workspace, account, signIn, about }
    @State private var way: [Page]
    @State private var cleans = false
    @Environment(\.dismiss) private var dismiss
    private let m = Model.shared
    init(start: Page? = nil) { _way = State(initialValue: start.map { [$0] } ?? []) }

    var body: some View {
        NavigationStack(path: $way) {
            Paper("Settings") {
                if let a = m.account {
                    HStack(spacing: 14) {
                        Text(a.initial).mona(26, 700, most: 34).foregroundStyle(Color.onPetrol).frame(width: 62, height: 62).background(Color.petrol, in: .circle).accessibilityHidden(true)
                        VStack(alignment: .leading) { if let n = a.name { Text(n).mona(20, 700) }; Text(a.email).mona(15).foregroundStyle(Color.soft) }
                    }
                    .padding(.bottom, 20)
                    if m.signedOut { Rows { NavigationLink(value: Page.signIn) { Row(go: .alert, "Sign in again", more: "This phone was signed out. Your photos stay here.") } } }
                } else {
                    Rows { NavigationLink(value: Page.signIn) { Row(go: .person, "Sign in", more: "For backup, sharing and a second device") }.accessibilityIdentifier("settings.signin") }
                }
                // Under the website's names and in its order. Without an account those that need one lead to signing in.
                Rows {
                    needs(.backup, .up, "Backup", m.backup.line)
                    needs(.free, .free, "Free up space", m.counts.freeable > 0 ? Said.bytes(m.counts.freeableBytes) : nil)
                    Button { cleans = true } label: { Row(go: .bin, "Cleanup", more: "Copies, blurry photos and old screenshots") }.accessibilityIdentifier("settings.cleanup")
                    needs(.storage, .store, "Storage")
                }
                Rows { WebRow(.people, "People", "people"); WebRow(.down, "Import", "import") }
                Rows {
                    NavigationLink(value: Page.photos) { Row(go: .photo, "Photos", more: "Sort by, sections, app lock") }.accessibilityIdentifier("settings.photos")
                    needs(.notifications, .bell, "Notifications")
                    NavigationLink(value: Page.appearance) { Row(go: .half, "Appearance", m.settings.look.words) }
                }
                Rows {
                    needs(.libraries, .album, "Libraries")
                    WebRow(.copy, "Rules for copies", "storage/policies"); WebRow(.ai, "AI", "ai"); WebRow(.box, "Apps", "apps")
                    needs(.plan, .card, "Plan")
                    needs(.workspace, .gear, "Workspace")
                }
                Rows {
                    if m.account != nil { NavigationLink(value: Page.account) { Row(go: .person, "Account") }; WebRow(.safe, "Security activity", "/account/security") }
                    NavigationLink(value: Page.about) { Row(go: .info, "About") }
                }
            }
            .toolbar { ToolbarItem(placement: .topBarTrailing) { Button { dismiss() } label: { Image(uiImage: .sign(.close, 22)) }.accessibilityLabel("Close").accessibilityIdentifier("settings.close") } }
            .navigationDestination(for: Page.self) { p in
                switch p {
                case .backup: BackupPage { way.append(.addStorage) }
                case .free: FreePage()
                case .storage: StoragePage { way.append(.addStorage) }
                case .addStorage: if Servers.trial { Paper("Storage") { TrialNote() } } else { R2Page { way.removeAll { $0 == .addStorage }; if !way.contains(.backup) { way.append(.backup) } } }
                case .photos: PhotosSettings()
                case .notifications: NotificationsPage()
                case .appearance: AppearancePage()
                case .libraries: LibrariesPage()
                case .plan: PlanPage()
                case .workspace: WorkspacePage()
                case .account: AccountPage { way = [] }
                case .signIn: SignInPage { way = m.account?.hasStorage == true || Servers.trial ? [] : [.addStorage] }
                case .about: AboutPage()
                }
            }
        }
        .tint(.petrol)
        .fullScreenCover(isPresented: $cleans) { CleanupPage() }
    }
    private func needs(_ to: Page, _ icon: Sign, _ title: String, _ said: String? = nil) -> some View {
        NavigationLink(value: m.account == nil ? Page.signIn : to) { m.account == nil ? Row(go: icon, title, more: "Sign in first") : Row(go: icon, title, said) }
    }
}

/** A page of the settings: its name, and what is on it. */
struct Paper<C: View>: View {
    let title: String
    @ViewBuilder let content: C
    init(_ t: String, @ViewBuilder _ c: () -> C) { title = t; content = c() }
    var body: some View {
        ScrollView { VStack(alignment: .leading, spacing: 0) { Text(title).mona(28, 740, 116, most: 44).accessibilityAddTraits(.isHeader).padding(.bottom, 18); content }.frame(maxWidth: .infinity, alignment: .leading).foregroundStyle(Color.ink).padding(.horizontal, 18).padding(.top, 4).padding(.bottom, 40) }
            .background(Color.page).navigationBarTitleDisplayMode(.inline).scrollDismissesKeyboard(.interactively)
    }
}

struct PhotosSettings: View {
    @Bindable private var s = Model.shared.settings
    @State private var showsLocked = false
    var body: some View {
        Paper("Photos") {
            Rows {
                VStack(alignment: .leading, spacing: 8) {
                    Row(.up, "Sort by", "Newest at the").padding(.bottom, -8)
                    Ends().padding(.horizontal, 16).padding(.bottom, 12)
                }
                SwitchRow(icon: .calendar, title: "Sections by date", more: "Names of days between photos", on: $s.sections).accessibilityIdentifier("set.sections")
                SwitchRow(icon: .heart, title: "Favourites larger on the wall", on: $s.bigFavourites)
                SwitchRow(icon: .video, title: "Videos play by themselves", more: "Without sound", on: $s.playVideos)
            }
            VStack(alignment: .leading, spacing: 10) {
                Rows { SwitchRow(icon: .find, title: "Siri finds photos", more: "\u{201C}Show my favourites in PixelRoll\u{201D}", on: $s.siri).accessibilityIdentifier("set.siri") }
                Text("Days, places, albums and favourites of the photos on your wall go into this phone's own list, and no picture does. Locked and archived photos are never in it.").mona(14).foregroundStyle(Color.soft).padding(.horizontal, 16)
            }
            if Unlock.possible { Rows { SwitchRow(icon: .lock, title: "Lock PixelRoll", more: "Face, finger or the phone's code", on: Binding(get: { s.lock }, set: { on in Task { if await Unlock.ask("Changes the lock") { s.lock = on } } })) } }
        }
    }
}

struct BackupPage: View {
    let storage: () -> Void
    private let m = Model.shared
    @Bindable private var s = Model.shared.settings
    var body: some View {
        let b = m.backup, c = m.counts, share = b.share ?? 0
        Paper("Backup") {
            TrialNote()
            ZStack {
                Circle().stroke(Color.pressed, lineWidth: 10)
                Circle().trim(from: 0, to: share).stroke(Color.good, style: StrokeStyle(lineWidth: 10, lineCap: .round)).rotationEffect(.degrees(-90)).animation(Animation(.pages), value: share)
                VStack(spacing: 0) { Text(c.safe.formatted()).mona(34, 760, 116, most: 40).contentTransition(.numericText()); Text("safe").mona(15, most: 20).foregroundStyle(Color.soft) }
            }
            .frame(width: 168, height: 168).frame(maxWidth: .infinity).padding(.bottom, 22).accessibilityElement(children: .combine)
            Rows {
                SwitchRow(icon: .up, title: "Back up this phone", more: Phone.access == .some ? "Only the photos you chose" : nil, on: Binding(get: { s.backup }, set: { b.turn($0) })).disabled(Servers.trial).accessibilityIdentifier("backup.on")
                Row(icon(b), b.line)
                if b.state == .sending, b.size > 0 {
                    VStack(alignment: .leading, spacing: 6) {
                        Text(b.name).mona(15, 600).lineLimit(1)
                        ProgressView(value: Double(b.sent), total: Double(max(b.size, 1))).tint(.petrol)
                        Text("\(Said.bytes(b.sent)) of \(Said.bytes(b.size))").mona(14).foregroundStyle(Color.soft).monospacedDigit()
                    }
                    .padding(16)
                }
                if c.unsafe > 0 { Row(.wait, "\(c.unsafe.formatted()) being checked") }
            }
            if Servers.trial {} else if m.account?.hasStorage != true { Button("Connect storage", action: storage).buttonStyle(Big()).padding(.bottom, 18) } else if s.backup { Button("Back up now") { b.start(asked: true) }.buttonStyle(Big()).disabled(b.state == .sending || c.onlyHere == 0).padding(.bottom, 18) }
            Rows { SwitchRow(icon: .phone, title: "Only on Wi-Fi", on: $s.wifiOnly); SwitchRow(icon: .video, title: "Long videos while charging", on: $s.largeCharging) }
            Text("The phone decides when it sends photos while the app is closed.").mona(14).foregroundStyle(Color.soft)
        }
    }
    private func icon(_ b: Backup) -> Sign { switch b.state { case .needs: .alert; case .waiting: .wait; case .idle: .check; default: .up } }
}

/** Only what has a checked copy on storage. Apple asks before anything goes. */
struct FreePage: View {
    @State private var done: Int64?
    @State private var busy = false
    private let m = Model.shared
    var body: some View {
        let c = m.counts
        Paper("Free up space") {
            TrialNote()
            VStack(alignment: .leading, spacing: 8) {
                Text(Said.bytes(done ?? c.freeableBytes)).mona(44, 760, 118, most: 60).contentTransition(.numericText())
                Text(done != nil ? "are free again when Recently deleted is emptied. Full size comes from your storage." : "\(Said.photos(c.freeable)) and videos are safe in your storage and also on this phone. A smaller copy of each stays here.").mona(16).foregroundStyle(Color.soft)
                if done == nil, c.inCleanup > 0 { Text(c.inCleanup == 1 ? "1 more comes up in Cleanup, and is not counted here." : "\(c.inCleanup.formatted()) more come up in Cleanup, and are not counted here.").mona(16).foregroundStyle(Color.soft) }
            }
            .padding(.bottom, 24)
            if done == nil, !Servers.trial { Button(busy ? "Making the smaller copies" : "Free up space") { Task { await free() } }.buttonStyle(Big()).disabled(busy || c.freeable == 0).accessibilityIdentifier("free.go") }
        }
    }
    private func free() async {
        busy = true
        defer { busy = false }
        // A smaller copy stays here before the first photo goes; one of which there is none stays as it is.
        var ids = [String](), won: Int64 = 0
        for p in m.store.photos(ids: m.store.freeable()) {
            // Of one that was edited somewhere else the library has the picture, and this phone does not.
            guard p.there == nil, let here = p.localId, let there = p.assetId, let copy = await m.pictures.keep(here, as: there) else { continue }
            ids.append(here); won += (m.store.details(here)?.size ?? 0) - copy
        }
        if ids.isEmpty { return }
        do { try await Phone.delete(ids) } catch { return }
        m.store.gone(ids)
        Haptic.done.play()
        withAnimation { done = max(0, won) }
    }
}

struct StoragePage: View {
    let add: () -> Void
    @State private var all: [Connection]?
    @State private var health: Health?
    @State private var wrong: String?
    private let m = Model.shared
    var body: some View {
        Paper("Storage") {
            TrialNote()
            if let all {
                if all.isEmpty { Text("Where should your photos go?").mona(17).foregroundStyle(Color.soft).padding(.bottom, 16) } else {
                    let s = Standing.of(health, all, photos: m.counts.photos, onlyHere: m.counts.onlyHere)
                    Rows { Row(s.tone == .good ? .check : .info, Self.words(s), tint: s.tone == .good ? .good : s.tone == .bad ? .bad : .petrol); ForEach(all) { c in Row(.store, c.label, said(c)) } }
                }
                if !Servers.trial { Rows { Button(action: add) { Row(go: .plus, "Add storage") } } }
            } else if let wrong { Nothing(icon: .store, line: wrong, button: "Try again") { Task { await read() } } } else { ProgressView().frame(maxWidth: .infinity).padding(40) }
        }
        .task { await read() }
    }
    private func said(_ c: Connection) -> String {
        let role = c.role == "primary" ? "Main" : c.role == "backup" ? "Backup" : "Spare"
        if c.breakerReason == "auth" { return "\(role), needs a new key" }
        if let u = c.usedBytes ?? c.quotaUsed, let t = c.capBytes ?? c.quotaTotal { return "\(role), \(Said.bytes(u)) of \(Said.bytes(t))" }
        return c.usedBytes.map { "\(role), \(Said.bytes($0))" } ?? role
    }
    static func words(_ s: Standing) -> String {
        switch s.what {
        case .allSafe: "All well"; case .oneCopy: "Each photo has one copy"; case .lost: "\(s.count) photos are lost"; case .lastCopy: "\(s.count) photos have one copy left"
        case .missing: "\(s.count) copies are being made"; case .storageNeedsYou: "Your storage needs a new key"; case .onItsWay: "\(s.count) on their way"; case .noPhotos: "No photos yet"; case .noStorage: "No storage yet"; case .notChecked: "Not checked yet"
        }
    }
    private func read() async {
        guard let api = m.api, let org = m.account?.org else { return }
        wrong = nil
        do { all = try await api.connections(org).filter { $0.state != "removed" }; health = try? await api.health(org) } catch { wrong = Model.words(error) }
    }
}

struct AccountPage: View {
    let left: () -> Void
    @State private var phones = [Device]()
    @State private var asking = false
    @State private var naming = false
    @State private var name = ""
    private let m = Model.shared
    var body: some View {
        Paper("Account") {
            Rows { Button { name = m.account?.name ?? ""; naming = true } label: { Row(go: .edit, "Name", m.account?.name) }.accessibilityIdentifier("account.name") }
            if !phones.isEmpty {
                Heading("Signed-in phones")
                Rows { ForEach(phones) { p in Row(icon: .phone, title: p.name, more: p.current == true ? "This phone" : Iso.date(p.lastUsedAt).map { "Last used \($0.formatted(.relative(presentation: .named)))" }) { if p.current != true { Button { end(p) } label: { Text("Sign out").mona(15, 660).foregroundStyle(Color.bad).frame(minHeight: 44) } } } } }
            }
            Rows {
                Button { asking = true } label: { Row(.out, "Sign out", "The photos on this phone stay") }
                if let page = m.account.flatMap({ Servers.page(of: $0.server) }), let u = URL(string: page) { Link(destination: u) { Row(go: .bin, "Delete account", more: "Opens the web page") } }
            }
        }
        .task { phones = (try? await m.api?.devices()) ?? [] }
        .alert("Your name", isPresented: $naming) { TextField("Name", text: $name); Button("Cancel", role: .cancel) {}; Button("Done") { let n = name.trimmingCharacters(in: .whitespaces); if !n.isEmpty { Task { do { try await m.rename(n) } catch { m.say(Model.words(error)) } } } } }
        .confirmationDialog("Sign out? The backup of this phone stops.", isPresented: $asking, titleVisibility: .visible) { Button("Sign out", role: .destructive) { Task { await m.signOut(); left() } } }
    }
    private func end(_ p: Device) { Task { do { try await m.api?.endDevice(p.id); phones.removeAll { $0.id == p.id }; m.say("\(p.name) is signed out") } catch { m.say(Model.words(error)) } } }
}

struct AboutPage: View {
    var body: some View {
        Paper("About") {
            Rows { Row(.photo, "PixelRoll", Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String); if Servers.trial { Row(.alert, "Test version", TrialNote.words) } }
            Text("PixelRoll's code is under the AGPL-3.0. Names of places come from GeoNames, CC BY 4.0, changed. The typeface is Mona Sans, SIL Open Font License 1.1.").mona(15).foregroundStyle(Color.soft)
        }
    }
}

/** An address, then the code that was mailed to it. */
struct SignInPage: View {
    let done: () -> Void
    @State private var email = ""
    @State private var code = ""
    @State private var challenge: String?
    @State private var testing: String?
    @State private var server = Servers.standard
    @State private var own = false
    @State private var busy = false
    @State private var wrong: String?
    @FocusState private var at: Bool
    private let m = Model.shared
    var body: some View {
        Paper(challenge == nil ? "Sign in" : "Your code") {
            if challenge == nil {
                Text(Servers.trial ? "Your email is all it takes. This test version backs up nothing." : "Your email is all it takes. No password.").mona(16).foregroundStyle(Color.soft).padding(.bottom, 18)
                field("Email", $email).keyboardType(.emailAddress).textContentType(.emailAddress).accessibilityIdentifier("signin.email")
                if own { field("https://", $server).keyboardType(.URL) }
            } else {
                Text(testing == nil ? "We sent a code to \(email)" : "This is PixelRoll's test server. It shows your code here and sends no email.").mona(16).foregroundStyle(Color.soft).padding(.bottom, 18)
                if let testing { Text("Your code: \(testing)").mona(20, 700).textSelection(.enabled).accessibilityIdentifier("signin.testing").padding(.bottom, 10) }
                field("Code", $code).keyboardType(.numberPad).textContentType(.oneTimeCode).accessibilityIdentifier("signin.code")
            }
            if let wrong { Text(wrong).mona(15).foregroundStyle(Color.bad).padding(.vertical, 8).accessibilityIdentifier("signin.wrong") }
            Button(busy ? "One moment" : challenge == nil ? "Send code" : "Sign in") { Task { challenge == nil ? await start() : await finish() } }.buttonStyle(Big()).disabled(busy || (challenge == nil ? !email.contains("@") : code.count < 4)).padding(.top, 8).accessibilityIdentifier("signin.go")
            if challenge == nil { Button(own ? "Use PixelRoll's server" : "Use another server") { own.toggle(); server = Servers.standard }.mona(15, 620).foregroundStyle(Color.petrol).frame(maxWidth: .infinity, minHeight: 52) } else { Button("Use another address") { challenge = nil; code = ""; wrong = nil }.mona(15, 620).foregroundStyle(Color.petrol).frame(maxWidth: .infinity, minHeight: 52) }
        }
        .onAppear { at = true }
    }
    private func field(_ t: String, _ v: Binding<String>) -> some View { TextField(t, text: v).mona(18).focused($at).textInputAutocapitalization(.never).autocorrectionDisabled().padding(.horizontal, 18).frame(minHeight: 56).background(Color.field, in: .rect(cornerRadius: 20)).padding(.bottom, 10) }

    private func start() async {
        guard let api = Api(server, net: WebNet(), tokens: Fixed(nil)) else { wrong = "An address that starts with https://"; return }
        await go { let s = try await api.loginStart(email.trimmingCharacters(in: .whitespaces)); challenge = s.challengeId; code = ""
            #if DEBUG
            testing = s.delivery?.code
            #else
            if Servers.trial, server == Servers.standard { testing = s.delivery?.code }
            #endif
        }
    }
    private func finish() async {
        guard let c = challenge, let api = Api(server, net: WebNet(), tokens: Fixed(nil)) else { return }
        await go {
            let s = try await api.loginComplete(c, code: code.trimmingCharacters(in: .whitespaces), phone: UIDevice.current.name)
            // With the new session, but not kept yet.
            let new = Api(server, net: WebNet(), tokens: Fixed(s.token))!
            let orgs = try await new.organizations()
            guard let org = orgs.first(where: { $0.slug == s.user.lastOrgSlug }) ?? orgs.first else { wrong = "Finish setting up on the web, then sign in here."; return }
            let libraries = try await new.setup(org.id).libraries.filter { !$0.encrypted }
            let storage = try await new.connections(org.id).contains { $0.state != "removed" }
            m.signedIn(Account(server: api.base, user: s.user.id, email: s.user.email, name: s.user.displayName, org: org.id, library: (libraries.first { $0.role == "owner" } ?? libraries.first { $0.role != "viewer" })?.id, hasStorage: storage, slug: org.slug), Held(s))
            Haptic.done.play()
            done()
        }
    }
    /** What was typed stays, whatever goes wrong. */
    private func go(_ f: () async throws -> Void) async {
        busy = true; wrong = nil
        defer { busy = false }
        do { try await f() } catch let e as ApiError {
            wrong = e.status == 429 ? "That was too often. Try again in a minute." : e.code == "precondition_failed" ? "This code is no longer good." : e.code == "account_closed" ? "This account is being deleted" : challenge != nil && e.status < 500 ? "That code did not work. Look at the newest email." : Model.words(e)
        } catch { wrong = Model.words(error) }
    }
}

/** For someone who has never seen Cloudflare: a bucket, a key, paste, done. */
struct R2Page: View {
    let done: () -> Void
    @State private var step = 1
    @State private var bucket = "my-photos-" + String((0 ..< 4).map { _ in "abcdefghjkmnpqrstuvwxyz23456789".randomElement()! })
    /** A key is in memory while this page is open, and nowhere else on the phone. */
    @State private var keys = R2Keys()
    @State private var second = Model.shared.account?.hasStorage ?? false
    @State private var wrong: String?
    @State private var busy = false
    @Environment(\.openURL) private var visit
    private let m = Model.shared
    private let cloudflare = URL(string: "https://dash.cloudflare.com/?to=/:account/r2/overview")!

    var body: some View {
        Paper("Cloudflare R2") {
            HStack(spacing: 5) { ForEach(1 ..< 5) { n in Capsule().fill(n <= step ? Color.petrol : .pressed).frame(height: 5) } }.padding(.bottom, 20).accessibilityElement().accessibilityLabel("Step \(step) of 4")
            switch step {
            case 1:
                say("Make a bucket", "A bucket is a folder of yours at Cloudflare.")
                Rows { Row(.store, "Press Create bucket", "10 GB are free. Cloudflare asks for a card."); HStack { TextField("Name", text: $bucket).mona(16).textInputAutocapitalization(.never).autocorrectionDisabled(); Button { UIPasteboard.general.string = bucket } label: { Icon(.copy).frame(width: 44, height: 44) }.accessibilityLabel("Copy") }.padding(.horizontal, 16).padding(.vertical, 6) }
                Button("Open Cloudflare") { visit(cloudflare) }.buttonStyle(Big(kind: .plain))
                Button("It is made") { step = 2 }.buttonStyle(Big()).disabled(!R2Keys.bucketName(bucket)).padding(.top, 10)
            case 2:
                say("Make a key", "It opens this bucket and nothing else.")
                Rows { Row(.plus, "Press Manage API tokens, then Create"); Row(.check, "Choose Object Read & Write"); Row(.store, "Only the bucket \(bucket)") }
                Button("Open Cloudflare") { visit(cloudflare) }.buttonStyle(Big(kind: .plain))
                Button("It is made") { step = 3 }.buttonStyle(Big()).padding(.top, 10)
            case 3:
                say("Paste it", "Copy the values from Cloudflare's page, all at once or one after another.")
                Rows { piece("Access key", keys.accessKeyId != nil); piece("Secret key", keys.secret != nil); piece("Address", keys.accountId != nil) }
                if m.account?.hasStorage == true { Rows { SwitchRow(icon: .copy, title: "A second copy of each photo", on: $second) } }
                if let wrong { Text(wrong).mona(15).foregroundStyle(Color.bad).padding(.bottom, 10) }
                if keys.complete { Button(busy ? "Connecting" : "Connect") { Task { await connect() } }.buttonStyle(Big()).disabled(busy) } else {
                    PasteButton(payloadType: String.self) { t in let had = keys; for s in t { keys.take(s) }; wrong = keys == had ? "Nothing like a key in what you copied" : nil; if keys.secret != had.secret { UIPasteboard.general.items = [] } }.buttonBorderShape(.capsule).tint(.petrol).frame(maxWidth: .infinity).controlSize(.large)
                }
            default:
                Icon(.check, 56).foregroundStyle(Color.good).frame(maxWidth: .infinity).padding(.vertical, 20)
                say("Connected", "Your photos go to storage that is yours.")
                Button("Start the backup") { m.backup.turn(true); done() }.buttonStyle(Big())
            }
        }
        .privacySensitive(step == 3)
    }
    private func say(_ a: String, _ b: String) -> some View { VStack(alignment: .leading, spacing: 6) { Text(a).mona(22, 720, 112).accessibilityAddTraits(.isHeader); Text(b).mona(16).foregroundStyle(Color.soft) }.padding(.bottom, 16) }
    private func piece(_ t: String, _ there: Bool) -> some View { Row(there ? .check : .copy, t, there ? "Found" : "Still needed", tint: there ? .good : .petrol) }
    private func connect() async {
        guard let api = m.api, let org = m.account?.org, let c = keys.credentials(bucket: bucket) else { return }
        busy = true; wrong = nil
        defer { busy = false }
        do {
            _ = try await api.connect(org, NewConnection(provider: "s3-compatible", label: "Cloudflare R2", role: second ? "backup" : "primary", credentials: c))
            keys = R2Keys(); m.storageConnected(); Haptic.done.play(); step = 4
        } catch let e as ApiError {
            func said(_ w: String...) -> Bool { w.contains { e.message.contains($0) } }
            // The server passes on S3's own word for it, in its message.
            wrong = e.status == 403 ? "Only the owner of this workspace can add storage." : said("InvalidAccessKeyId", "SignatureDoesNotMatch", "Unauthorized", "401") || e.code == "validation_failed" ? "Cloudflare did not take this key. Copy it once more." : said("NoSuchBucket", "AccessDenied", "404", "403") ? "The key does not open a bucket named \(bucket)." : Model.words(e)
        } catch { wrong = Model.words(error) }
    }
}
