import Foundation
import AppKit
import ImageIO
import WebKit

struct BridgeError: Error { let code: String }
@main struct AttachmentChecks {
    @MainActor static func main() async throws {
        let manager = FileManager.default
        let root = manager.temporaryDirectory.appendingPathComponent("hh-attachment-test-" + UUID().uuidString)
        let outside = root.appendingPathExtension("outside")
        try manager.createDirectory(at: root, withIntermediateDirectories: true)
        try manager.createDirectory(at: outside, withIntermediateDirectories: true)
        defer { try? manager.removeItem(at: root); try? manager.removeItem(at: outside) }
        let gif = Data(base64Encoded: "R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7")!
        let saved = try DesktopAttachmentFile.save(gif, name: "动画 [1] #?.gif", root: root)
        precondition(saved["kind"] == "image")
        let stored = try DesktopAttachmentFile.read(URL(fileURLWithPath: saved["path"]!), root: root)
        let mime = try DesktopAttachmentFile.image(stored)
        precondition(stored == gif && mime == "image/gif")
        let board = NSPasteboard.withUniqueName()
        defer { board.releaseGlobally() }
        try DesktopAttachmentFile.copyImage(gif, to: board)
        precondition(board.data(forType: NSPasteboard.PasteboardType("com.compuserve.gif")) == gif)
        precondition(board.data(forType: .tiff) != nil)
        do { try DesktopAttachmentFile.copyImage(Data("invalid".utf8), to: board); fatalError("expected rejection") } catch {}
        precondition(board.data(forType: NSPasteboard.PasteboardType("com.compuserve.gif")) == gif)
        let document = try DesktopAttachmentFile.save(Data("hello".utf8), name: "../notes.txt", root: root)
        precondition(document["name"] == "notes.txt" && document["kind"] == "file")
        func rejects(_ operation: () throws -> Void) {
            do { try operation(); fatalError("expected rejection") } catch {}
        }
        rejects { _ = try DesktopAttachmentFile.save(Data(repeating: 0, count: DesktopAttachmentFile.limit + 1), name: "large.bin", root: root) }
        rejects { _ = try DesktopAttachmentFile.save(Data(), name: "bad\nname", root: root) }
        let secret = outside.appendingPathComponent("outside.gif")
        try gif.write(to: secret)
        rejects { _ = try DesktopAttachmentFile.read(secret, root: root) }
        let link = root.appendingPathComponent("link.gif")
        try manager.createSymbolicLink(at: link, withDestinationURL: secret)
        rejects { _ = try DesktopAttachmentFile.read(link, root: root) }
        try manager.removeItem(at: root.appendingPathComponent(".hh-attachments"))
        try manager.createSymbolicLink(at: root.appendingPathComponent(".hh-attachments"), withDestinationURL: outside)
        rejects { _ = try DesktopAttachmentFile.save(gif, name: "escape.gif", root: root) }
        let outsideFiles = try manager.contentsOfDirectory(atPath: outside.path)
        precondition(outsideFiles == ["outside.gif"])
        let english = CommandLine.arguments.contains("en")
        _ = NSApplication.shared
        NSApp.setActivationPolicy(.accessory)
        let preview = try DesktopImagePreview(data: gif, title: "preview.gif") {}
        defer { preview.close() }
        let window = preview.window!
        let web = window.contentView as! DesktopWebView
        let deadline = ContinuousClock.now + .seconds(10)
        while (try? await web.evaluateJavaScript("document.getElementById('image')?.naturalWidth === 1")) as? Bool != true {
            precondition(ContinuousClock.now < deadline, "image preview did not load")
            try await Task.sleep(for: .milliseconds(50))
        }
        // A manually themed title bar must not mask changes to the system appearance.
        let originalAppearance = NSApp.appearance
        defer { NSApp.appearance = originalAppearance }
        for dark in [false, true, false] {
            window.appearance = NSAppearance(named: dark ? .aqua : .darkAqua)
            NSApp.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
            let until = ContinuousClock.now + .seconds(3)
            while (try await web.evaluateJavaScript("matchMedia('(prefers-color-scheme: dark)').matches") as? Bool) != dark {
                precondition(ContinuousClock.now < until, "WebKit followed the window instead of the system")
                try await Task.sleep(for: .milliseconds(30))
            }
        }
        let language = try await web.evaluateJavaScript("document.documentElement.lang") as? String
        precondition(language == (english ? "en" : "zh-CN"))
        let labels = try await web.evaluateJavaScript("[document.querySelector('img').alt, ...[...document.querySelectorAll('[aria-label]')].map(el => el.getAttribute('aria-label'))]") as! [String]
        precondition(labels == (english
            ? ["Image preview", "Image zoom", "Zoom out", "Actual size", "Zoom in", "Fit to window"]
            : ["图片预览", "图片缩放", "缩小", "原始大小", "放大", "适应窗口"]))
        let percent = try await web.evaluateJavaScript("document.querySelectorAll('nav button')[2].click(); document.getElementById('percent').textContent") as? String
        precondition(percent == "125%")
        let reset = try await web.evaluateJavaScript("document.getElementById('percent').click(); document.getElementById('percent').textContent") as? String
        precondition(reset == "100%")
        let menu = NSMenu()
        let event = NSEvent.mouseEvent(with: .rightMouseDown, location: .zero, modifierFlags: [],
            timestamp: 0, windowNumber: window.windowNumber, context: nil, eventNumber: 0,
            clickCount: 1, pressure: 1)!
        web.willOpenMenu(menu, with: event)
        precondition(menu.items.map(\.title) == (english ? ["Copy Image", "Save As…"] : ["复制图片", "另存为…"]))
        print("native image preview \(language!): labels passed, zoom 125% → 100%, context menu \(menu.items.map(\.title).joined(separator: ", "))")
        print("attachments: original GIF bytes, file import, size limits and workspace containment passed")
    }
}
