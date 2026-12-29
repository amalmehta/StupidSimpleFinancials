// Stupid Simple Financials for Mac: a native window around the app, with Mac
// menus, shortcuts, save panels and notifications.
//
// The app is the same Node server and page as `npm start`, copied into the
// bundle by build-app.sh. On launch it starts that server on a free port on
// 127.0.0.1 (nothing else on the network can reach it), keeps its data in
// ~/Library/Application Support/Stupid Simple Financials, and stops it on quit.
import AppKit
import WebKit
import UserNotifications

let appName = "Stupid Simple Financials"
let repo = "https://github.com/amalmehta/StupidSimpleFinancials"
let docsURL = URL(string: "\(repo)/blob/main/docs/INSTRUCTIONS.md")!
let privacyURL = URL(string: "\(repo)/blob/main/docs/PRIVACY.md")!
let releasesURL = URL(string: "\(repo)/releases/latest")!
let issuesURL = URL(string: "\(repo)/issues/new/choose")!

// MARK: - The server

/// Runs `node server/index.js` from the bundle and reports the address it bound.
final class Server {
    private(set) var process: Process?
    private var buffer = ""
    private var log: FileHandle?
    private var alive: Pipe?   // held open for as long as this app runs
    var onReady: ((URL) -> Void)?
    var onSlow: ((Slow) -> Void)?
    var onExit: ((Trouble) -> Void)?
    private var announced = false
    private var stopping = false
    /// Which start this is. What an earlier one still has to say (its exit, its
    /// clock) is about a server that is gone, so it is not passed on.
    private var attempt = 0

    enum Slow { case aWhile, veryLong }
    enum Trouble { case incomplete, alreadyOpen, didNotOpen, closed }

    /// Where the data lives. SSF_DATA_DIR, as for the server, points it elsewhere
    /// (a test copy, or a folder you keep somewhere else).
    static let dataDir: URL = {
        if let custom = ProcessInfo.processInfo.environment["SSF_DATA_DIR"], !custom.isEmpty {
            return URL(fileURLWithPath: (custom as NSString).expandingTildeInPath, isDirectory: true)
        }
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        return base.appendingPathComponent(appName, isDirectory: true)
    }()

    static let logFile: URL = {
        let base = FileManager.default.urls(for: .libraryDirectory, in: .userDomainMask)[0]
        return base.appendingPathComponent("Logs/\(appName)/server.log")
    }()

    /// The server's files: in the bundle, or, run from the repo with `swift run`, the repo itself.
    static var appRoot: URL? {
        if let res = Bundle.main.resourceURL?.appendingPathComponent("app"),
           FileManager.default.fileExists(atPath: res.appendingPathComponent("server/index.js").path) { return res }
        // Not #filePath: that puts the builder's own folder names inside the app.
        var dir = URL(fileURLWithPath: FileManager.default.currentDirectoryPath).appendingPathComponent("mac")
        for _ in 0..<5 {
            dir.deleteLastPathComponent()
            if FileManager.default.fileExists(atPath: dir.appendingPathComponent("server/index.js").path) { return dir }
        }
        return nil
    }

    /// The Node inside the app. Run from the repo with `swift run`, there is none, so one
    /// already on the Mac: the usual install places, then the login shell's PATH (nvm, fnm, asdf).
    static func findNode() -> String? {
        let own = Bundle.main.bundleURL.appendingPathComponent("Contents/Helpers/node").path
        if FileManager.default.isExecutableFile(atPath: own) { return own }
        var candidates = ["/opt/homebrew/bin/node", "/usr/local/bin/node", "/usr/bin/node"]
        let nvm = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(".nvm/versions/node")
        if let versions = try? FileManager.default.contentsOfDirectory(atPath: nvm.path) {
            candidates += versions.sorted { $0.compare($1, options: .numeric) == .orderedDescending }
                .map { nvm.appendingPathComponent("\($0)/bin/node").path }
        }
        if let fromShell = run("/bin/zsh", ["-lc", "command -v node"])?.trimmingCharacters(in: .whitespacesAndNewlines),
           !fromShell.isEmpty { candidates.append(fromShell) }
        for path in candidates where FileManager.default.isExecutableFile(atPath: path) {
            if let v = run(path, ["-v"]), let major = Int(v.dropFirst().split(separator: ".").first ?? ""), major >= 20 {
                return path
            }
        }
        return nil
    }

    private static func run(_ exe: String, _ args: [String]) -> String? {
        let p = Process()
        p.executableURL = URL(fileURLWithPath: exe)
        p.arguments = args
        let out = Pipe()
        p.standardOutput = out
        p.standardError = FileHandle.nullDevice
        do { try p.run() } catch { return nil }
        p.waitUntilExit()
        return String(data: out.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8)
    }

    func start() {
        guard let root = Server.appRoot else { onExit?(.incomplete); return }
        guard let node = Server.findNode() else { onExit?(.incomplete); return }
        try? FileManager.default.createDirectory(at: Server.dataDir, withIntermediateDirectories: true,
                                                 attributes: [.posixPermissions: 0o700])
        try? FileManager.default.createDirectory(at: Server.logFile.deletingLastPathComponent(), withIntermediateDirectories: true)
        FileManager.default.createFile(atPath: Server.logFile.path, contents: nil)
        log = try? FileHandle(forWritingTo: Server.logFile)

        attempt += 1
        let this = attempt
        let alive = Pipe()
        self.alive = alive
        let p = Process()
        p.executableURL = URL(fileURLWithPath: node)
        p.arguments = [root.appendingPathComponent("server/index.js").path]
        p.currentDirectoryURL = root
        var env = ProcessInfo.processInfo.environment
        env["PORT"] = "0"                       // any free port; the server says which
        env["SSF_HOST"] = "127.0.0.1"
        env["SSF_DATA_DIR"] = Server.dataDir.path
        env["SSF_STOP_WITH_STDIN"] = "1"        // if this app crashes, the server stops too
        p.environment = env
        p.standardInput = alive
        let out = Pipe()
        p.standardOutput = out
        p.standardError = out
        out.fileHandleForReading.readabilityHandler = { [weak self] h in
            let data = h.availableData
            guard !data.isEmpty, let self, self.attempt == this else { return }
            self.log?.write(data)
            guard !self.announced, let s = String(data: data, encoding: .utf8) else { return }
            self.buffer += s
            // Refused because another copy is open: the address it gives is that copy's.
            if self.buffer.contains("Already running") { return }
            if let r = self.buffer.range(of: #"http://127\.0\.0\.1:(\d+)"#, options: .regularExpression),
               let url = URL(string: String(self.buffer[r]) + "/") {
                self.announced = true
                DispatchQueue.main.async { self.onReady?(url) }
            }
        }
        p.terminationHandler = { [weak self] proc in
            DispatchQueue.main.async {
                guard let self, self.attempt == this, !self.stopping else { return }
                self.onExit?(proc.terminationStatus == 3 ? .alreadyOpen : self.announced ? .closed : .didNotOpen)
            }
        }
        do { try p.run() } catch { onExit?(.didNotOpen); return }
        process = p
        // Slow is not broken: on a busy Mac this can take half a minute. It is
        // left to finish, and the page opens when it does.
        for (after, slow) in [(10.0, Slow.aWhile), (60.0, Slow.veryLong)] {
            DispatchQueue.main.asyncAfter(deadline: .now() + after) { [weak self] in
                guard let self, self.attempt == this, !self.announced, !self.stopping, p.isRunning else { return }
                self.onSlow?(slow)
            }
        }
    }

    /// SIGTERM, which the server answers by saving and closing.
    func stop() {
        stopping = true
        guard let p = process, p.isRunning else { return }
        p.terminate()
        let deadline = Date().addingTimeInterval(3)
        while p.isRunning && Date() < deadline { usleep(50_000) }
        if p.isRunning { kill(p.processIdentifier, SIGKILL) }
    }

    func restart() {
        stop()
        stopping = false
        announced = false
        buffer = ""
        start()
    }
}

// MARK: - The window

/// The page's `Notification` calls become Mac notifications. WKWebView has no
/// web notifications of its own, so "Alerts on" did nothing in a window.
let notificationShim = """
(() => {
  let perm = 'default';
  const post = (m) => window.webkit.messageHandlers.ssf.postMessage(m);
  class MacNotification {
    constructor(title, opts = {}) { post({ type: 'notify', title: String(title), body: String(opts.body || ''), tag: String(opts.tag || '') }); }
    static get permission() { return perm; }
    static requestPermission() {
      return new Promise((resolve) => { window.__ssfPermission = (p) => { perm = p; resolve(p); }; post({ type: 'permission' }); });
    }
  }
  window.__ssfSetPermission = (p) => { perm = p; };
  window.Notification = MacNotification;
  document.documentElement.classList.add('in-mac-app');
})();
"""

final class AppDelegate: NSObject, NSApplicationDelegate, WKNavigationDelegate, WKUIDelegate,
                         WKScriptMessageHandler, WKDownloadDelegate, UNUserNotificationCenterDelegate, NSMenuItemValidation {
    var window: NSWindow!
    var webView: WKWebView!
    let server = Server()
    var home: URL?

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.mainMenu = buildMenu()
        UNUserNotificationCenter.current().delegate = self

        let config = WKWebViewConfiguration()
        config.websiteDataStore = .default()   // keeps the theme and the last tab between launches
        config.preferences.tabFocusesLinks = true   // Tab reaches everything you can press, as in a browser
        config.applicationNameForUserAgent = "StupidSimpleFinancialsMac/1.0"
        config.userContentController.add(self, name: "ssf")
        config.userContentController.addUserScript(
            WKUserScript(source: notificationShim, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        webView = WKWebView(frame: .zero, configuration: config)
        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.setValue(false, forKey: "drawsBackground")   // the window's own colour shows, never a white flash

        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1240, height: 860),
                          styleMask: [.titled, .closable, .miniaturizable, .resizable],
                          backing: .buffered, defer: false)
        window.title = appName
        window.titlebarAppearsTransparent = true
        // The sidebar's colour, so the title bar and the sidebar are one frame.
        window.backgroundColor = NSColor(name: nil) { appearance in
            appearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
                ? NSColor(srgbRed: 0x12 / 255.0, green: 0x18 / 255.0, blue: 0x1e / 255.0, alpha: 1)
                : NSColor(srgbRed: 0xef / 255.0, green: 0xf2 / 255.0, blue: 0xf6 / 255.0, alpha: 1)
        }
        window.minSize = NSSize(width: 380, height: 520)
        window.contentView = webView
        window.center()
        window.setFrameAutosaveName("\(appName) Main Window")
        window.makeKeyAndOrderFront(nil)
        showOpening()

        server.onReady = { [weak self] url in
            self?.home = url
            self?.webView.load(URLRequest(url: url))
            self?.syncNotificationPermission()
        }
        server.onSlow = { [weak self] slow in self?.showSlow(slow) }
        server.onExit = { [weak self] trouble in self?.showProblem(trouble) }
        server.start()
        NSApp.activate(ignoringOtherApps: true)
    }

    // MARK: bank files opened from Finder or dropped on the Dock icon

    var pendingOpen: [URL] = []
    var pageReady = false

    func application(_ application: NSApplication, open urls: [URL]) {
        pendingOpen += urls
        deliverOpenedFiles()
    }

    /// Hands the files to the page once it is there; on a cold launch they wait
    /// for it. The page in turn holds them until it is unlocked.
    func deliverOpenedFiles() {
        guard pageReady, !pendingOpen.isEmpty else { return }
        let files: [[String: String]] = pendingOpen.compactMap { url in
            guard let bytes = try? Data(contentsOf: url), bytes.count <= 20_000_000 else { return nil }
            return ["name": url.lastPathComponent, "b64": bytes.base64EncodedString()]
        }
        pendingOpen = []
        guard !files.isEmpty, let json = try? JSONSerialization.data(withJSONObject: files),
              let list = String(data: json, encoding: .utf8) else { return }
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        page("window.ssfOpenFiles && window.ssfOpenFiles(\(list))")
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        if let url = webView.url, isApp(url) { pageReady = true; deliverOpenedFiles() }
    }

    /// macOS can close the page to free memory, which left an empty window.
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        guard pageReady, let home else { return }
        pageReady = false
        webView.load(URLRequest(url: home))
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }
    func applicationWillTerminate(_ notification: Notification) { server.stop() }

    // MARK: messages in the window

    /// A file of the page's own, for a message shown before there is a server to ask.
    func own(_ file: String) -> Data? { Server.appRoot.flatMap { try? Data(contentsOf: $0.appendingPathComponent("public/\(file)")) } }

    /// The window before the page is there, or when it can't be: one thing said,
    /// at most one thing to press. The colours and type are the page's.
    func showMessage(title: String, body: String, waiting: Bool = false,
                     button: (label: String, href: String)? = nil, details: Bool = false) {
        let icon = own("icon.svg").flatMap { String(data: $0, encoding: .utf8) } ?? ""
        let face = own("fonts/newsreader-latin.woff2")?.base64EncodedString() ?? ""
        let html = """
        <!doctype html><html lang="en"><meta charset="utf-8"><meta name="color-scheme" content="light dark"><title>\(title)</title>
        <style>
        @font-face{font-family:Newsreader;font-weight:400 600;src:url(data:font/woff2;base64,\(face))}
        :root{--bg:#f6f8fa;--text:#14202c;--muted:#465260;--accent:#1d4f80;--on:#fff;--line:#dce1e7}
        @media (prefers-color-scheme:dark){:root{--bg:#0f1419;--text:#e7ebef;--muted:#b7c0ca;--accent:#8cbbe8;--on:#0d1721;--line:#2d3641}}
        body{font:15px/1.55 -apple-system;display:grid;place-items:center;height:100vh;margin:0;color:var(--muted);background:var(--bg);
          cursor:default;-webkit-user-select:none}
        main{text-align:center;max-width:400px;padding:24px 24px 72px}
        svg{width:64px;height:64px;display:block;margin:0 auto 22px}
        h1{font:500 30px/1.2 Newsreader,Georgia,serif;color:var(--text);margin:0 0 8px}p{margin:0}
        .bar{width:160px;height:3px;border-radius:2px;margin:24px auto 0;background:var(--line);overflow:hidden}
        .bar i{display:block;width:40%;height:100%;border-radius:2px;background:var(--accent);animation:go 1.6s ease-in-out infinite}
        @keyframes go{from{transform:translateX(-100%)}to{transform:translateX(250%)}}
        @media (prefers-reduced-motion:reduce){.bar i{animation:none;width:100%;opacity:.45}}
        .go{display:inline-block;margin-top:22px;padding:9px 18px;border-radius:8px;background:var(--accent);color:var(--on);text-decoration:none;font-weight:600}
        .bar + .go{background:none;color:var(--text);box-shadow:inset 0 0 0 1px var(--line)}
        .more{display:block;margin-top:16px;color:var(--muted);font-size:13px;text-underline-offset:3px}
        a:focus-visible{outline:2px solid var(--accent);outline-offset:3px}
        </style>
        <main role="status">\(icon)<h1>\(title)</h1><p>\(body)</p>\
        \(waiting ? "<div class=\"bar\" aria-hidden=\"true\"><i></i></div>" : "")\
        \(button.map { "<a class=\"go\" href=\"\($0.href)\">\($0.label)</a>" } ?? "")\
        \(details ? "<a class=\"more\" href=\"ssf://details\">Show the technical details</a>" : "")</main></html>
        """
        pageReady = false
        webView.loadHTMLString(html, baseURL: nil)
    }

    func showOpening() { showMessage(title: "Opening…", body: "Reading your accounts.", waiting: true) }

    func showSlow(_ slow: Server.Slow) {
        switch slow {
        case .aWhile:
            showMessage(title: "Still opening…",
                        body: "This is taking longer than usual, as it can when your Mac is busy. There is nothing you need to do.",
                        waiting: true)
        case .veryLong:
            showMessage(title: "Still opening…",
                        body: "It has been a minute. You can keep waiting, or start again. Your data stays as it is either way.",
                        waiting: true, button: ("Start again", "ssf://restart"))
        }
    }

    func showProblem(_ trouble: Server.Trouble) {
        switch trouble {
        case .incomplete:
            showMessage(title: "Part of the app is missing",
                        body: "Download it again and put the new copy in Applications. Your data is kept somewhere else, so it stays.",
                        button: ("Download it again", releasesURL.absoluteString))
        case .alreadyOpen:
            showMessage(title: "It's already open",
                        body: "Another copy is using your data. Go on with that one, or quit it and try again here.",
                        button: ("Try again", "ssf://restart"))
        case .didNotOpen:
            showMessage(title: "It didn't open",
                        body: "Something stopped it. Your data is still on this Mac. If trying again doesn't help, restart your Mac.",
                        button: ("Try again", "ssf://restart"), details: true)
        case .closed:
            showMessage(title: "It stopped working",
                        body: "Everything you had saved is still on this Mac. Open it again to carry on.",
                        button: ("Open it again", "ssf://restart"), details: true)
        }
    }

    // MARK: navigation

    func isApp(_ url: URL) -> Bool {
        guard let home else { return false }
        return url.host == home.host && url.port == home.port
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = action.request.url else { return decisionHandler(.cancel) }
        if action.shouldPerformDownload { return decisionHandler(.download) }
        if url.scheme == "ssf" {
            if url.host == "restart" { showOpening(); server.restart() }
            if url.host == "details" { NSWorkspace.shared.activateFileViewerSelecting([Server.logFile]) }
            return decisionHandler(.cancel)
        }
        if url.scheme == "about" || url.scheme == "blob" || url.scheme == "data" || isApp(url) {
            return decisionHandler(.allow)
        }
        // Anything else (a bank's site, SimpleFIN, the docs) opens in the browser.
        NSWorkspace.shared.open(url)
        decisionHandler(.cancel)
    }

    func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse,
                 decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        decisionHandler(response.canShowMIMEType ? .allow : .download)
    }

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) { download.delegate = self }
    func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) { download.delegate = self }

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let url = action.request.url { NSWorkspace.shared.open(url) }
        return nil
    }

    // MARK: saving exports: a Mac save panel, not a silent drop in Downloads

    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse,
                  suggestedFilename: String, completionHandler: @escaping (URL?) -> Void) {
        let panel = NSSavePanel()
        panel.nameFieldStringValue = suggestedFilename
        panel.canCreateDirectories = true
        panel.beginSheetModal(for: window) { result in
            guard result == .OK, let url = panel.url else { return completionHandler(nil) }
            try? FileManager.default.removeItem(at: url)   // the panel already asked about replacing it
            completionHandler(url)
        }
    }

    // MARK: file pickers and the page's alert, confirm and prompt

    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
        let panel = NSOpenPanel()
        panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        panel.canChooseDirectories = false
        panel.message = "Choose the file you downloaded from your bank or card."
        panel.beginSheetModal(for: window) { completionHandler($0 == .OK ? panel.urls : nil) }
    }

    func alertFor(_ message: String) -> NSAlert {
        let alert = NSAlert()
        let parts = message.components(separatedBy: "\n\n")
        alert.messageText = parts[0]
        alert.informativeText = parts.dropFirst().joined(separator: "\n\n")
        return alert
    }

    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
        alertFor(message).beginSheetModal(for: window) { _ in completionHandler() }
    }

    // Without this every confirm() answered "Cancel": Start over, Remove and Undo did nothing.
    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        let alert = alertFor(message)
        alert.addButton(withTitle: "OK")
        alert.addButton(withTitle: "Cancel")
        alert.beginSheetModal(for: window) { completionHandler($0 == .alertFirstButtonReturn) }
    }

    func webView(_ webView: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String, defaultText: String?,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (String?) -> Void) {
        let alert = alertFor(prompt)
        let field = NSTextField(frame: NSRect(x: 0, y: 0, width: 280, height: 24))
        field.stringValue = defaultText ?? ""
        alert.accessoryView = field
        alert.addButton(withTitle: "OK")
        alert.addButton(withTitle: "Cancel")
        alert.window.initialFirstResponder = field
        alert.beginSheetModal(for: window) { completionHandler($0 == .alertFirstButtonReturn ? field.stringValue : nil) }
    }

    // MARK: notifications

    func syncNotificationPermission() {
        UNUserNotificationCenter.current().getNotificationSettings { settings in
            let p: String
            switch settings.authorizationStatus {
            case .authorized, .provisional: p = "granted"
            case .denied: p = "denied"
            default: p = "default"
            }
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) {
                self.webView.evaluateJavaScript("window.__ssfSetPermission && window.__ssfSetPermission('\(p)')", completionHandler: nil)
            }
        }
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let body = message.body as? [String: Any], let type = body["type"] as? String else { return }
        let center = UNUserNotificationCenter.current()
        if type == "permission" {
            center.requestAuthorization(options: [.alert, .sound]) { granted, _ in
                DispatchQueue.main.async {
                    self.webView.evaluateJavaScript("window.__ssfPermission && window.__ssfPermission('\(granted ? "granted" : "denied")')", completionHandler: nil)
                }
            }
        } else if type == "badge" {
            let count = body["count"] as? Int ?? 0
            NSApp.dockTile.badgeLabel = count > 0 ? String(count) : nil
        } else if type == "investments" {
            hasInvestments = body["has"] as? Bool ?? false
        } else if type == "notify" {
            let content = UNMutableNotificationContent()
            content.title = body["title"] as? String ?? appName
            content.body = body["body"] as? String ?? ""
            let tag = (body["tag"] as? String).flatMap { $0.isEmpty ? nil : $0 } ?? UUID().uuidString
            center.add(UNNotificationRequest(identifier: tag, content: content, trigger: nil))
        }
    }

    // Clicking a notification brings the window forward on Worth a look.
    func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
                                withCompletionHandler completionHandler: @escaping () -> Void) {
        DispatchQueue.main.async {
            NSApp.activate(ignoringOtherApps: true)
            self.window.makeKeyAndOrderFront(nil)
            self.page("location.hash = '#overview'")
        }
        completionHandler()
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification,
                                withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
        completionHandler([])   // the page already shows it while the app is in front
    }

    // MARK: menu actions

    func page(_ js: String) { webView.evaluateJavaScript(js, completionHandler: nil) }
    func click(_ id: String) { page("(document.getElementById('\(id)') || {click(){}}).click()") }

    @objc func openSettings(_ sender: Any?) { click("open-settings") }
    @objc func openData(_ sender: Any?) { click("open-data") }
    @objc func addFile(_ sender: Any?) {
        page("(document.getElementById('open-data') || {click(){}}).click(); setTimeout(() => (document.getElementById('file-input') || {click(){}}).click(), 150)")
    }
    @objc func exportCSV(_ sender: Any?) { click("export-csv") }
    @objc func exportJSON(_ sender: Any?) { click("export-json") }
    @objc func goTo(_ sender: NSMenuItem) { page("location.hash = '#\(sender.representedObject as? String ?? "overview")'") }
    @objc func search(_ sender: Any?) {
        page("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true, bubbles: true }))")
    }
    @objc func reload(_ sender: Any?) {
        if let url = webView.url, isApp(url) { webView.reload() } else if let home { webView.load(URLRequest(url: home)) }
    }
    @objc func zoomIn(_ sender: Any?) { webView.pageZoom = min(webView.pageZoom + 0.1, 2) }
    @objc func zoomOut(_ sender: Any?) { webView.pageZoom = max(webView.pageZoom - 0.1, 0.6) }
    @objc func actualSize(_ sender: Any?) { webView.pageZoom = 1 }
    @objc func showDocs(_ sender: Any?) { NSWorkspace.shared.open(docsURL) }
    @objc func sendFeedback(_ sender: Any?) { NSWorkspace.shared.open(issuesURL) }
    @objc func showPrivacy(_ sender: Any?) { NSWorkspace.shared.open(privacyURL) }
    @objc func showReleases(_ sender: Any?) { NSWorkspace.shared.open(releasesURL) }
    @objc func showData(_ sender: Any?) { NSWorkspace.shared.activateFileViewerSelecting([Server.dataDir]) }

    /// Investments can be chosen once there are some, as in the sidebar.
    var hasInvestments = false
    func validateMenuItem(_ menuItem: NSMenuItem) -> Bool {
        guard menuItem.action == #selector(goTo(_:)) else { return true }
        return pageReady && (menuItem.representedObject as? String != "investments" || hasInvestments)
    }

    func buildMenu() -> NSMenu {
        let main = NSMenu()
        func menu(_ title: String, _ items: [NSMenuItem]) -> NSMenu {
            let m = NSMenu(title: title)
            items.forEach { m.addItem($0) }
            let holder = NSMenuItem()
            holder.submenu = m
            main.addItem(holder)
            return m
        }
        func item(_ title: String, _ action: Selector?, _ key: String = "", _ mods: NSEvent.ModifierFlags = .command) -> NSMenuItem {
            let i = NSMenuItem(title: title, action: action, keyEquivalent: key)
            i.keyEquivalentModifierMask = mods
            return i
        }

        _ = menu(appName, [
            item("About \(appName)", #selector(NSApplication.orderFrontStandardAboutPanel(_:))),
            .separator(),
            item("Settings…", #selector(openSettings(_:)), ","),
            item("Show My Data in Finder", #selector(showData(_:))),
            .separator(),
            item("Hide \(appName)", #selector(NSApplication.hide(_:)), "h"),
            item("Hide Others", #selector(NSApplication.hideOtherApplications(_:)), "h", [.command, .option]),
            item("Show All", #selector(NSApplication.unhideAllApplications(_:))),
            .separator(),
            item("Quit \(appName)", #selector(NSApplication.terminate(_:)), "q"),
        ])
        _ = menu("File", [
            item("Add a Download from Your Bank…", #selector(addFile(_:)), "o"),
            item("Accounts & Data…", #selector(openData(_:)), "d", [.command, .shift]),
            .separator(),
            item("Save as a Spreadsheet…", #selector(exportCSV(_:)), "s", [.command, .shift]),
            item("Save a Full Backup…", #selector(exportJSON(_:))),
            .separator(),
            item("Close Window", #selector(NSWindow.performClose(_:)), "w"),
        ])
        _ = menu("Edit", [
            item("Undo", Selector(("undo:")), "z"),
            item("Redo", Selector(("redo:")), "z", [.command, .shift]),
            .separator(),
            item("Cut", #selector(NSText.cut(_:)), "x"),
            item("Copy", #selector(NSText.copy(_:)), "c"),
            item("Paste", #selector(NSText.paste(_:)), "v"),
            item("Select All", #selector(NSText.selectAll(_:)), "a"),
            .separator(),
            item("Find…", #selector(search(_:)), "f"),
        ])
        // The sidebar's screens, in its order.
        let views: [(String, String)] = [("Overview", "overview"), ("Budget", "budget"), ("Bills", "bills"), ("Ways to Save", "ways-to-save"),
                                         ("Transactions", "transactions"), ("Net Worth", "net-worth"), ("Investments", "investments"),
                                         ("Reports", "reports")]
        var viewItems: [NSMenuItem] = views.enumerated().map { n, v in
            let i = item(v.0, #selector(goTo(_:)), "\(n + 1)")
            i.representedObject = v.1
            return i
        }
        viewItems += [
            .separator(),
            item("Reload", #selector(reload(_:)), "r"),
            item("Actual Size", #selector(actualSize(_:)), "0"),
            item("Zoom In", #selector(zoomIn(_:)), "+"),
            item("Zoom Out", #selector(zoomOut(_:)), "-"),
            .separator(),
            item("Enter Full Screen", #selector(NSWindow.toggleFullScreen(_:)), "f", [.command, .control]),
        ]
        _ = menu("View", viewItems)
        let windowMenu = menu("Window", [
            item("Minimize", #selector(NSWindow.performMiniaturize(_:)), "m"),
            item("Zoom", #selector(NSWindow.performZoom(_:))),
        ])
        NSApp.windowsMenu = windowMenu
        let help = menu("Help", [
            item("How to Use It", #selector(showDocs(_:))),
            item("Privacy", #selector(showPrivacy(_:))),
            item("Get the Latest Version…", #selector(showReleases(_:))),
            .separator(),
            item("Send Feedback…", #selector(sendFeedback(_:))),
        ])
        NSApp.helpMenu = help
        return main
    }
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()
