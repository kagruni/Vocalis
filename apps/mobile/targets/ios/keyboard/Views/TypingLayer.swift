import SwiftUI
import UIKit

/// QWERTY with shift and caps lock, numbers and symbols, return, the globe key, delete with
/// repeat, and a space bar that moves the cursor when dragged. Written directly rather than with
/// a keyboard library.
struct TypingLayer: View {
  @ObservedObject var controller: KeyboardController
  let configureGlobe: (UIButton) -> Void

  private static let letters = [
    ["q", "w", "e", "r", "t", "y", "u", "i", "o", "p"],
    ["a", "s", "d", "f", "g", "h", "j", "k", "l"],
    ["z", "x", "c", "v", "b", "n", "m"],
  ]
  private static let numbers = [
    ["1", "2", "3", "4", "5", "6", "7", "8", "9", "0"],
    ["-", "/", ":", ";", "(", ")", "$", "&", "@", "\""],
    [".", ",", "?", "!", "'"],
  ]
  private static let symbols = [
    ["[", "]", "{", "}", "#", "%", "^", "*", "+", "="],
    ["_", "\\", "|", "~", "<", ">", "€", "£", "¥", "•"],
    [".", ",", "?", "!", "'"],
  ]

  private var rows: [[String]] {
    switch controller.layer {
    case .letters: return Self.letters
    case .numbers: return Self.numbers
    case .symbols: return Self.symbols
    }
  }

  var body: some View {
    VStack(spacing: 10) {
      row(rows[0])
      row(rows[1])
        .padding(.horizontal, controller.layer == .letters ? 18 : 0)
      HStack(spacing: 6) {
        modifierKey
        row(rows[2])
          .padding(.horizontal, controller.layer == .letters ? 6 : 14)
        RepeatingKey(controller: controller, systemImage: "delete.left", label: String(localized: "Delete")) { controller.deleteBackward() }
          .frame(width: 44)
      }
      HStack(spacing: 6) {
        KeyCap(label: controller.layer == .letters ? String(localized: "Numbers") : String(localized: "Letters"), style: .function) {
          Text(controller.layer == .letters ? "123" : "ABC").font(.system(size: 15))
        } action: {
          controller.layer = controller.layer == .letters ? .numbers : .letters
        }
        .frame(width: 48)
        if controller.needsGlobe {
          GlobeKey(configure: configureGlobe)
            .frame(width: 44)
            .accessibilityLabel("Next keyboard")
        }
        SpaceBar(controller: controller)
        KeyCap(label: controller.returnLabel, style: .function) {
          Text(controller.returnLabel).font(.system(size: 15))
        } action: {
          controller.returnKey()
        }
        .frame(width: 88)
      }
    }
    .padding(.top, 4)
  }

  private func row(_ keys: [String]) -> some View {
    HStack(spacing: 6) {
      ForEach(keys, id: \.self) { key in
        let shown = controller.layer == .letters && controller.shift != .off ? key.uppercased() : key
        KeyCap(label: shown, style: .character) {
          Text(shown).font(.system(size: 22))
        } action: {
          controller.type(key)
        }
      }
    }
  }

  @ViewBuilder
  private var modifierKey: some View {
    if controller.layer == .letters {
      ShiftKey(controller: controller)
        .frame(width: 44)
    } else {
      KeyCap(label: controller.layer == .numbers ? String(localized: "More symbols") : String(localized: "Numbers"), style: .function) {
        Text(controller.layer == .numbers ? "#+=" : "123").font(.system(size: 15))
      } action: {
        controller.layer = controller.layer == .numbers ? .symbols : .numbers
      }
      .frame(width: 44)
    }
  }
}

enum KeyStyle {
  case character, function
}

struct KeyCap<Content: View>: View {
  let label: String
  let style: KeyStyle
  @ViewBuilder let content: () -> Content
  let action: () -> Void

  var body: some View {
    Button(action: action) {
      content()
        .frame(maxWidth: .infinity, minHeight: 42, maxHeight: 42)
        .background(
          RoundedRectangle(cornerRadius: 6)
            .fill(style == .character ? Color(UIColor.systemBackground) : Color(UIColor.systemGray4))
            .shadow(color: .black.opacity(0.25), radius: 0, x: 0, y: 1)
        )
        .foregroundStyle(Color.primary)
    }
    .buttonStyle(KeyPressStyle())
    .accessibilityLabel(label)
  }
}

struct KeyPressStyle: ButtonStyle {
  func makeBody(configuration: Configuration) -> some View {
    configuration.label.opacity(configuration.isPressed ? 0.6 : 1)
  }
}

struct ShiftKey: View {
  @ObservedObject var controller: KeyboardController
  @State private var lastTap: Date?

  var body: some View {
    KeyCap(label: controller.shift == .locked ? String(localized: "Caps lock on") : String(localized: "Shift"), style: .function) {
      Image(systemName: controller.shift == .locked ? "capslock.fill" : (controller.shift == .on ? "shift.fill" : "shift"))
        .font(.system(size: 17))
    } action: {
      let now = Date()
      if let lastTap, now.timeIntervalSince(lastTap) < 0.3 {
        controller.lockShift()
        self.lastTap = nil
      } else {
        controller.tapShift()
        lastTap = now
      }
    }
    .accessibilityAddTraits(controller.shift != .off ? .isSelected : [])
  }
}

/// Delete: once on touch, then repeating after a short hold, faster the longer it is held. The
/// repeat timer belongs to the controller, which also stops it when the keyboard disappears and
/// after `KeyboardController.maxKeyRepeat`. `@GestureState` resets on a cancelled touch too, so
/// a touch the system takes away stops the repeat instead of deleting on and on.
struct RepeatingKey: View {
  @ObservedObject var controller: KeyboardController
  let systemImage: String
  let label: String
  let action: () -> Void
  @GestureState private var held = false

  var body: some View {
    Image(systemName: systemImage)
      .font(.system(size: 17))
      .frame(maxWidth: .infinity, minHeight: 42, maxHeight: 42)
      .background(RoundedRectangle(cornerRadius: 6).fill(Color(UIColor.systemGray4)).shadow(color: .black.opacity(0.25), radius: 0, x: 0, y: 1))
      .opacity(held ? 0.6 : 1)
      .contentShape(Rectangle())
      .gesture(
        DragGesture(minimumDistance: 0)
          .updating($held) { _, state, _ in state = true }
      )
      .onChange(of: held) { _, isHeld in
        if isHeld {
          controller.beginKeyRepeat(action)
        } else {
          controller.endKeyRepeat()
        }
      }
      .onDisappear { controller.endKeyRepeat() }
      .accessibilityElement()
      .accessibilityLabel(label)
      .accessibilityAddTraits(.isButton)
      .accessibilityAction { action() }
  }
}

/// Space, or drag sideways to move the cursor.
struct SpaceBar: View {
  @ObservedObject var controller: KeyboardController
  @State private var dragging = false
  @State private var applied = 0
  /// Where the current touch began. A touch the system cancelled never reaches `onEnded`, so a
  /// new start point is how the next touch knows to begin afresh.
  @State private var touchStart: CGPoint?

  var body: some View {
    Text(dragging ? "" : "space")
      .font(.system(size: 15))
      .frame(maxWidth: .infinity, minHeight: 42, maxHeight: 42)
      .background(RoundedRectangle(cornerRadius: 6).fill(Color(UIColor.systemBackground)).shadow(color: .black.opacity(0.25), radius: 0, x: 0, y: 1))
      .contentShape(Rectangle())
      .gesture(
        DragGesture(minimumDistance: 0)
          .onChanged { value in
            if touchStart != value.startLocation {
              touchStart = value.startLocation
              dragging = false
              applied = 0
            }
            let steps = Int(value.translation.width / 9)
            if !dragging, abs(value.translation.width) > 12 { dragging = true }
            guard dragging, steps != applied else { return }
            controller.moveCursor(by: steps - applied)
            applied = steps
          }
          .onEnded { _ in
            if !dragging { controller.space() }
            dragging = false
            applied = 0
            touchStart = nil
          }
      )
      .onDisappear {
        dragging = false
        applied = 0
        touchStart = nil
      }
      .accessibilityElement()
      .accessibilityLabel("Space")
      .accessibilityAddTraits(.isButton)
      .accessibilityAction { controller.space() }
  }
}

/// The globe key has to be a UIKit control: `handleInputModeList(from:with:)` shows the keyboard
/// list on a long press and switches on a tap.
struct GlobeKey: UIViewRepresentable {
  let configure: (UIButton) -> Void

  func makeUIView(context: Context) -> UIButton {
    var configuration = UIButton.Configuration.plain()
    configuration.image = UIImage(systemName: "globe")
    configuration.background.backgroundColor = UIColor.systemGray4
    configuration.background.cornerRadius = 6
    configuration.baseForegroundColor = .label
    let button = UIButton(configuration: configuration)
    button.accessibilityLabel = String(localized: "Next keyboard")
    configure(button)
    return button
  }

  func updateUIView(_ uiView: UIButton, context: Context) {}
}
