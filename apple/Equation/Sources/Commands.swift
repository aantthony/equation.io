import SwiftUI

extension FocusedValues {
  /// The document in the key window, for menu commands.
  @Entry var graphDocument: Binding<GraphDocument>?
  /// The key window's graph, for menu commands that move its view.
  @Entry var graphModel: GraphModel?
  /// The app's own graph handling (iPhone and iPad), for New, Open and the examples.
  @Entry var graphLibrary: LibraryActions?
  /// Whether the key window shows its equations' column, for View ▸ Toggle Sidebar.
  @Entry var sidebarColumns: Binding<NavigationSplitViewVisibility>?
  /// Whether the key window shows the examples' gallery, for Examples ▸ Browse Examples.
  @Entry var examplesShown: Binding<Bool>?
}

/// View ▸ Zoom In / Zoom Out, as in Maps. In the menu, so the shortcuts work
/// while the caret is in the equations.
struct ZoomCommands: Commands {
  @FocusedValue(\.graphModel) private var graph

  var body: some Commands {
    CommandGroup(before: .toolbar) {
      // ⌘= is the + key without Shift, which is what "⌘+" means in practice.
      Button("Zoom In") { graph?.zoom(by: 0.5) }
        .keyboardShortcut("=")
        .disabled(graph == nil)
      Button("Zoom Out") { graph?.zoom(by: 2) }
        .keyboardShortcut("-")
        .disabled(graph == nil)
      // The site's ↻: t, and every state (`a' = …`), from the start.
      Button("Restart Animation") { graph?.restart() }
        .keyboardShortcut("r")
        .disabled(graph == nil)
      Divider()
    }
  }
}

struct ExamplesCommands: Commands {
  @FocusedValue(\.graphDocument) private var document
  @FocusedValue(\.graphLibrary) private var library
  @FocusedValue(\.examplesShown) private var shown

  var body: some Commands {
    CommandMenu("Examples") {
      // The gallery (ExamplesGallery.swift): every example by its picture.
      Button("Browse Examples…") { shown?.wrappedValue = true }
        .keyboardShortcut("e", modifiers: [.command, .shift])
        .disabled(shown == nil)
      Divider()
      ExamplesMenu { rows in
        // In the app's own graphs an example is a new graph; in a document
        // window it replaces the graph, and undo brings the old one back.
        if let library { library.example(rows) } else { document?.wrappedValue.replace(with: rows) }
      }
      .disabled(document == nil)
    }
  }
}

/// File ▸ New Graph (⌘N) and Open (⌘O), where the app keeps its own graphs.
struct LibraryCommands: Commands {
  @FocusedValue(\.graphLibrary) private var library

  var body: some Commands {
    CommandGroup(replacing: .newItem) {
      Button("New Graph") { library?.new() }
        .keyboardShortcut("n")
        .disabled(library == nil)
      Button("Open…") { library?.open() }
        .keyboardShortcut("o")
        .disabled(library == nil)
    }
  }
}

#if os(macOS)
  /// File ▸ New Tab (⌘T): a new graph as a tab of this window, as the tab
  /// bar's + makes one.
  struct TabCommands: Commands {
    var body: some Commands {
      CommandGroup(after: .newItem) {
        Button("New Tab", action: Self.newTab)
          .keyboardShortcut("t")
      }
    }

    /// A new graph, its window taken into the key window's tabs as it comes
    /// up. (The scene makes its windows itself, so the system's own
    /// `newWindowForTab` leaves the new one standing apart.)
    @MainActor static func newTab() {
      if let window = NSApp.keyWindow, window.tabbingMode != .disallowed { TabJoin(window).wait() }
      NSDocumentController.shared.newDocument(nil)
    }
  }

  /// Waits for the next new window of a window's kind and makes it its tab.
  @MainActor private final class TabJoin: NSObject {
    private weak var window: NSWindow?
    private let before: Set<ObjectIdentifier>
    /// Kept alive until the window comes, or does not.
    private var held: TabJoin?

    init(_ window: NSWindow) {
      self.window = window
      before = Set(NSApp.windows.map(ObjectIdentifier.init))
    }

    func wait() {
      held = self
      NotificationCenter.default.addObserver(
        self, selector: #selector(becameKey(_:)), name: NSWindow.didBecomeKeyNotification, object: nil)
      // A graph that never opened leaves nothing waiting for it.
      DispatchQueue.main.asyncAfter(deadline: .now() + 5) { [weak self] in self?.stop() }
    }

    private func stop() {
      NotificationCenter.default.removeObserver(self)
      held = nil
    }

    @objc private func becameKey(_ note: Notification) {
      guard let window, let made = note.object as? NSWindow, !before.contains(ObjectIdentifier(made)),
        made.tabbingIdentifier == window.tabbingIdentifier
      else { return }
      stop()
      guard window.isVisible else { return }
      window.addTabbedWindow(made, ordered: .above)
      made.makeKeyAndOrderFront(nil)
    }
  }

  /// View ▸ Toggle Sidebar on ⌘B, an editor's shortcut.
  struct SidebarCommands: Commands {
    @FocusedValue(\.sidebarColumns) private var columns

    var body: some Commands {
      CommandGroup(replacing: .sidebar) {
        Button("Toggle Sidebar") { if let columns { Self.toggle(columns) } }
          .keyboardShortcut("b")
          .disabled(columns == nil)
      }
    }

    @MainActor static func toggle(_ columns: Binding<NavigationSplitViewVisibility>) {
      withAnimation { columns.wrappedValue = columns.wrappedValue == .detailOnly ? .all : .detailOnly }
    }
  }
#endif
