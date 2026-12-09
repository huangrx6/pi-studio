import AppKit
import ApplicationServices
import CoreGraphics
import Foundation

struct AccessibilityAction: Decodable {
  let kind: String
  let text: String?
  let clear: Bool?
}

private func attribute(_ element: AXUIElement, _ key: String) -> CFTypeRef? {
  var value: CFTypeRef?
  return AXUIElementCopyAttributeValue(element, key as CFString, &value) == .success ? value : nil
}

private func stringAttribute(_ element: AXUIElement, _ key: String) -> String {
  String((attribute(element, key) as? String ?? "").prefix(240))
}

private func children(_ element: AXUIElement, offset: Int = 0, limit: Int) -> [AXUIElement] {
  var values: CFArray?
  guard AXUIElementCopyAttributeValues(element, kAXChildrenAttribute as CFString, offset, limit, &values) == .success else { return [] }
  return values as? [AXUIElement] ?? []
}

private func rectangle(_ element: AXUIElement) -> CGRect? {
  guard let position = attribute(element, kAXPositionAttribute), CFGetTypeID(position) == AXValueGetTypeID(),
        let size = attribute(element, kAXSizeAttribute), CFGetTypeID(size) == AXValueGetTypeID() else { return nil }
  var point = CGPoint.zero
  var dimensions = CGSize.zero
  guard AXValueGetValue(position as! AXValue, .cgPoint, &point),
        AXValueGetValue(size as! AXValue, .cgSize, &dimensions) else { return nil }
  return CGRect(origin: point, size: dimensions)
}

private func bounds(_ rect: CGRect) -> [String: Double] {
  ["x": rect.minX, "y": rect.minY, "width": rect.width, "height": rect.height]
}

private struct AXIdentity: Equatable {
  let role, name, subrole, description, identifier: String

  init(_ element: AXUIElement) {
    role = stringAttribute(element, kAXRoleAttribute)
    name = stringAttribute(element, kAXTitleAttribute)
    subrole = stringAttribute(element, kAXSubroleAttribute)
    description = stringAttribute(element, kAXDescriptionAttribute)
    identifier = stringAttribute(element, kAXIdentifierAttribute)
  }

  var secure: Bool {
    [role, name, subrole, description].contains { $0.range(of: "secure|password", options: [.regularExpression, .caseInsensitive]) != nil }
  }
}

final class AccessibilityObservation {
  static let shared = AccessibilityObservation()

  private let queue = DispatchQueue(label: "dev.pi.studio.computer-use.accessibility")
  private struct Node {
    let element: AXUIElement
    let identity: AXIdentity
    let token: String
  }
  private struct Snapshot {
    let window: AXUIElement
    let pid: pid_t
    let launchDate: Date?
    let nodes: [String: Node]
  }
  private var snapshots: [Int: Snapshot] = [:]
  private var order: [Int] = []

  private func failure(_ code: String, _ message: String) -> [String: Any] {
    ["ok": false, "code": code, "error": message]
  }

  func handle(_ op: String, request: HelperRequest) -> [String: Any] {
    queue.sync { respond(op, request: request) }
  }

  // Ignore the focused editor's value. A candidate added to the window is a
  // readiness signal, while the ordinary popup deadline remains the fallback.
  func searchLabels(pid: pid_t, windowId: CGWindowID) -> Set<String>? {
    let app = AXUIElementCreateApplication(pid)
    AXUIElementSetMessagingTimeout(app, 0.06)
    guard let window = exactWindow(app, id: windowId) else { return nil }
    var visited = 0
    var labels = Set<String>()
    func inspect(_ element: AXUIElement, depth: Int) {
      guard visited < 30, depth <= 4, attribute(element, "AXHidden") as? Bool != true else { return }
      visited += 1
      let role = stringAttribute(element, kAXRoleAttribute)
      if [kAXStaticTextRole, kAXRowRole, kAXMenuItemRole].contains(role) {
        let title = stringAttribute(element, kAXTitleAttribute)
        let label = title.isEmpty && role == kAXStaticTextRole ? stringAttribute(element, kAXValueAttribute) : title
        if !label.isEmpty { labels.insert(label) }
      }
      for child in children(element, limit: min(12, 30 - visited)) { inspect(child, depth: depth + 1) }
    }
    inspect(window, depth: 0)
    return labels
  }

  private func cgWindowRow(for cgId: CGWindowID) -> [String: Any]? {
    if let rows = CGWindowListCopyWindowInfo(.optionIncludingWindow, cgId) as? [[String: Any]],
       let row = rows.first,
       (row[kCGWindowNumber as String] as? CGWindowID) == cgId {
      return row
    }
    // CoreGraphics .optionIncludingWindow omits minimized and offscreen windows.
    // Fall back to .optionAll so minimized/offscreen windows report accurate state
    // instead of a misleading desktop_window_mismatch error.
    if let rows = CGWindowListCopyWindowInfo([.optionAll, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] {
      for row in rows {
        if (row[kCGWindowNumber as String] as? CGWindowID) == cgId {
          return row
        }
      }
    }
    return nil
  }

  private func respond(_ op: String, request: HelperRequest) -> [String: Any] {
    if op == "running_apps" {
      let apps = NSWorkspace.shared.runningApplications.filter { $0.activationPolicy == .regular && !$0.isTerminated }
      return ["ok": true, "apps": apps.map { app in
        ["name": app.localizedName ?? "", "bundleId": app.bundleIdentifier ?? "", "path": app.bundleURL?.path ?? ""]
      }]
    }
    guard AXIsProcessTrusted() else { return failure("desktop_accessibility_permission", "辅助功能权限不可用。") }
    guard let windowId = request.windowId, let cgId = CGWindowID(exactly: windowId), cgId > 0,
          let row = cgWindowRow(for: cgId),
          let pid = row[kCGWindowOwnerPID as String] as? pid_t,
          let app = NSRunningApplication(processIdentifier: pid), !app.isTerminated,
          matches(app, request: request),
          let rawBounds = row[kCGWindowBounds as String] as? NSDictionary,
          let rect = CGRect(dictionaryRepresentation: rawBounds) else {
      return failure("desktop_window_mismatch", "目标窗口已关闭或归属已改变，请重新读取窗口列表。")
    }

    let appElement = AXUIElementCreateApplication(pid)
    AXUIElementSetMessagingTimeout(appElement, 0.15)
    let window = exactWindow(appElement, id: cgId)
    let visible = row[kCGWindowIsOnscreen as String] as? Bool == true
    let minimized = window.flatMap { attribute($0, kAXMinimizedAttribute) as? Bool }
    let title = (row[kCGWindowName as String] as? String) ?? window.map { stringAttribute($0, kAXTitleAttribute) } ?? ""
    var info: [String: Any] = ["ok": true, "windowId": windowId, "pid": Int(pid), "title": title,
      "bounds": bounds(rect), "visible": visible, "captureProtected": row[kCGWindowSharingState as String] as? Int == 0]
    if let minimized { info["minimized"] = minimized }
    if op == "window_info" { return info }
    if minimized == true {
      return failure("desktop_window_not_visible", "窗口已最小化，请先通过 desktop_launch 恢复窗口。")
    }
    guard let window else {
      return failure(op == "ax_target" ? "desktop_target_not_found" : "desktop_ax_window_unresolved", "无法按窗口 ID 核对辅助功能目标，请重新观察。")
    }

    let prior = snapshots[windowId].flatMap { saved in
      saved.pid == pid && saved.launchDate == app.launchDate && CFEqual(saved.window, window) ? saved : nil
    }
    if op == "ax_target" {
      guard minimized != true, let path = request.elementPath, let saved = prior?.nodes[path],
            saved.token == request.elementToken else {
        return failure("desktop_target_not_found", "控件引用已失效，请重新执行 desktop_snapshot。")
      }
      return resolveTarget(window, saved: saved, path: path, info: info, action: request.axAction)
    }

    let maxNodes = min(200, max(10, request.maxNodes ?? 80))
    var nodes: [[String: Any]] = []
    var handles: [String: Node] = [:]
    var truncated = false
    let deadline = ProcessInfo.processInfo.systemUptime + 0.8
    func walk(_ element: AXUIElement, path: String, depth: Int) {
      guard nodes.count < maxNodes, depth <= 24, ProcessInfo.processInfo.systemUptime < deadline else {
        truncated = true
        return
      }
      let identity = AXIdentity(element)
      let previous = prior?.nodes[path]
      let token = previous.flatMap { $0.identity == identity && CFEqual($0.element, element) ? $0.token : nil } ?? UUID().uuidString
      handles[path] = Node(element: element, identity: identity, token: token)
      var entry: [String: Any] = ["axIdentity": token, "native": true, "path": path, "depth": depth,
        "role": identity.role, "name": identity.name, "description": identity.description, "secure": identity.secure,
        "value": identity.secure ? "" : stringAttribute(element, kAXValueAttribute)]
      if let rect = rectangle(element) { entry["bounds"] = bounds(rect) }
      if let enabled = attribute(element, kAXEnabledAttribute) as? Bool { entry["enabled"] = enabled }
      if let focused = attribute(element, kAXFocusedAttribute) as? Bool, focused { entry["focused"] = true }
      nodes.append(entry)
      let remaining = maxNodes - nodes.count
      let descendants = children(element, limit: remaining + 1)
      for (index, child) in descendants.enumerated() {
        if nodes.count >= maxNodes || ProcessInfo.processInfo.systemUptime >= deadline { truncated = true; break }
        walk(child, path: "\(path)/\(index + 1)", depth: depth + 1)
      }
    }
    walk(window, path: "1", depth: 0)
    snapshots[windowId] = Snapshot(window: window, pid: pid, launchDate: app.launchDate, nodes: handles)
    order.removeAll { $0 == windowId }
    order.append(windowId)
    if order.count > 32 { snapshots.removeValue(forKey: order.removeFirst()) }
    info["nodes"] = nodes
    info["truncated"] = truncated
    return info
  }

  private func matches(_ app: NSRunningApplication, request: HelperRequest) -> Bool {
    if let pid = request.pid, pid != app.processIdentifier { return false }
    if let bundle = request.bundleId, !bundle.isEmpty { return app.bundleIdentifier?.caseInsensitiveCompare(bundle) == .orderedSame }
    if let path = request.appPath, !path.isEmpty { return app.bundleURL?.standardizedFileURL.path == URL(fileURLWithPath: path).standardizedFileURL.path }
    guard let name = request.appName, !name.isEmpty else { return false }
    if app.localizedName?.caseInsensitiveCompare(name) == .orderedSame { return true }
    if let bundleBase = app.bundleURL?.deletingPathExtension().lastPathComponent,
       bundleBase.caseInsensitiveCompare(name) == .orderedSame {
      return true
    }
    if let execName = app.executableURL?.lastPathComponent,
       execName.caseInsensitiveCompare(name) == .orderedSame {
      return true
    }
    return false
  }

  private func exactWindow(_ app: AXUIElement, id: CGWindowID) -> AXUIElement? {
    var count = 0
    if AXUIElementGetAttributeValueCount(app, kAXWindowsAttribute as CFString, &count) == .success, count > 0 {
      var values: CFArray?
      if AXUIElementCopyAttributeValues(app, kAXWindowsAttribute as CFString, 0, min(count, 128), &values) == .success {
        for window in values as? [AXUIElement] ?? [] {
          var candidate: CGWindowID = 0
          if _AXUIElementGetWindow(window, &candidate) == .success, candidate == id { return window }
        }
      }
    }
    for key in [kAXMainWindowAttribute, kAXFocusedWindowAttribute] {
      guard let value = attribute(app, key), CFGetTypeID(value) == AXUIElementGetTypeID() else { continue }
      let window = value as! AXUIElement
      var candidate: CGWindowID = 0
      if _AXUIElementGetWindow(window, &candidate) == .success, candidate == id { return window }
    }
    return nil
  }

  private func resolveTarget(_ window: AXUIElement, saved: Node, path: String, info: [String: Any], action: AccessibilityAction?) -> [String: Any] {
    var element = window
    for segment in path.split(separator: "/").dropFirst() {
      guard let index = Int(segment), index > 0,
            let child = children(element, offset: index - 1, limit: 1).first else {
        return failure("desktop_target_not_found", "目标控件已移动，请重新执行 desktop_snapshot。")
      }
      element = child
    }
    let identity = AXIdentity(element)
    guard CFEqual(element, saved.element), identity == saved.identity else {
      return failure("desktop_target_not_found", "目标控件已改变，请重新执行 desktop_snapshot。")
    }
    guard !identity.secure else { return failure("desktop_secure_target", "不会操作密码或安全输入控件。") }
    guard attribute(element, kAXEnabledAttribute) as? Bool != false else {
      return failure("desktop_target_not_enabled", "控件尚不可用，请等待后重新读取窗口。")
    }
    var result = info
    result["role"] = identity.role
    result["name"] = identity.name
    if let rect = rectangle(element) { result["elementBounds"] = bounds(rect) }
    if action?.kind == "press" {
      var names: CFArray?
      if AXUIElementCopyActionNames(element, &names) == .success, (names as? [String])?.contains(kAXPressAction) == true {
        guard AXUIElementPerformAction(element, kAXPressAction as CFString) == .success else {
          return failure("desktop_action_outcome_unknown", "控件操作已尝试，请核对目标窗口后继续。")
        }
        result["method"] = "AXPress"
      }
    } else if action?.kind == "setValue", let text = action?.text,
              [kAXTextFieldRole, kAXTextAreaRole, kAXComboBoxRole].contains(identity.role) {
      var writable = DarwinBoolean(false)
      if AXUIElementIsAttributeSettable(element, kAXValueAttribute as CFString, &writable) == .success, writable.boolValue,
         action?.clear == true || (attribute(element, kAXValueAttribute) as? String) == "" {
        guard AXUIElementSetAttributeValue(element, kAXValueAttribute as CFString, text as CFString) == .success,
              attribute(element, kAXValueAttribute) as? String == text else {
          return failure("desktop_action_outcome_unknown", "输入已尝试，请核对原文后继续。")
        }
        result["method"] = "AXValue"
      }
    }
    return result
  }
}
