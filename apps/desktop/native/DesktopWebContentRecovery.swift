import AppKit
import WebKit

// Each window has its own retry budget. A successful first paint does not rule out a crash loop.
@MainActor final class DesktopWebContentRecovery: NSObject {
    private var lastReload: TimeInterval?
    private var retry: (() -> Void)?
    private var attempt: WKNavigation?
    private var onFailure: (() -> Void)?

    func recover(_ web: WKWebView, location: DesktopLocation, entry: URL,
                 now: TimeInterval = ProcessInfo.processInfo.systemUptime, reveal: @escaping () -> Void) {
        guard retry == nil else { return }
        attempt = nil
        onFailure = nil
        if let lastReload, now - lastReload < 30 {
            prompt(web, location: location, entry: entry, reveal: reveal)
            return
        }
        lastReload = now
        let reload = location.allows(web.url) ? web.reload() : nil
        attempt = reload ?? web.load(URLRequest(url: entry))
        guard attempt != nil else {
            prompt(web, location: location, entry: entry, reveal: reveal)
            return
        }
        onFailure = { [weak self, weak web] in
            guard let self, let web else { return }
            self.prompt(web, location: location, entry: entry, reveal: reveal)
        }
    }

    func finished(_ navigation: WKNavigation?, failed: Bool) {
        guard let navigation, navigation === attempt else { return }
        let failure = onFailure
        attempt = nil
        onFailure = nil
        if failed { failure?() }
    }

    private func prompt(_ web: WKWebView, location: DesktopLocation, entry: URL, reveal: @escaping () -> Void) {
        // The page cannot draw its own recovery UI while WebContent is down.
        let title = DesktopLanguage.text("页面意外关闭。", "The page closed unexpectedly.")
        let button = NSButton(title: DesktopLanguage.text("重新加载页面", "Reload Page"),
                              target: self, action: #selector(retryLoad))
        button.keyEquivalent = "\r"
        let prompt = NSStackView(views: [NSTextField(labelWithString: title), button])
        prompt.orientation = .vertical
        prompt.edgeInsets = NSEdgeInsets(top: 20, left: 28, bottom: 20, right: 28)
        prompt.wantsLayer = true
        let background = web.window?.backgroundColor ?? NSColor.windowBackgroundColor
        (web.window?.effectiveAppearance ?? web.effectiveAppearance).performAsCurrentDrawingAppearance {
            prompt.layer?.backgroundColor = background.withAlphaComponent(1).cgColor
        }
        prompt.translatesAutoresizingMaskIntoConstraints = false
        let content = web.window?.contentView ?? web
        content.addSubview(prompt)
        NSLayoutConstraint.activate([
            prompt.centerXAnchor.constraint(equalTo: content.centerXAnchor),
            prompt.centerYAnchor.constraint(equalTo: content.centerYAnchor),
        ])
        retry = { [weak self, weak prompt, weak web] in
            prompt?.removeFromSuperview()
            guard let self, let web else { return }
            self.lastReload = nil
            self.recover(web, location: location, entry: entry, reveal: reveal)
        }
        reveal()
        web.window?.makeFirstResponder(button)
    }

    @objc private func retryLoad() {
        let reload = retry
        retry = nil
        reload?()
    }
}
