import Foundation

struct CompanionPetDock {
    private var expandedForOverlap = false

    mutating func isCompact(pet: CGRect?, messages: [CGRect], canDock: Bool) -> Bool {
        let overlaps = pet.map { frame in messages.contains { $0.intersects(frame) } } ?? false
        if !overlaps { expandedForOverlap = false }
        return canDock && overlaps && !expandedForOverlap
    }

    mutating func expand() {
        expandedForOverlap = true
    }
}

struct CompanionPresentation: Codable, Equatable {
    let source: String
    let conversationTitle: String?
    let variant: String
}

struct CompanionItem: Codable, Identifiable, Equatable {
    let key: String
    let kind: String
    let conversationId: String
    let goalId: String?
    let runId: String?
    let approvalId: String?
    let title: String
    var summary: String
    let createdAt: String
    let requiresAction: Bool
    let systemNotification: Bool
    var sourceLabel: String? = nil
    var messageId: String? = nil
    var seen: Bool? = nil
    var conversationPurpose: String? = nil
    var outputRequestId: String? = nil
    var outputChannels: [String]? = nil
    var presentation: CompanionPresentation? = nil
    var displaySource: String {
        guard let presentation else { return sourceLabel ?? (goalId == nil ? DesktopLanguage.text("主聊", "Main Chat") : "Goal") }
        let name = presentation.conversationTitle ?? ""
        switch presentation.source {
        case "main": return DesktopLanguage.text("主聊", "Main Chat")
        case "side": return name.isEmpty ? DesktopLanguage.text("旁聊", "Side chat") : DesktopLanguage.text("旁聊：\(name)", "Side chat: \(name)")
        case "goal": return name.isEmpty ? DesktopLanguage.text("目标", "Goal") : DesktopLanguage.text("目标：\(name)", "Goal: \(name)")
        default: return sourceLabel ?? ""
        }
    }
    var displayTitle: String {
        switch presentation?.variant {
        case "approval": return DesktopLanguage.text("需要你确认", "Approval required")
        case "failed": return DesktopLanguage.text("这次处理没有完成", "Run failed")
        case "reply": return DesktopLanguage.text("回复已准备好", "Reply ready")
        case "result": return DesktopLanguage.text("结果已准备好", "Result ready")
        case "goal-update": return DesktopLanguage.text("目标有新进展", "Goal updated")
        case "message": return DesktopLanguage.text("有新消息", "New message")
        default: return title
        }
    }
    var displaySummary: String {
        switch presentation?.variant {
        case "approval": return DesktopLanguage.text("查看审批请求，然后决定是否允许。", "Review the request and decide whether to approve it.")
        case "failed": return DesktopLanguage.text("打开会话查看失败原因。", "Open the conversation for details.")
        default: return summary
        }
    }
    var id: String { key }
    var systemKey: String { "system:" + key }
    var canDismiss: Bool { kind == "failed" || kind == "unknown" }
    var symbol: String {
        switch kind {
        case "approval": return "hand.raised"
        case "unknown": return "questionmark.circle"
        case "failed": return "exclamationmark.circle"
        default: return "checkmark"
        }
    }
}
extension CompanionItem {
    var approvalPath: String? {
        guard kind == "approval", requiresAction, approvalId?.isEmpty == false, let runId,
              [conversationId, runId].allSatisfy({ $0.range(of: #"^[a-zA-Z0-9_-]+$"#, options: .regularExpression) != nil })
        else { return nil }
        return "/v1/chat/conversations/\(conversationId)/approvals"
    }

    // Titles and timestamps can change while the same approval is being answered.
    func matchesApproval(_ other: CompanionItem) -> Bool {
        key == other.key && conversationId == other.conversationId && runId == other.runId &&
            approvalId == other.approvalId && kind == "approval" && requiresAction
    }

    // Never offer a one-click decision for a truncated command or an unrecognized permission.
    func confirmationContext(_ request: [String: Any]) -> String? {
        guard request["id"] as? String == approvalId, request["scope"] as? String == "run",
              approvalId != nil, request["source"] as? String == "native", request["continuation"] as? String == "same-run",
              let details = request["details"] as? [String: Any] else { return nil }
        func shortText(_ key: String) -> String? {
            guard let text = details[key] as? String, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
                  text.utf8.count <= 160,
                  !text.unicodeScalars.contains(where: { CharacterSet.controlCharacters.contains($0) || CharacterSet.newlines.contains($0) })
            else { return nil }
            return text
        }
        switch request["kind"] as? String {
        case "command":
            guard details.keys.allSatisfy(["command", "cwd", "reason"].contains),
                  let command = shortText("command") else { return nil }
            var lines = [DesktopLanguage.text("执行命令：", "Run command: ") + command]
            if details["cwd"] != nil {
                guard let cwd = shortText("cwd") else { return nil }
                lines.append(DesktopLanguage.text("目录：", "Directory: ") + cwd)
            }
            if details["reason"] != nil {
                guard let reason = shortText("reason") else { return nil }
                lines.append(DesktopLanguage.text("原因：", "Reason: ") + reason)
            }
            let context = lines.joined(separator: "\n")
            return context.count <= 200 ? context : nil
        case "tool":
            guard details.keys.allSatisfy(["operation", "server", "appId", "appName", "persistable"].contains),
                  details["operation"] as? String == "computer-use", shortText("server") != nil,
                  let persistable = details["persistable"] as? NSNumber, CFGetTypeID(persistable) == CFBooleanGetTypeID(),
                  let app = shortText("appName"), let id = shortText("appId") else { return nil }
            return DesktopLanguage.text("允许查看和操作 \(app)（\(id)），直至本次执行结束", "Allow viewing and controlling \(app) (\(id)) until this run ends")
        default: return nil
        }
    }
}

// A request belongs to the native companion. Its in-flight delivery belongs to one page.
struct CompanionNavigation {
    enum Target {
        case attention(CompanionItem?)
        case budget
    }

    private(set) var page = UUID()
    var ready = false
    private var pending: Target?
    private var inFlight: UUID?

    mutating func pageEnded() {
        page = UUID()
        ready = false
        inFlight = nil
    }

    mutating func enqueue(_ target: Target) {
        pending = target
        inFlight = nil
    }

    mutating func beginDelivery() -> (UUID, Target)? {
        guard ready, let pending, inFlight == nil else { return nil }
        let id = UUID()
        inFlight = id
        return (id, pending)
    }

    mutating func dispatched(_ id: UUID, succeeded: Bool) {
        guard inFlight == id else { return }
        // Dispatch is synchronous, but resolving a side chat or goal is not.
        if !succeeded { inFlight = nil }
        else if case .budget = pending { acknowledge(id) }
    }

    mutating func acknowledge(_ id: UUID) {
        guard inFlight == id else { return }
        inFlight = nil
        pending = nil
    }
}

struct CompanionWork: Decodable, Identifiable {
    let id: String
    let title: String
    let goalId: String?
}
struct CompanionSnapshot: Decodable {
    let cursor: String
    let runningCount: Int
    let queuedCount: Int
    // A gateway still running the previous app version may provide counts only during upgrade.
    let activeWork: [CompanionWork]?
    let items: [CompanionItem]
}
struct CompanionUnread: Codable, Equatable {
    let main: Bool
    let goalIds: [String]
}

struct CompanionUnreadPublisher {
    private var generation = UUID()
    private var delivered: (identity: String, unread: CompanionUnread)?
    private var inFlight: (id: UUID, identity: String, unread: CompanionUnread)?

    mutating func reset() {
        generation = UUID()
        delivered = nil
        inFlight = nil
    }

    mutating func beginPublish(identity: String, unread: CompanionUnread, force: Bool = false) -> (generation: UUID, id: UUID)? {
        if !force {
            if let inFlight, inFlight.identity == identity, inFlight.unread == unread { return nil }
            if inFlight == nil, let delivered, delivered.identity == identity, delivered.unread == unread { return nil }
        }
        let id = UUID()
        delivered = nil
        inFlight = (id, identity, unread)
        return (generation, id)
    }

    mutating func finishPublish(generation: UUID, id: UUID, succeeded: Bool) {
        guard self.generation == generation, let current = inFlight, current.id == id else { return }
        inFlight = nil
        if succeeded {
            delivered = (current.identity, current.unread)
        }
    }
}

struct CompanionSpeech: Equatable {
    let items: [CompanionItem]
    init?(_ candidates: [CompanionItem]) {
        var keys: Set<String> = []
        items = candidates.filter { (($0.requiresAction && $0.systemNotification) || ($0.kind == "result" && ($0.outputChannels == nil || $0.outputChannels!.contains("companion_bubble")))) && keys.insert($0.key).inserted }
            .sorted { $0.requiresAction && !$1.requiresAction }
        if items.isEmpty { return nil }
    }
    var title: String {
        if items.count > 1 { return DesktopLanguage.text("有 \(items.count) 条新消息，想请你看看", "You have \(items.count) new messages") }
        switch items[0].kind {
        case "approval": return DesktopLanguage.text("有件事，想请你确认一下", "Something needs your approval")
        case "unknown": return DesktopLanguage.text("有个执行结果，需要一起核对", "An outcome needs your review")
        case "result": return DesktopLanguage.text("有个新结果，准备好啦", "A new result is ready")
        default: return DesktopLanguage.text("有件事没能完成，想告诉你", "A task could not be completed")
        }
    }
    func body(previews: Bool) -> String? {
        if items.count > 1 { return nil }
        let item = items[0]
        if previews { return String(item.displaySummary.prefix(120)) }
        switch item.kind {
        case "approval": return DesktopLanguage.text("请求正在等你确认。你来决定，我再接着做。", "This request needs your approval. I’ll continue once you decide.")
        case "unknown": return DesktopLanguage.text("结果还没有确认，核对前我不会重复执行。", "The outcome is unconfirmed. I’ll wait for verification before trying again.")
        case "result": return DesktopLanguage.text("结果已留在会话里，方便时来看看。", "The result is in the conversation. Open it when you’re ready.")
        default: return DesktopLanguage.text("这次请求未能完成，详细情况留在会话里。", "The request could not be completed. Details are in the conversation.")
        }
    }
    func retaining(_ live: [CompanionItem], seen: Set<String>) -> CompanionSpeech? {
        let keys = Set(items.map(\.key))
        return CompanionSpeech(live.filter { keys.contains($0.key) && !seen.contains($0.key) })
    }
}

// Each device stores only opaque keys. Business resolution belongs to the server;
// seeing an approval does not resolve it, and attempting a banner does not read it.
struct CompanionLedger {
    private(set) var seen: Set<String>
    private(set) var attempted: Set<String>
    private(set) var delivered: Set<String>
    private(set) var dismissed: Set<String>
    private var baseline = true
    init(seen: [String] = [], attempted: [String] = [], delivered: [String] = [], dismissed: [String] = []) {
        self.seen = Set(seen); self.attempted = Set(attempted); self.delivered = Set(delivered)
        self.dismissed = Set(dismissed)
    }
    mutating func receive(_ items: [CompanionItem]) -> [CompanionItem] {
        for item in items where item.kind == "result" && !item.requiresAction && item.seen == true { markSeen(item.key) }
        let candidates = items.filter { $0.systemNotification || ($0.kind == "result" && ($0.outputChannels == nil || !$0.outputChannels!.isEmpty)) }
        let fresh = baseline ? [] : candidates.filter { !attempted.contains($0.systemKey) && !seen.contains($0.key) }
        // Restart suppresses historical banners without marking unread content as read.
        attempted.formUnion(candidates.map(\.systemKey)); baseline = false
        return fresh
    }
    mutating func markSeen(_ key: String) { seen.insert(key) }
    mutating func dismiss(_ key: String) { dismissed.insert(key); seen.insert(key) }
    mutating func markDelivered(_ items: [CompanionItem]) { delivered.formUnion(items.map(\.systemKey)) }
    func visible(_ items: [CompanionItem]) -> [CompanionItem] {
        items.filter { !dismissed.contains($0.key) && ($0.requiresAction || !seen.contains($0.key)) }
    }
    func unread(_ items: [CompanionItem]) -> CompanionUnread {
        var main = false
        var goals: Set<String> = []
        for item in items where !seen.contains(item.key) && item.conversationPurpose != "history" {
            if let goalId = item.goalId { goals.insert(goalId) }
            else { main = true }
        }
        return CompanionUnread(main: main, goalIds: goals.sorted())
    }
}
