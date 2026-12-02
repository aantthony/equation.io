import ImageIO
import SwiftUI

/// The examples as the site's popup shows them (web/examples-menu.ts): a grid
/// of categories, each shown by one example's picture, then a grid of that
/// category's examples. The search filters either screen (at the top it finds
/// categories and examples both); the arrows and Return pick from the grid
/// without leaving the field.
struct ExamplesGallery: View {
  /// Opens the chosen example's rows.
  var open: ([String]) -> Void

  @Environment(\.dismiss) private var dismiss
  /// The category on screen, or nil for the categories and the all-example search.
  @State private var current: String?
  @State private var query = ""
  /// The card Return chooses: the arrows move it, and so does the pointer.
  @State private var selected = 0
  @FocusState private var searching: Bool

  /// The category last opened: highlighted when the gallery opens again.
  @MainActor private static var lastCategory: String?

  /// A card: a category to open, or an example to pick.
  private enum Entry: Identifiable {
    case category(ExampleCategory)
    case example(ExampleCategory.Example)

    var id: String {
      switch self {
      case .category(let category): "category:" + category.name
      case .example(let example): "example:" + example.shot
      }
    }
  }

  /// The cards for the current category and search, in order.
  private var entries: [Entry] {
    let words = ExampleCategory.searchWords(query)
    if let current {
      let examples = ExampleCategory.all.first { $0.name == current }?.examples ?? []
      return examples.filter { words.isEmpty || $0.matches(words, in: current) }.map(Entry.example)
    }
    guard !words.isEmpty else { return ExampleCategory.all.map(Entry.category) }
    // A #tag asks for examples; categories carry no tags.
    let categories =
      words.contains { $0.hasPrefix("#") }
      ? [] : ExampleCategory.all.filter { category in words.allSatisfy(ExampleCategory.fold(category.name).contains) }
    let examples = ExampleCategory.all.flatMap { category in
      category.examples.filter { $0.matches(words, in: category.name) }
    }
    return categories.map(Entry.category) + examples.map(Entry.example)
  }

  var body: some View {
    let entries = entries
    VStack(spacing: 0) {
      header(entries)
      Divider()
      ScrollViewReader { scroll in
        ScrollView {
          if entries.isEmpty {
            Text("No examples match “\(query.trimmingCharacters(in: .whitespaces))”.")
              .foregroundStyle(.secondary)
              .frame(maxWidth: .infinity)
              .padding(.top, 60)
          }
          LazyVGrid(columns: [GridItem(.adaptive(minimum: 170), spacing: 14, alignment: .top)], spacing: 14) {
            ForEach(Array(entries.enumerated()), id: \.element.id) { index, entry in
              card(entry, selected: index == selected)
                .id(entry.id)
                #if os(macOS)
                  // The pointer and the arrows share one highlight.
                  .onHover { if $0 { selected = index } }
                #endif
            }
          }
          .padding(14)
        }
        .onChange(of: query) { select(0, of: entries, scroll) }
        .onChange(of: current) { old, new in
          // Back from a category: the one just left stays under the hand.
          let index = new == nil ? entries.firstIndex { $0.id == "category:" + (old ?? "") } ?? 0 : 0
          select(index, of: entries, scroll)
        }
        .onKeyPress(.downArrow) { move(1, entries, scroll) }
        .onKeyPress(.upArrow) { move(-1, entries, scroll) }
        .onAppear {
          select(entries.firstIndex { $0.id == "category:" + (Self.lastCategory ?? "") } ?? 0, of: entries, scroll)
          #if os(macOS)
            // (On a touch screen the field would throw up the keyboard.)
            searching = true
          #endif
        }
      }
    }
    #if os(macOS)
      .frame(width: 860, height: 620)
    #endif
  }

  private func header(_ entries: [Entry]) -> some View {
    HStack(spacing: 10) {
      if current != nil {
        Button("All Categories", systemImage: "chevron.backward") { show(nil) }
          .labelStyle(.iconOnly)
          .buttonStyle(.borderless)
      }
      Text(current ?? "Examples").font(.headline).lineLimit(1)
      Spacer(minLength: 12)
      TextField(current.map { "Search \($0)" } ?? "Search examples", text: $query)
        .textFieldStyle(.roundedBorder)
        .autocorrectionDisabled()
        #if os(iOS)
          .textInputAutocapitalization(.never)
          .submitLabel(.go)
        #endif
        .frame(maxWidth: 280)
        .focused($searching)
        .onSubmit { if entries.indices.contains(selected) { choose(entries[selected]) } }
      Button("Close", systemImage: "xmark") { dismiss() }
        .labelStyle(.iconOnly)
        .buttonStyle(.borderless)
        .keyboardShortcut(.cancelAction)
    }
    .padding(.horizontal, 16)
    .padding(.vertical, 12)
  }

  private func card(_ entry: Entry, selected: Bool) -> some View {
    VStack(alignment: .leading, spacing: 6) {
      Button {
        choose(entry)
      } label: {
        VStack(alignment: .leading, spacing: 3) {
          switch entry {
          case .category(let category):
            ExampleShot(path: category.coverShot)
            Text(category.name).font(.callout.weight(.semibold)).lineLimit(1).padding(.horizontal, 9).padding(.top, 5)
            Text("\(category.examples.count) examples ›")
              .font(.caption).foregroundStyle(.secondary).padding(.horizontal, 9)
          case .example(let example):
            ExampleShot(path: example.shot)
            Text(example.label).font(.callout).lineLimit(1).padding(.horizontal, 9).padding(.top, 5)
            Text(example.rows.joined(separator: "; "))
              .font(.caption.monospaced()).foregroundStyle(.secondary).lineLimit(1).truncationMode(.tail)
              .padding(.horizontal, 9)
          }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .contentShape(.rect)
      }
      .buttonStyle(.plain)
      if case .example(let example) = entry {
        // Each tag searches for every example that carries it.
        HStack(spacing: 4) {
          ForEach(example.tags.prefix(3), id: \.self) { tag in
            Button(tag) {
              query = "#" + tag
              current = nil
            }
            .buttonStyle(.plain)
            .font(.caption2)
            .lineLimit(1)
            .padding(.horizontal, 6)
            .padding(.vertical, 2)
            .background(.quaternary, in: .rect(cornerRadius: 4))
            .help("All #\(tag) examples")
          }
        }
        .padding(.horizontal, 9)
      }
    }
    .padding(.bottom, 9)
    .background {
      Rectangle().fill(.background)
      if selected { Color.accentColor.opacity(0.1) }
    }
    .clipShape(.rect(cornerRadius: 8))
    .overlay {
      RoundedRectangle(cornerRadius: 8)
        .strokeBorder(selected ? AnyShapeStyle(Color.accentColor) : AnyShapeStyle(.separator), lineWidth: selected ? 1.5 : 1)
    }
  }

  private func choose(_ entry: Entry) {
    switch entry {
    case .category(let category): show(category.name)
    case .example(let example):
      dismiss()
      open(example.rows)
    }
  }

  /// A category's examples, or (nil) all the categories again.
  private func show(_ category: String?) {
    if let category { Self.lastCategory = category }
    query = ""
    current = category
  }

  private func move(_ by: Int, _ entries: [Entry], _ scroll: ScrollViewProxy) -> KeyPress.Result {
    select(selected + by, of: entries, scroll)
    return .handled
  }

  private func select(_ index: Int, of entries: [Entry], _ scroll: ScrollViewProxy) {
    selected = max(0, min(entries.count - 1, index))
    if entries.indices.contains(selected) { scroll.scrollTo(entries[selected].id) }
  }
}

extension ExampleCategory {
  /// Lowercase, accents dropped: `Thébault` finds `thebault`.
  static func fold(_ text: String) -> String {
    text.folding(options: [.diacriticInsensitive, .caseInsensitive, .widthInsensitive], locale: nil)
  }

  /// Every space-separated word of a search, folded; empty for a blank one.
  static func searchWords(_ query: String) -> [String] {
    fold(query).split(whereSeparator: \.isWhitespace).map(String.init)
  }

  /// The picture that stands for the category: its cover example's.
  var coverShot: String { (examples.first { $0.label == cover } ?? examples[0]).shot }
}

extension ExampleCategory.Example {
  /// Whether every word of a search appears in the category, label, rows or
  /// tags (`julia`, `3d torus`, `sin(`); a `#word` must be one of the tags
  /// exactly (`#animated`). As the site's search (web/examples.ts searchExamples).
  func matches(_ words: [String], in category: String) -> Bool {
    let hay = ExampleCategory.fold(([category, label] + rows + tags).joined(separator: " "))
    return words.allSatisfy { word in
      word.hasPrefix("#") ? tags.contains(String(word.dropFirst())) : hay.contains(word)
    }
  }
}

/// An example's picture, as the site shot it (the bundle's examples/ folder:
/// `<path>.webp`, and `<path>.dark.webp` for the dark appearance), 4:3.
private struct ExampleShot: View {
  var path: String
  @Environment(\.colorScheme) private var scheme
  @Environment(\.displayScale) private var scale
  @State private var image: CGImage?

  var body: some View {
    let name = scheme == .dark ? path + ".dark" : path
    Color.clear
      .aspectRatio(4 / 3, contentMode: .fit)
      .overlay {
        if let image {
          Image(decorative: image, scale: scale).resizable().interpolation(.high)
        }
      }
      .overlay(alignment: .bottom) { Divider() }
      .task(id: name) {
        if let cached = ShotCache.shared.image(name) {
          image = cached
        } else {
          image = await ShotCache.shared.load(name)
        }
      }
  }
}

/// The pictures decoded so far, sized for a card.
@MainActor private final class ShotCache {
  static let shared = ShotCache()
  private var images: [String: CGImage] = [:]

  func image(_ name: String) -> CGImage? { images[name] }

  func load(_ name: String) async -> CGImage? {
    let made = await Task.detached(priority: .userInitiated) { Self.decode(name) }.value
    // (A dark picture not shot yet: the light one stands in, as on the site.)
    let image =
      if made == nil, name.hasSuffix(".dark") {
        await Task.detached { Self.decode(String(name.dropLast(5))) }.value
      } else { made }
    images[name] = image
    return image
  }

  /// A card is some 200 points wide: half the picture's 800 pixels is plenty.
  private nonisolated static func decode(_ name: String) -> CGImage? {
    let url = (Bundle.main.resourceURL ?? Bundle.main.bundleURL).appending(path: "examples/\(name).webp")
    guard let source = CGImageSourceCreateWithURL(url as CFURL, nil) else { return nil }
    let options: [CFString: Any] = [
      kCGImageSourceCreateThumbnailFromImageAlways: true,
      kCGImageSourceThumbnailMaxPixelSize: 560,
      kCGImageSourceShouldCacheImmediately: true,
    ]
    return CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary)
  }
}
