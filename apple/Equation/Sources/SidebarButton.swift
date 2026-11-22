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

      override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        guard let window, !window.titlebarAccessoryViewControllers.contains(where: { $0.identifier == Self.identifier })
        else { return }
        let image = NSImage(systemSymbolName: "sidebar.leading", accessibilityDescription: "Toggle Sidebar")!
        let button = NSButton(image: image, target: self, action: #selector(pressed))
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
        accessory.identifier = Self.identifier
        accessory.view = box
        accessory.layoutAttribute = .leading
        window.addTitlebarAccessoryViewController(accessory)
      }

      @objc private func pressed() { toggle() }
    }
  }
#endif
