import AppKit

// A delayed suggestion drawn either in an owned panel or inside the window.
// Losing the key window or moving to another display dismisses both variants.
final class SearchFixture: NSObject, NSApplicationDelegate, NSSearchFieldDelegate, NSWindowDelegate {
  let window = NSWindow(contentRect: CGRect(x: 0, y: 0, width: 410, height: 190),
                        styleMask: [.titled, .closable], backing: .buffered, defer: false)
  let panel = NSPanel(contentRect: CGRect(x: 0, y: 0, width: 275, height: 85),
                      styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
  let input = NSSearchField(frame: CGRect(x: 24, y: 130, width: 340, height: 30))
  let inline = NSTextField(labelWithString: "Inline suggestion: Orbit")
  let stateURL = URL(fileURLWithPath: CommandLine.arguments[1])
  let commandURL = URL(fileURLWithPath: CommandLine.arguments[1] + ".command")
  let searchOnce = CommandLine.arguments.contains("--search-once")
  var delay: Timer?
  var blurred = 0
  var ready = false
  var applyButton: NSButton?
  var applied = 0
  var wrong = 0
  var replaced = false
  var command = ""
  var applyingCommand = false
  var stoppedForFocus = false
  var homeFrame = CGRect.zero

  func applicationDidFinishLaunching(_ notification: Notification) {
    let menu = NSMenu()
    let appMenu = NSMenuItem()
    menu.addItem(appMenu)
    appMenu.submenu = NSMenu(title: "Fixture")
    let edit = NSMenuItem()
    menu.addItem(edit)
    edit.submenu = NSMenu(title: "Edit")
    edit.submenu?.addItem(withTitle: "Select All", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
    NSApp.mainMenu = menu
    window.title = "Pi Studio dropdown fixture"
    window.center()
    window.delegate = self
    input.delegate = self
    window.contentView?.addSubview(input)
    inline.frame = CGRect(x: 26, y: 62, width: 310, height: 35)
    inline.isHidden = true
    window.contentView?.addSubview(inline)
    let benchmark = CommandLine.arguments.contains("--benchmark")
    if benchmark { window.contentView?.addSubview(makeApplyButton()) }
    if benchmark || searchOnce {
      let timer = Timer(timeInterval: 0.025, repeats: true) { [weak self] _ in self?.runCommand() }
      RunLoop.main.add(timer, forMode: .common)
    }
    let item = NSTextField(labelWithString: "Detached suggestion: Harbor")
    item.frame = CGRect(x: 12, y: 25, width: 245, height: 32)
    panel.contentView?.addSubview(item)
    panel.isFloatingPanel = true
    panel.hidesOnDeactivate = true
    window.makeKeyAndOrderFront(nil)
    if searchOnce {
      if #available(macOS 14.0, *) { NSApp.activate() }
    } else {
      NSApp.activate(ignoringOtherApps: true)
    }
    window.makeFirstResponder(input)
    homeFrame = window.frame
    ready = true
    report()
  }

  func report() {
    // AppKit can report focus or visibility changes inside a reset. Only the
    // finished command is an acknowledgement that the next trial may start.
    guard ready, !applyingCommand else { return }
    let state: [String: Any] = ["windowId": window.windowNumber, "panelId": panel.windowNumber,
      "key": window.isKeyWindow, "active": NSApp.isActive, "frame": NSStringFromRect(window.frame), "blurred": blurred,
      "text": input.stringValue, "panelVisible": panel.isVisible, "inlineVisible": !inline.isHidden, "stoppedForFocus": stoppedForFocus,
      "applied": applied, "wrong": wrong, "command": command]
    if let data = try? JSONSerialization.data(withJSONObject: state) { try? data.write(to: stateURL, options: .atomic) }
  }

  func makeApplyButton() -> NSButton {
    let button = NSButton(title: "Apply fixture", target: self, action: #selector(apply))
    button.frame = CGRect(x: 24, y: 17, width: 123, height: 30)
    button.setAccessibilityIdentifier(replaced ? "replacement" : "apply")
    applyButton = button
    return button
  }

  @objc func apply() {
    if replaced { wrong += 1 } else { applied += 1 }
    report()
  }

  func runCommand() {
    guard !applyingCommand, let next = try? String(contentsOf: commandURL, encoding: .utf8), next != command else { return }
    applyingCommand = true
    switch next.split(separator: " ").first {
    case "reset":
      dismiss()
      applied = 0
      wrong = 0
      if replaced {
        replaced = false
        applyButton?.removeFromSuperview()
        window.contentView?.addSubview(makeApplyButton())
      }
      if !searchOnce { window.setFrame(homeFrame, display: true) }
      window.makeFirstResponder(input)
      input.stringValue = ""
      (input.currentEditor() as? NSTextView)?.string = ""
    case "replace":
      replaced = true
      applyButton?.removeFromSuperview()
      window.contentView?.addSubview(makeApplyButton())
    case "move":
      window.setFrameOrigin(NSPoint(x: homeFrame.minX - 40, y: homeFrame.minY))
    default: break
    }
    command = next
    applyingCommand = false
    report()
  }

  func dismiss() {
    delay?.invalidate()
    if panel.parent === window { window.removeChildWindow(panel) }
    if panel.isVisible { panel.orderOut(nil) }
    inline.isHidden = true
    report()
  }

  func windowDidBecomeKey(_ notification: Notification) { report() }
  func windowDidResignKey(_ notification: Notification) {
    blurred += 1
    dismiss()
    stopOnFocusLoss()
  }
  func applicationDidBecomeActive(_ notification: Notification) { report() }
  func applicationDidResignActive(_ notification: Notification) {
    report()
    stopOnFocusLoss()
  }
  func stopOnFocusLoss() {
    guard searchOnce, ready, !stoppedForFocus else { return }
    stoppedForFocus = true
    report()
    NSApp.terminate(nil)
  }
  func windowDidChangeScreen(_ notification: Notification) { dismiss() }
  func controlTextDidChange(_ notification: Notification) {
    dismiss()
    delay = Timer.scheduledTimer(withTimeInterval: 0.48, repeats: false) { [self] _ in
      guard window.isKeyWindow else { return }
      if input.stringValue == "inline" {
        inline.isHidden = false
      } else if input.stringValue == "panel" {
        panel.setFrameOrigin(NSPoint(x: window.frame.maxX - 95, y: window.frame.midY - 45))
        window.addChildWindow(panel, ordered: .above)
        panel.orderFront(nil)
      }
      report()
    }
  }
}

let app = NSApplication.shared
app.setActivationPolicy(.regular)
let fixture = SearchFixture()
app.delegate = fixture
app.run()
