import AppKit
import Foundation
import WebKit

private final class StartupPanelView: NSView {
    override func mouseDown(with event: NSEvent) {
        window?.performDrag(with: event)
    }

    override func hitTest(_ point: NSPoint) -> NSView? {
        super.hitTest(point) == nil ? nil : self
    }
}

private struct InstalledSetupSave: Decodable {
    let settings: InstalledSettings
    let token: String
}

// Uses the same React assets, design tokens, and trusted scheme as the main desktop.
@MainActor final class InstalledSetup: NSObject, NSWindowDelegate, WKScriptMessageHandlerWithReply, WKURLSchemeHandler, WKNavigationDelegate {
    let window: NSWindow
    var onLaunchContentReady: ((NSWindow) -> Void)?
    private let runtime: BundledRuntime
    private var settings: InstalledSettings
    private let defaultDecision: InstalledSettings.Decision
    private let settingsOnly: Bool
    private let onSave: () async throws -> Void
    private let accounts: DesktopAccounts
    private let config: CollectorConfig
    private let location: DesktopLocation
    private var web: WKWebView!
    private let webContentRecovery = DesktopWebContentRecovery()
    private var inspection: Task<[String: Any], Error>?
    var transferredWindow = false
    private var busy = false

    init(runtime: BundledRuntime, settings: InstalledSettings, defaultDecision: InstalledSettings.Decision, settingsOnly: Bool, config: CollectorConfig, onSave: @escaping () async throws -> Void) throws {
        self.runtime = runtime; self.settings = settings; self.defaultDecision = defaultDecision; self.settingsOnly = settingsOnly; self.onSave = onSave
        accounts = DesktopAccounts(config: config)
        self.config = config
        location = try DesktopLocation(arguments: [])
        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 960, height: 780), styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
        super.init()
        window.title = settingsOnly ? DesktopLanguage.text("hi harness · 执行器设置", "hi harness · Runtime settings") : DesktopLanguage.text("欢迎使用 hi harness", "Welcome to hi harness")
        window.titlebarAppearsTransparent = true; window.backgroundColor = NSColor(srgbRed: 249.0 / 255.0, green: 249.0 / 255.0, blue: 249.0 / 255.0, alpha: 1)
        window.isReleasedWhenClosed = false; window.minSize = NSSize(width: 680, height: 660); window.delegate = self
        if !settingsOnly {
            window.styleMask.remove(.resizable)
            window.styleMask.insert(.fullSizeContentView)
            window.titleVisibility = .hidden
            window.titlebarSeparatorStyle = .none
            let available = (window.screen ?? NSScreen.main)?.visibleFrame.size ?? NSSize(width: 960, height: 780)
            let size = NSSize(width: min(960, available.width - 32), height: min(780, available.height - 56))
            window.setContentSize(size)
            window.contentMinSize = size
            window.contentMaxSize = size
            window.collectionBehavior.insert(.fullScreenNone)
            window.standardWindowButton(.zoomButton)?.isEnabled = false
        }
        let configuration = WKWebViewConfiguration()
        configuration.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: "hh")
        DesktopLanguage.install(in: configuration)
        configuration.setURLSchemeHandler(self, forURLScheme: "hh")
        web = SystemAppearanceWebView(frame: .zero, configuration: configuration); web.navigationDelegate = self
        window.contentView = web
        runtime.onCodexCliProgress = { [weak self] progress in
            guard let self else { return }
            let payload: Any = progress?.payload ?? NSNull()
            guard let data = try? JSONSerialization.data(withJSONObject: payload, options: [.fragmentsAllowed]),
                  let json = String(data: data, encoding: .utf8) else { return }
            self.web.evaluateJavaScript("window.dispatchEvent(new CustomEvent('hh-codex-cli-progress', {detail: \(json)}))", completionHandler: nil)
        }
        web.load(URLRequest(url: location.entry(page: settingsOnly ? "setup-settings" : "setup")))
    }
    func show() {
        NSApplication.shared.setActivationPolicy(.regular); window.center()
        if onLaunchContentReady == nil {
            window.makeKeyAndOrderFront(nil)
            NSApplication.shared.activate(ignoringOtherApps: true)
        } else {
            window.alphaValue = 0
            window.ignoresMouseEvents = true
            window.orderFront(nil)
        }
    }
    func windowWillClose(_ notification: Notification) { accounts.cancelLogin(); runtime.cancelLogin() }
    func close() { web.configuration.userContentController.removeScriptMessageHandler(forName: "hh", contentWorld: .page); if !transferredWindow { window.close() } }
    func hide() { if !transferredWindow { window.orderOut(nil) } }
    func notifyLanguageRestartFailed() {
        web.evaluateJavaScript("window.dispatchEvent(new Event('hh-language-restart-failed'))", completionHandler: nil)
    }
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        guard webView === web, !transferredWindow else { return }
        let entry = location.entry(page: settingsOnly ? "setup-settings" : "setup")
        webContentRecovery.recover(webView, location: location, entry: entry) { [weak self] in
            guard let self, !self.transferredWindow else { return }
            let show = self.onLaunchContentReady
            self.onLaunchContentReady = nil
            show?(self.window)
        }
    }
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        webContentRecovery.finished(navigation, failed: false)
    }
    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        if !transferredWindow { webContentRecovery.finished(navigation, failed: true) }
    }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        if !transferredWindow { webContentRecovery.finished(navigation, failed: true) }
    }
    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        decisionHandler(location.allows(navigationAction.request.url) ? .allow : .cancel)
    }
    func webView(_ webView: WKWebView, start task: any WKURLSchemeTask) {
        do {
            guard let url = task.request.url else { throw DesktopLocationError.invalidBundledAsset }
            let (response, data) = try location.bundledResponse(url, root: runtime.resources.appendingPathComponent("web"))
            task.didReceive(response); task.didReceive(data); task.didFinish()
        } catch { task.didFailWithError(error) }
    }
    func webView(_ webView: WKWebView, stop task: any WKURLSchemeTask) {}
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage, replyHandler: @escaping (Any?, String?) -> Void) {
        guard message.frameInfo.isMainFrame, location.allows(message.frameInfo.request.url),
              let body = message.body as? [String: Any] else { replyHandler(nil, "invalid_request"); return }
        if !settingsOnly, body["method"] as? String == "desktopStatus" {
            Task { replyHandler(["notificationDatabase": await notificationAccessStatusAsync()], nil) }
            return
        }
        if !settingsOnly, body["method"] as? String == "openPermissions" {
            let opened = NSWorkspace.shared.open(URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles")!)
            replyHandler(nil, opened ? nil : "unavailable")
            return
        }
        if body["method"] as? String == "setWindowTheme" {
            guard DesktopWindow.applyWindowTheme(body, to: window) else { replyHandler(nil, "invalid_request"); return }
            replyHandler(NSNull(), nil)
            return
        }
        if body["method"] as? String == "launchContentReady" {
            let show = onLaunchContentReady
            onLaunchContentReady = nil
            show?(window)
            replyHandler(NSNull(), nil)
            return
        }
        if body["method"] as? String == "setDesktopLanguage" {
            guard let value = body["locale"] as? String, let language = DesktopLanguage(rawValue: value) else {
                replyHandler(nil, "invalid_request"); return
            }
            language.save()
            DesktopLanguage.install(in: web.configuration)
            window.title = settingsOnly ? DesktopLanguage.text("hi harness · 执行器设置", "hi harness · Runtime settings") : DesktopLanguage.text("欢迎使用 hi harness", "Welcome to hi harness")
            replyHandler(NSNull(), nil)
            return
        }
        if body["method"] as? String == "restartDesktopForLanguage" {
            guard !busy, let installed = CollectorApp.installed, !installed.quitting else {
                replyHandler(nil, "conflict"); return
            }
            do {
                guard try DesktopLanguage.prepareRestart() else { replyHandler(nil, "conflict"); return }
                replyHandler(NSNull(), nil)
                Task { await installed.restartForLanguage() }
            } catch { replyHandler(nil, "restart_failed") }
            return
        }
        guard body["method"] as? String == "installedSetup", let action = body["action"] as? String else {
            replyHandler(nil, "invalid_request")
            return
        }
        Task {
            do { replyHandler(try await perform(action, body), nil) }
            catch { replyHandler(nil, (error as? BridgeError)?.code ?? (error as? InstalledError)?.errorDescription ?? DesktopLanguage.text("暂时无法完成设置，请检查本地运行日志。", "Could not complete setup. Check the local runtime log.")) }
        }
    }
    private func inspectCodex() async throws -> [String: Any] {
        if let inspection { return try await inspection.value }
        let pending = Task { @MainActor [self] () throws -> [String: Any] in
            let accountStatus: Any = settingsOnly ? ["session": NSNull(), "revision": NSNull()] : try await account(["action": "session"])
            let cli = try await runtime.codexStatus()
            var status: [String: Any] = ["state": "ready", "canRepair": cli.canRepair,
                                         "loginStatus": cli.loginStatus, "reused": cli.loginStatus == "localChatgpt"]
            status["version"] = cli.currentVersion
            if let issue = cli.issue {
                status["state"] = issue == .missing ? "missing" : issue == .loginRequired ? "login" : "failed"
                if issue != .loginRequired { status["detail"] = issue.localizedDescription }
            } else if cli.loginStatus == "localChatgpt" {
                status["detail"] = DesktopLanguage.text("hi harness 的会话保存在独立目录。", "hi harness stores its sessions in a separate directory.")
            } else if !cli.requiresLocalLogin {
                status["detail"] = DesktopLanguage.codexReadyForModels
            }
            var displayed = settings
            displayed.codexPath = cli.selectedPath
            let providers: Any = settingsOnly ? ["items": []] : try await account(["action": "providers"])
            return ["accountStatus": accountStatus, "providers": providers, "settings": try JSONSerialization.jsonObject(with: JSONEncoder().encode(displayed)),
                    "decisionProviders": try runtime.decisionProviders(), "defaults": try JSONSerialization.jsonObject(with: JSONEncoder().encode(defaultDecision)), "codex": status]
        }
        inspection = pending; defer { inspection = nil }
        return try await pending.value
    }
    private func account(_ input: [String: Any]) async throws -> Any {
        let previous = accounts.identity.revision
        let result = try await accounts.perform(input)
        if previous != accounts.identity.revision {
            runtime.updateDiagnosticSession(url: config.url, credential: try? accounts.identity.current())
            try DesktopCollector.endInterval(config)
        }
        return result
    }
    private func perform(_ action: String, _ body: [String: Any]) async throws -> Any {
        if action == "firstRunSettings", !settingsOnly {
            return ["settings": try JSONSerialization.jsonObject(with: JSONEncoder().encode(settings)),
                    "decisionProviders": try runtime.decisionProviders(),
                    "defaults": try JSONSerialization.jsonObject(with: JSONEncoder().encode(defaultDecision))]
        }
        if action == "scanResult", !settingsOnly {
            let input = body["input"] as? [String: Any]
            let codex = input?["kind"] as? String == "codex"
            let pending = codex ? runtime.onboardingScan : runtime.onboardingInstallationsScan
            guard let pending else { return NSNull() }
            let result = try JSONSerialization.jsonObject(with: await pending.value)
            if codex { return result }
            // The pre-login screen only needs availability, never local executable paths.
            guard let status = result as? [String: Any] else { return NSNull() }
            return status.compactMapValues { $0 as? Bool }
        }
        if action == "inspect" { return try await inspectCodex() }
        if action == "loginOptions", !settingsOnly {
            let status = try await account(["action": "session"])
            let providers = try await account(["action": "providers"])
            return ["accountStatus": status, "providers": providers]
        }
        guard !busy else { throw BridgeError(code: "conflict") }
        busy = true; defer { busy = false }
        switch action {
        case "signIn":
            guard !settingsOnly, let input = body["input"] as? [String: Any], let action = input["action"] as? String,
                  ["register", "login", "externalLogin", "local"].contains(action) else { throw BridgeError(code: "invalid_request") }
            let receipt = try await account(input) as? [String: Any]
            let session = try await account(["action": "session"])
            if receipt?["replyStyleUnconfirmed"] as? Bool == true, var status = session as? [String: Any] {
                status["replyStyleUnconfirmed"] = true
                return status
            }
            return session
        case "signOut":
            guard !settingsOnly else { throw BridgeError(code: "invalid_request") }
            return try await account(["action": "logout", "identity": accounts.identity.revision])
        case "repairCodex":
            do {
                try await runtime.installCodexCli()
                if let inspection { _ = try await inspection.value }
                return try await inspectCodex()
            } catch let error as HarnessSetupError {
                throw InstalledError.message(error.code == "codex_release_unavailable" ? DesktopLanguage.text("暂时无法查询 Codex 安装包，请检查网络后重试。", "Could not find the Codex installer. Check your connection and try again.") : DesktopLanguage.text("未能修复 Codex，请检查网络后重试。", "Could not repair Codex. Check your connection and try again."))
            }
        case "loginCodex":
            try await runtime.login(try await runtime.codexStatus().selectedPath, isolated: settings.isolatedCodexHome == true)
            settings.reuseLocalCodexLogin = false
            return try await inspectCodex()
        case "instructions":
            NSWorkspace.shared.open(URL(string: "https://developers.openai.com/codex/cli")!); return ["ok": true]
        case "openLog":
            NSWorkspace.shared.selectFile(runtime.directory.appendingPathComponent("runtime.log").path, inFileViewerRootedAtPath: runtime.directory.path); return ["ok": true]
        case "save":
            guard let input = body["input"] else { throw BridgeError(code: "invalid_request") }
            let value = try JSONDecoder().decode(InstalledSetupSave.self, from: JSONSerialization.data(withJSONObject: input))
            if !settingsOnly {
                runtime.markSetup("save_entered")
                _ = try await account(["action": "session"])
                guard try accounts.identity.current() != nil else { throw BridgeError(code: "unauthenticated") }
                if runtime.usesManagedCodex {
                    let early = try? JSONDecoder().decode(RuntimeCodexStatus.self, from: await runtime.onboardingScan?.value ?? Data())
                    let cli: RuntimeCodexStatus
                    if let early, early.cliAvailability == "available", FileManager.default.isExecutableFile(atPath: early.selectedPath) {
                        cli = early
                    } else {
                        cli = try await runtime.codexStatus()
                    }
                    if cli.installOnFirstLogin && cli.issue == .missing {
                        runtime.onboardingScan = nil
                        try await runtime.installCodexCli()
                    }
                }
            }
            var updated = value.settings
            updated.isolatedCodexHome = value.settings.isolatedCodexHome ?? settings.isolatedCodexHome
            updated.reuseLocalCodexLogin = settings.reuseLocalCodexLogin
            if updated.isolatedCodexHome == true && settings.isolatedCodexHome != true {
                updated.reuseLocalCodexLogin = false
            } else if updated.isolatedCodexHome != true {
                updated.reuseLocalCodexLogin = nil
            }
            let restore = try await runtime.save(updated, token: value.token, completeFirstRun: !settingsOnly)
            settings = updated
            try await onSave()
            hide()
            showCodexRestoreResult(restore)
            return ["ok": true]
        default: throw BridgeError(code: "invalid_request")
        }
    }
}

private func installedRuntimeMessage(_ error: Error) -> String {
    if let message = (error as? InstalledError)?.errorDescription { return message }
    NSLog("Installed Runtime operation failed: %@", error.localizedDescription)
    return DesktopLanguage.text("无法完成操作。请查看运行日志后重试。", "Could not complete the operation. Check the runtime log and try again.")
}

@MainActor private func showCodexRestoreResult(_ restore: CodexRestoreResult?) {
    if let restore, restore.restored != 0 || restore.remaining != 0 {
        let alert = NSAlert()
        alert.messageText = restore.remaining == 0 ? DesktopLanguage.text("已恢复 Codex 会话", "Codex sessions restored") : DesktopLanguage.text("隔离已关闭，部分旧会话尚未确认恢复", "Isolation is off. Some session restores are unconfirmed.")
        if let restored = restore.restored, let remaining = restore.remaining {
            alert.informativeText = remaining == 0
                ? DesktopLanguage.text("已恢复 \(restored) 条由 hi harness 归档的会话。显示时间取决于 Codex 客户端的侧栏同步。", "hi harness restored \(restored) sessions it had archived. They appear when Codex refreshes its sidebar.")
                : DesktopLanguage.text("已恢复 \(restored) 条，还有 \(remaining) 条待核对，可在 Codex 的归档列表查看。", "hi harness restored \(restored) sessions. Check \(remaining) remaining sessions in Codex’s archive.")
        } else {
            alert.informativeText = DesktopLanguage.text("可在 Codex 的归档列表查看旧会话。", "View older sessions in the Codex archive.")
        }
        alert.addButton(withTitle: DesktopLanguage.text("关闭", "Close"))
        alert.runModal()
    }
}

@MainActor final class InstalledApplication: NSObject, NSApplicationDelegate {
    private enum StartupProgress { case indeterminate, fraction(Double) }
    let runtime: BundledRuntime
    private let updates: DesktopUpdates
    private var setup: InstalledSetup?
    private var desktop: DesktopWindow?
    private var config: CollectorConfig?
    private(set) var quitting = false
    private var readyToQuit = false
    private var switchingIsolation = false
    private var codexUpdate: Task<Void, Error>?
    private var startupPanel: NSPanel?
    private var startupAnimation: Timer?
    private var startupStatus: NSTextField?
    private var startupProgress: NSProgressIndicator?
    private var startupYieldedFocus = false
    private var storageStartupPanelShown = false
    init(resources: URL, directory: URL) { runtime = BundledRuntime(resources: resources, directory: directory); updates = DesktopUpdates(resources: resources, directory: directory); super.init() }
    func launch() {
        NSApplication.shared.delegate = self
        updates.canNotify = { false }
        updates.onInstallReady = { [weak self] in
            guard let self else { throw BridgeError(code: "unavailable") }
            try await self.quitForUpdate()
        }
        DesktopWindow.installMenu(updates: updates, logDirectory: runtime.directory)
    }
    func application(_ application: NSApplication, open urls: [URL]) {
        CollectorApp.petAppLink?.application(application, open: urls)
    }
    func applicationDidFinishLaunching(_ notification: Notification) {
        NSWorkspace.shared.notificationCenter.addObserver(self, selector: #selector(workspaceDidActivate(_:)),
            name: NSWorkspace.didActivateApplicationNotification, object: nil)
        startWithLoading()
    }

    private func startWithLoading() {
        showStartupPanel()
        runtime.onCodexCliProgress = { [weak self] progress in self?.updateStartupCodexProgress(progress) }
        runtime.onStorageStartupProgress = { [weak self] progress, elapsed in
            self?.updateStorageStartupProgress(progress, elapsed: elapsed)
        }
        Task { [weak self] in
            guard let self else { return }
            do {
                let settings = try runtime.launchSettings()
                if settings == nil || settings?.firstRunSetupPending == true {
                    updateStartupStatus(DesktopLanguage.startupPreparingSetup, progress: .indeterminate)
                    runtime.beginOnboardingScan()
                    config = try await runtime.start()
                    guard !quitting else { return }
                    try showSetup(runtime.readSettings())
                } else {
                    try await startDesktop()
                }
                updates.start()
            } catch {
                if !quitting { startupFailed(error) }
            }
        }
    }
    private func showStartupPanel() {
        let panel = NSPanel(contentRect: NSRect(x: 0, y: 0, width: 160, height: 176),
                            styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = false
        panel.level = .floating
        // The initial presentation also has to work when macOS declines app activation.
        panel.hidesOnDeactivate = false
        panel.isMovable = true
        let icon = NSImageView()
        icon.imageScaling = .scaleProportionallyUpOrDown
        icon.translatesAutoresizingMaskIntoConstraints = false
        NSLayoutConstraint.activate([
            icon.widthAnchor.constraint(equalToConstant: 144),
            icon.heightAnchor.constraint(equalToConstant: 144),
        ])
        let label = NSTextField(labelWithString: DesktopLanguage.startupTitle)
        label.textColor = .labelColor
        label.font = .systemFont(ofSize: 13, weight: .semibold)
        label.translatesAutoresizingMaskIntoConstraints = false
        let badge = NSVisualEffectView()
        badge.translatesAutoresizingMaskIntoConstraints = false
        badge.material = .popover
        badge.blendingMode = .behindWindow
        badge.state = .active
        badge.wantsLayer = true
        badge.layer?.cornerRadius = 7
        badge.layer?.masksToBounds = true
        badge.addSubview(label)
        NSLayoutConstraint.activate([
            label.topAnchor.constraint(equalTo: badge.topAnchor, constant: 3),
            label.bottomAnchor.constraint(equalTo: badge.bottomAnchor, constant: -3),
            label.leadingAnchor.constraint(equalTo: badge.leadingAnchor, constant: 6),
            label.trailingAnchor.constraint(equalTo: badge.trailingAnchor, constant: -6),
        ])
        let content = StartupPanelView(frame: NSRect(origin: .zero, size: panel.frame.size))
        content.addSubview(icon)
        content.addSubview(badge)
        NSLayoutConstraint.activate([
            icon.centerXAnchor.constraint(equalTo: content.centerXAnchor),
            icon.topAnchor.constraint(equalTo: content.topAnchor, constant: 4),
            badge.topAnchor.constraint(equalTo: icon.bottomAnchor, constant: 5),
            badge.centerXAnchor.constraint(equalTo: content.centerXAnchor),
        ])
        let progress = NSProgressIndicator()
        progress.style = .bar
        progress.minValue = 0; progress.maxValue = 1
        progress.wantsLayer = true
        if let tint = CIFilter(name: "CIColorMonochrome") {
            tint.setValue(CIColor(red: 0.57, green: 0.72, blue: 0.84), forKey: kCIInputColorKey)
            tint.setValue(1.0, forKey: kCIInputIntensityKey)
            progress.contentFilters = [tint]
        }
        progress.isHidden = true
        progress.translatesAutoresizingMaskIntoConstraints = false
        content.addSubview(progress)
        NSLayoutConstraint.activate([
            progress.widthAnchor.constraint(equalToConstant: 280),
            progress.centerXAnchor.constraint(equalTo: content.centerXAnchor),
            progress.topAnchor.constraint(equalTo: badge.bottomAnchor, constant: 8),
        ])
        startupStatus = label
        startupProgress = progress
        panel.contentView = content
        startupPanel = panel
        startupYieldedFocus = false
        let pointer = NSEvent.mouseLocation
        if let screen = NSScreen.screens.first(where: { $0.frame.contains(pointer) }) ?? NSScreen.main {
            let bounds = screen.visibleFrame
            panel.setFrameOrigin(NSPoint(
                x: (bounds.midX - panel.frame.width / 2).rounded(),
                y: (bounds.midY - panel.frame.height / 2).rounded()
            ))
        }
        configureStartupAnimation(icon)
        content.layoutSubtreeIfNeeded()
        panel.alphaValue = 0
        panel.orderFrontRegardless()
        panel.displayIfNeeded()
        NSAnimationContext.runAnimationGroup { context in
            context.duration = NSWorkspace.shared.accessibilityDisplayShouldReduceMotion ? 0 : 0.5
            context.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
            panel.animator().alphaValue = 1
        }
        if let duration = CollectorApp.startupElapsedTime() {
            NSLog("hi harness startup Pet displayed: %d ms", duration)
        }
    }
    private func updateStartupCodexProgress(_ progress: CodexCliProgress?) {
        guard let progress else {
            updateStartupStatus(DesktopLanguage.startupTitle)
            return
        }
        if progress.phase == .downloading, let received = progress.receivedBytes, let total = progress.totalBytes, total > 0 {
            let fraction = min(1, max(0, Double(received) / Double(total)))
            let format = ByteCountFormatter()
            format.countStyle = .file; format.allowedUnits = [.useMB]
            let text = DesktopLanguage.codexStartupDownloading(percent: Int(fraction * 100),
                received: format.string(fromByteCount: Int64(received)), total: format.string(fromByteCount: Int64(total)))
            updateStartupStatus(text, progress: .fraction(fraction))
        } else {
            switch progress.phase {
            case .checking, .downloading: updateStartupStatus(DesktopLanguage.codexStartupChecking, progress: .indeterminate)
            case .verifying: updateStartupStatus(DesktopLanguage.codexStartupVerifying, progress: .indeterminate)
            case .installing, .activating: updateStartupStatus(DesktopLanguage.codexStartupInstalling, progress: .indeterminate)
            }
        }
    }
    private func updateStartupStatus(_ text: String, progress: StartupProgress? = nil) {
        guard let panel = startupPanel, let label = startupStatus, let bar = startupProgress else { return }
        label.stringValue = text
        bar.isHidden = progress == nil
        switch progress {
        case .indeterminate:
            bar.isIndeterminate = true
            bar.startAnimation(nil)
        case .fraction(let value):
            bar.stopAnimation(nil)
            bar.isIndeterminate = false
            bar.doubleValue = value
        case nil:
            bar.stopAnimation(nil)
        }
        let width = max(progress == nil ? 160 : 360, ceil(label.intrinsicContentSize.width) + 48)
        let height: CGFloat = progress == nil ? 176 : 218
        let frame = panel.frame
        if frame.width != width || frame.height != height {
            panel.setFrame(NSRect(x: frame.midX - width / 2, y: frame.maxY - height, width: width, height: height), display: true)
        }
        panel.contentView?.layoutSubtreeIfNeeded()
        panel.displayIfNeeded()
    }
    private func updateStorageStartupProgress(_ progress: RuntimeStartupMigrationProgress?, elapsed: Int) {
        guard let progress else {
            if storageStartupPanelShown { dismissStartupPanel() }
            else { updateStartupStatus(DesktopLanguage.startupTitle) }
            storageStartupPanelShown = false
            return
        }
        if startupPanel == nil {
            showStartupPanel()
            storageStartupPanelShown = true
        }
        let text: String
        switch progress.phase {
        case .schema: text = DesktopLanguage.text("正在升级存储结构…", "Upgrading storage schema…")
        case .copy: text = DesktopLanguage.text("正在复制存储…", "Copying storage…")
        case .check: text = DesktopLanguage.text("正在检查存储…", "Checking storage…")
        case .verify: text = DesktopLanguage.text("正在核对存储数据…", "Verifying storage data…")
        }
        if let completed = progress.completed, let total = progress.total, total > 0 {
            updateStartupStatus("\(text) \(completed)/\(total)", progress: .fraction(min(1, Double(completed) / Double(total))))
        } else {
            let time = DesktopLanguage.text("\(elapsed) 秒", "\(elapsed)s")
            let count = progress.completed.map { " \($0)" } ?? ""
            updateStartupStatus("\(text)\(count) · \(time)", progress: .indeterminate)
        }
    }
    private func configureStartupAnimation(_ icon: NSImageView) {
        let cachedFile = StartupPetAnimation.cacheURL(collector: runtime.directory.appendingPathComponent("collector"))
        let cached = (try? Data(contentsOf: cachedFile)).flatMap {
            try? JSONDecoder().decode(StartupPetAnimation.self, from: $0)
        }
        let frames: [NSImage]
        let clip: PetClip
        if let cached, let images = try? cached.images() {
            frames = images
            clip = PetClip(frames: Array(images.indices), durationsMs: cached.durationsMs)
        } else {
            let bundle = runtime.resources.appendingPathComponent("companion/default-pet")
            guard let resource = try? PetResource.bundled(at: bundle) else { return }
            var choices = PetMotionChoices()
            let selected = choices.choose(.waiting, definition: resource.definition, at: 0)
            frames = selected.frames.map { resource.cells[resource.definition.cell($0, in: selected)] }
            clip = PetClip(frames: Array(frames.indices), durationsMs: selected.durationsMs)
        }
        icon.image = frames[clip.frames[0]]
        guard !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion else { return }
        let started = ProcessInfo.processInfo.systemUptime
        let timer = Timer(timeInterval: 1 / 30, repeats: true) { [weak icon] _ in
            guard let icon else { return }
            let image = frames[clip.frame(at: ProcessInfo.processInfo.systemUptime - started)]
            if icon.image !== image { icon.image = image }
        }
        RunLoop.main.add(timer, forMode: .common)
        startupAnimation = timer
    }
    private func dismissStartupPanel() {
        startupAnimation?.invalidate(); startupAnimation = nil
        startupPanel?.orderOut(nil); startupPanel = nil
        startupStatus = nil; startupProgress = nil
    }
    private func revealStartupWindow(_ window: NSWindow) {
        guard let startupPanel, !quitting else { return }
        if let screen = startupPanel.screen {
            let bounds = screen.visibleFrame
            window.setFrameOrigin(NSPoint(
                x: (bounds.midX - window.frame.width / 2).rounded(),
                y: (bounds.midY - window.frame.height / 2).rounded()
            ))
        }
        window.alphaValue = 0
        window.ignoresMouseEvents = false
        if startupYieldedFocus {
            window.orderBack(nil)
        } else {
            window.makeKeyAndOrderFront(nil)
            window.orderFrontRegardless()
        }
        dismissStartupPanel()
        NSAnimationContext.runAnimationGroup { context in
            context.duration = NSWorkspace.shared.accessibilityDisplayShouldReduceMotion ? 0 : 0.5
            context.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
            window.animator().alphaValue = 1
        }
    }
    private func startupFailed(_ error: Error) {
        dismissStartupPanel()
        let alert = NSAlert()
        alert.messageText = DesktopLanguage.text("hi harness 启动失败", "hi harness could not start")
        alert.informativeText = installedRuntimeMessage(error)
        alert.addButton(withTitle: DesktopLanguage.text("重试", "Try again"))
        alert.addButton(withTitle: DesktopLanguage.text("退出", "Quit"))
        let logFile = runtime.directory.appendingPathComponent("runtime.log")
        if FileManager.default.fileExists(atPath: logFile.path) {
            alert.addButton(withTitle: DesktopLanguage.text("在 Finder 中显示运行日志", "Show runtime log in Finder"))
        }
        NSApp.activate(ignoringOtherApps: true)
        var response = alert.runModal()
        while response == .alertThirdButtonReturn {
            NSWorkspace.shared.selectFile(logFile.path, inFileViewerRootedAtPath: runtime.directory.path)
            response = alert.runModal()
        }
        if response == .alertFirstButtonReturn {
            Task {
                await desktop?.stopCollector()
                do {
                    try await runtime.stop()
                    config = nil
                    startWithLoading()
                    setup?.close(); setup = nil
                    desktop?.close(); desktop = nil
                } catch { present(error) }
            }
        } else { NSApp.terminate(nil) }
    }
    private func showSetup(_ settings: InstalledSettings, settingsOnly: Bool = false) throws {
        setup?.close()
        guard let config else { throw InstalledError.message(DesktopLanguage.text("请先启动本地账号服务。", "Start the local account service first.")) }
        setup = try InstalledSetup(runtime: runtime, settings: settings, defaultDecision: try runtime.decisionDefaults(), settingsOnly: settingsOnly, config: config) { [weak self] in
            try await self?.startDesktop(fromSetup: !settingsOnly)
        }
        if startupPanel != nil {
            setup?.onLaunchContentReady = { [weak self] in self?.revealStartupWindow($0) }
        }
        setup?.show()
    }
    private func openSettings() async {
        guard !switchingIsolation else { return }
        do {
            if config == nil { config = try await runtime.start(setup: true) }
            try showSetup(runtime.readSettings(), settingsOnly: desktop != nil)
        } catch { present(error) }
    }
    private func setCodexIsolation(_ enabled: Bool) async throws {
        guard !switchingIsolation, !quitting else { throw BridgeError(code: "conflict") }
        switchingIsolation = true; defer { switchingIsolation = false }
        setup?.close(); setup = nil
        let restore = try await runtime.setCodexIsolation(enabled)
        desktop?.codexIsolation = enabled
        do { try await startDesktop(initialPage: "models") }
        catch { throw BridgeError(code: "codex_isolation_restart_failed") }
        showCodexRestoreResult(restore)
    }
    private func startDesktop(initialPage: String = "chat", fromSetup: Bool = false) async throws {
        desktop?.onFirstDesktopPaint = nil
        await desktop?.stopCollector()
        if !fromSetup { try await runtime.stop() }
        let config: CollectorConfig
        var startupWarnings: [String] = []
        guard !quitting else { return }
        do {
            if fromSetup, let existing = self.config {
                config = existing
                runtime.markSetup("existing_worker_reused")
            }
            else { config = try await runtime.start() }
        }
        catch {
            guard !quitting else { return }
            try await runtime.stop()
            // A broken execution/model configuration must not lock users out of their account and history.
            // The failed owned service has already stopped; setup starts neither a model nor a task.
            config = try await runtime.start(setup: true)
            startupWarnings.append("runtime_configuration_unavailable")
        }
        guard !quitting else { return }
        self.config = config
        let resolvedSettings = try runtime.readSettings()
        // Rebuild the native transport when the owned service restarts; it retains server history.
        let window = DesktopWindow(config: config, location: try DesktopLocation(arguments: []), initialPage: initialPage, requiresLogin: true, startupWarnings: runtime.warnings.filter { $0 != "codex_missing" } + startupWarnings, updates: updates)
        window.ownsManagementTarget = { [runtime] target in runtime.ownsManagementTarget(target) }
        window.codexCliProgress = runtime.codexCliProgress
        window.onFinishOnboarding = { [runtime] in try await runtime.finishOnboarding() }
        window.onMonitoring = { [runtime] incident in runtime.reportIncident(incident) }
        window.onDiagnosticSessionChanged = { [runtime] credential in runtime.updateDiagnosticSession(url: config.url, credential: credential) }
        window.onSettings = { [weak self] in Task { await self?.openSettings() } }
        window.storageDirectory = runtime.directory
        window.onStorageInstances = { [runtime] command, current in
            try await runtime.storageInstances(command, stillCurrent: current)
        }
        window.codexIsolation = resolvedSettings.isolatedCodexHome
        window.onApplyEmbeddingSettings = { [weak self] in
            guard let self, !self.switchingIsolation, !self.quitting else { throw BridgeError(code: "conflict") }
            self.switchingIsolation = true
            defer { self.switchingIsolation = false }
            try await self.startDesktop(initialPage: "memory-store")
        }
        window.onSetCodexIsolation = { [weak self] enabled in
            guard let self else { throw BridgeError(code: "unavailable") }
            try await self.setCodexIsolation(enabled)
        }
        window.onPreviewCodexArchive = { [runtime] in try await runtime.previewOldCodexThreads() }
        window.onConfirmCodexArchive = { [runtime] ids in try await runtime.archiveOldCodexThreads(ids) }
        window.onCodexAccountChange = { [runtime] mode, key, waitForActivation, current in
            try await runtime.changeCodexAccount(mode, key: key, waitForActivation: waitForActivation, stillCurrent: current)
        }
        window.onCancelCodexLogin = { [runtime] in runtime.cancelLogin() }
        window.checkCodexConnection = runtime.usesManagedCodex
        window.onCheckCodexHealth = { [runtime] in try await runtime.runningCodexHealth() }
        runtime.onCodexCliProgress = { [weak window] in window?.codexCliProgress = $0 }
        runtime.onCodexCliApplied = { [weak window] warning in
            window?.codexWarning = warning
            window?.publishCodexCliApplied()
        }
        let previous = desktop
        desktop = window
        updates.canNotify = { [weak window] in window?.isUpdateWindowActive == true }
        if startupPanel != nil {
            window.onLaunchContentReady = { [weak self] in self?.revealStartupWindow($0) }
        }
        if fromSetup, let source = setup {
            window.onboardingInstallationsScan = runtime.onboardingInstallationsScan
            runtime.onboardingInstallationsScan = nil
            window.onboardingScan = runtime.onboardingScan
            runtime.onboardingScan = nil
            let reveal = window.onLaunchContentReady
            window.onLaunchContentReady = { visible in source.close(); reveal?(visible) }
            source.transferredWindow = true
            window.show(reusing: source.window)
            self.setup = nil
        } else { window.show() }
        previous?.close()
        updates.windowOpened()
        runtime.onStorageDesktopRestart = { [weak self] in
            Task { await self?.restartDesktop(forLanguage: false) }
        }
        runtime.onUnexpectedExit = { [weak self] in
            guard let self, !self.quitting else { return }
            self.present(InstalledError.message(DesktopLanguage.text("本地服务已退出。请重新启动 hi harness。", "The local service exited. Restart hi harness.")))
        }
    }
    private func present(_ error: Error) { let alert = NSAlert(); alert.messageText = "hi harness"; alert.informativeText = installedRuntimeMessage(error); alert.addButton(withTitle: DesktopLanguage.text("关闭", "Close")); alert.runModal() }
    func applicationDidBecomeActive(_ notification: Notification) {
        if !quitting, let startupPanel {
            startupYieldedFocus = false
            startupPanel.orderFrontRegardless()
        }
        if desktop?.isUpdateWindowActive == true { updates.windowOpened() }
    }
    @objc private func workspaceDidActivate(_ notification: Notification) {
        guard let startupPanel,
              let app = notification.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication,
              app.processIdentifier != ProcessInfo.processInfo.processIdentifier else { return }
        startupYieldedFocus = true
        startupPanel.orderOut(nil)
    }
    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        if let startupPanel {
            startupYieldedFocus = false
            startupPanel.orderFrontRegardless()
            return true
        }
        if let desktop { return desktop.applicationShouldHandleReopen(sender, hasVisibleWindows: flag) }
        setup?.show()
        return true
    }
    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
        // 启动浮层失焦时会隐藏，主窗口或设置窗口仍在加载。
        startupPanel == nil && desktop == nil
    }
    private func prepareToQuit() async throws {
        NSApp.hide(nil)
        NSLog("hi harness quit: windows hidden before disconnect")
        updates.stop()
        dismissStartupPanel()
        desktop?.closeSync()
        runtime.cancelLogin()
        _ = await codexUpdate?.result
        await EgoLiteInstaller.shared.waitForInstallation()
        await desktop?.stopCollector()
        try await runtime.stop()
    }

    private func cancelDesktopRestart(notifyLanguage: Bool = true) {
        guard DesktopRelaunch.cancel(), notifyLanguage else { return }
        desktop?.notifyLanguageRestartFailed()
        setup?.notifyLanguageRestartFailed()
    }

    func restartForLanguage() async {
        await restartDesktop(forLanguage: true)
    }

    func restartDesktop(forLanguage: Bool = true) async {
        guard !quitting else {
            if forLanguage { cancelDesktopRestart() }
            return
        }
        quitting = true
        do {
            try await prepareToQuit()
            if !forLanguage {
                guard try DesktopRelaunch.prepare(arguments: ["--data-directory", runtime.directory.path]) else {
                    throw BridgeError(code: "conflict")
                }
            }
        } catch {
            quitting = false
            NSApp.unhideWithoutActivation()
            updates.start()
            cancelDesktopRestart(notifyLanguage: forLanguage)
            present(error)
            return
        }
        // AppKit's deferred termination spins a nested run loop. Finish async cleanup first.
        readyToQuit = true
        NSApp.terminate(nil)
    }

    private func quitForUpdate() async throws {
        guard !quitting, !DesktopRelaunch.pending else { throw BridgeError(code: "conflict") }
        quitting = true
        do { try await prepareToQuit() }
        catch {
            quitting = false
            NSApp.unhideWithoutActivation()
            updates.start()
            throw error
        }
        do { try updates.launchInstaller() }
        catch { updates.cancelInstall(error); present(error) }
        // AppKit can spin a nested run loop during terminateLater. Finish async work first.
        readyToQuit = true
        NSApp.terminate(nil)
    }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        if readyToQuit { return .terminateNow }
        if quitting { return .terminateCancel }
        // Once startup cleanup and log draining are done, AppKit can exit synchronously.
        if setup == nil, desktop == nil, runtime.isStopped { return .terminateNow }
        quitting = true
        Task {
            do {
                try await prepareToQuit()
                // AppKit can ask the delegate again when acting on this reply.
                readyToQuit = true
                sender.reply(toApplicationShouldTerminate: true)
            } catch {
                quitting = false
                NSApp.unhideWithoutActivation()
                updates.start()
                cancelDesktopRestart()
                present(error)
                sender.reply(toApplicationShouldTerminate: false)
            }
        }
        return .terminateLater
    }
}
