#if os(macOS)
  import AppKit
  import SwiftUI

  /// The Mac window's sidebar button, beside the traffic lights whether the
  /// equations show or not: the system's own sits at the sidebar's far edge
  /// and jumps across the bar when the sidebar closes. It lives in the title
  /// bar itself, not in either column's toolbar, so nothing moves it.
  struct SidebarButton: NSViewRepresentable {
    var toggle: () -> Void

    func makeNSView(context: Context) -> Host {
      let host = Host()
      host.toggle = toggle
      return host
    }

    func updateNSView(_ host: Host, context: Context) { host.toggle = toggle }

    final class Host: NSView {
      var toggle: () -> Void = {}
      private static let identifier = NSUserInterfaceItemIdentifier("io.equation.sidebar-button")

      private weak var button: NSButton?
      private var clicks: Any?

      override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        if let clicks { NSEvent.removeMonitor(clicks) }
        clicks = nil
        guard let window else { return }
        let button = Self.button(in: window)
        button.target = self
        button.action = #selector(pressed)
        self.button = button
        // The unified toolbar is laid over the whole title bar, accessories
        // included, and takes every click there: one that lands on the button
        // through the bar's empty space is the button's.
        clicks = NSEvent.addLocalMonitorForEvents(matching: .leftMouseDown) { [weak self] event in
          guard let self, let button = self.button, let window = self.window, event.window === window,
            button.bounds.contains(button.convert(event.locationInWindow, from: nil)),
            let frame = window.contentView?.superview,
            let hit = frame.hitTest(frame.convert(event.locationInWindow, from: nil)),
            hit !== button, !(hit is NSControl)
          else { return event }
          self.track(button, in: window)
          return nil
        }
      }

      /// A press, followed to its release: lit while the pointer is on the
      /// button, and the button's action if it is let go there.
      private func track(_ button: NSButton, in window: NSWindow) {
        var inside = true
        button.highlight(true)
        while let next = window.nextEvent(matching: [.leftMouseUp, .leftMouseDragged]) {
          inside = button.bounds.contains(button.convert(next.locationInWindow, from: nil))
          button.highlight(inside)
          if next.type == .leftMouseUp { break }
        }
        button.highlight(false)
        if inside { button.sendAction(button.action, to: button.target) }
      }

      /// The window's one button: made the first time, found again after.
      private static func button(in window: NSWindow) -> NSButton {
        if let made = window.titlebarAccessoryViewControllers.first(where: { $0.identifier == identifier }),
          let button = made.view.subviews.first as? NSButton
        {
          return button
        }
        let image = NSImage(systemSymbolName: "sidebar.leading", accessibilityDescription: "Toggle Sidebar")!
        let button = NSButton(image: image, target: nil, action: nil)
        button.bezelStyle = .toolbar
        button.isBordered = false
        button.contentTintColor = .labelColor
        button.toolTip = "Show or hide the equations (⌘B)"
        button.setAccessibilityLabel("Toggle Sidebar")
        button.translatesAutoresizingMaskIntoConstraints = false
        let box = NSView(frame: NSRect(x: 0, y: 0, width: 36, height: 28))
        box.addSubview(button)
        NSLayoutConstraint.activate([
          button.centerXAnchor.constraint(equalTo: box.centerXAnchor),
          button.centerYAnchor.constraint(equalTo: box.centerYAnchor),
          button.widthAnchor.constraint(equalToConstant: 30),
          button.heightAnchor.constraint(equalToConstant: 26),
        ])
        let accessory = NSTitlebarAccessoryViewController()
        accessory.identifier = identifier
        accessory.view = box
        accessory.layoutAttribute = .leading
        window.addTitlebarAccessoryViewController(accessory)
        return button
      }

      @objc private func pressed() { toggle() }
    }
  }
#endif
