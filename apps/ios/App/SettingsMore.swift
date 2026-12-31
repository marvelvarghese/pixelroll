import Engine
import SwiftUI

/** On the test server nothing is sent, freed or connected, and the page says why. */
struct TrialNote: View {
    static let words = "This test version sends no photos and takes no storage keys. Its server gives a sign-in code to whoever asks."
    var body: some View { if Servers.trial { Rows { Row(.alert, TrialNote.words) }.accessibilityIdentifier("trial") } }
}

/** What is set on the website, which this opens, and says so. The app knows the page of its own server only. */
struct WebRow: View {
    let icon: Sign, title: String, path: String
    private let m = Model.shared
    init(_ icon: Sign, _ title: String, _ path: String) { self.icon = icon; self.title = title; self.path = path }
    var body: some View {
        if let a = m.account {
            // Without the name of the workspace the website shows its first page, and asks who it is.
            let at = path.hasPrefix("/") ? path : a.slug.map { "/orgs/\($0)/\(path)" } ?? ""
            if Servers.trial { Row(icon, title, "Not in this test version") } else if let page = Servers.page(of: a.server), let u = URL(string: page + at) { Link(destination: u) { Row(go: icon, title, more: "Opens the website") } } else { Row(icon, title, "On your server's web page") }
        } else { NavigationLink(value: SettingsPage.Page.signIn) { Row(go: icon, title, more: "Sign in first") } }
    }
}

/** What is asked of the server when a page opens: nothing until it is there, or why it is not. */
struct Asked<T, C: View>: View {
    let ask: (Api, String) async throws -> T
    @ViewBuilder let show: (T) -> C
    @State private var got: T?
    @State private var wrong: String?
    private let m = Model.shared
    var body: some View {
        Group {
            if let got { show(got) } else if let wrong { VStack(spacing: 14) { Text(wrong).mona(16).foregroundStyle(Color.soft); Button("Try again") { Task { await read() } }.buttonStyle(Big(kind: .plain)) } } else { ProgressView().frame(maxWidth: .infinity).padding(40) }
        }
        .task { if got == nil { await read() } }
    }
    private func read() async {
        guard let api = m.api, let org = m.account?.org else { return }
        wrong = nil
        do { got = try await ask(api, org) } catch { wrong = Model.words(error) }
    }
}

struct AppearancePage: View {
    @Bindable private var s = Model.shared.settings
    var body: some View {
        Paper("Appearance") {
            Picker("Appearance", selection: $s.look) { ForEach(Look.allCases, id: \.self) { Text($0.words).tag($0) } }.pickerStyle(.segmented).padding(.bottom, 18).accessibilityIdentifier("look")
            Rows { SwitchRow(icon: .phone, title: "Haptics", more: "Follows the phone", on: $s.haptics) }
        }
    }
}

/** Which mails PixelRoll sends. What was never chosen is on, as the server has it. */
struct NotificationsPage: View {
    private let m = Model.shared
    var body: some View {
        Paper("Notifications") {
            Asked(ask: { try await $0.letters($1) }) { Switches(now: $0) }
        }
    }
    private struct Switches: View {
        @State var now: Letters
        private let m = Model.shared
        var body: some View {
            Rows {
                one(.lock, "Security", "Critical ones are always sent.", \.security)
                one(.people, "Invitations", nil, \.invitation)
                one(.card, "Billing", nil, \.billing)
                one(.bell, "Product news", nil, \.product)
                one(.info, "Support", nil, \.support)
            }
        }
        private func one(_ i: Sign, _ t: String, _ more: String?, _ k: WritableKeyPath<Letters, Bool>) -> some View {
            SwitchRow(icon: i, title: t, more: more, on: Binding(get: { now[keyPath: k] }, set: { on in
                let was = now
                now[keyPath: k] = on
                let to = now
                guard let api = m.api, let org = m.account?.org else { return }
                Task { do { try await api.letters(org, to) } catch { now = was; m.say(Model.words(error)) } }
            }))
        }
    }
}

struct LibrariesPage: View {
    var body: some View {
        Paper("Libraries") {
            Asked(ask: { try await $0.setup($1).libraries }) { all in
                Rows { ForEach(all) { l in Row(.album, l.name, l.role == "owner" ? "Yours" : l.role == "viewer" ? "You can look" : "You can add and change photos") } }
            }
            Rows { WebRow(.album, "Who sees them, and download", "libraries") }
        }
    }
}

/** What the plan is. Nothing is sold in the app. */
struct PlanPage: View {
    var body: some View { Paper("Plan") { Asked(ask: { try await $0.plan($1) }) { p in Rows { Row(.card, p.name ?? "No plan") } } } }
}

/** To read, and to copy with a tap. */
struct WorkspacePage: View {
    private let m = Model.shared
    var body: some View {
        Paper("Workspace") {
            Asked(ask: { api, org in
                guard let o = try await api.organizations().first(where: { $0.id == org }) else { throw NoNetwork() }
                m.slug(o.slug)
                return o
            }) { o in
                Rows { copy("Name", o.name); copy("Address", o.slug); copy("ID", o.id) }
            }
        }
    }
    private func copy(_ t: String, _ v: String) -> some View {
        Button { UIPasteboard.general.string = v; Haptic.done.play(); m.say("Copied") } label: { Row(.copy, t, v) }.accessibilityHint("Copies it")
    }
}
