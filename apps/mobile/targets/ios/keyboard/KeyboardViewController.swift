import SwiftUI
import UIKit

/// The Undertone keyboard. Typing works everywhere, with or without
/// Full Access (App Review 4.4.1); dictation needs Full Access and records through one of three
/// engines. The work happens in `KeyboardController`; this class connects it to iOS.
final class KeyboardViewController: UIInputViewController, KeyboardHost {
  private let controller = KeyboardController()
  private var hosting: UIHostingController<KeyboardView>?
  /// Engine A's web view sits here, one point square and nearly transparent.
  private let engineHost = UIView(frame: CGRect(x: 0, y: 0, width: 1, height: 1))
  private var heightConstraint: NSLayoutConstraint?

  override func loadView() {
    // Key clicks need an input view that opts in to them.
    let input = ClickingInputView(frame: .zero, inputViewStyle: .keyboard)
    input.allowsSelfSizing = true
    inputView = input
    view = input
  }

  override func viewDidLoad() {
    super.viewDidLoad()
    controller.host = self
    let root = KeyboardView(controller: controller) { [weak self] button in
      guard let self else { return }
      button.addTarget(self, action: #selector(self.handleInputModeList(from:with:)), for: .allTouchEvents)
    }
    let hosting = UIHostingController(rootView: root)
    hosting.view.backgroundColor = .clear
    hosting.view.translatesAutoresizingMaskIntoConstraints = false
    addChild(hosting)
    view.addSubview(hosting.view)
    hosting.didMove(toParent: self)
    self.hosting = hosting

    engineHost.isUserInteractionEnabled = false
    engineHost.alpha = 0.01
    engineHost.accessibilityElementsHidden = true
    view.addSubview(engineHost)

    let height = view.heightAnchor.constraint(equalToConstant: 292)
    height.priority = .defaultHigh
    heightConstraint = height
    NSLayoutConstraint.activate([
      hosting.view.leadingAnchor.constraint(equalTo: view.leadingAnchor),
      hosting.view.trailingAnchor.constraint(equalTo: view.trailingAnchor),
      hosting.view.topAnchor.constraint(equalTo: view.topAnchor),
      hosting.view.bottomAnchor.constraint(equalTo: view.bottomAnchor),
      height,
    ])
  }

  override func viewWillAppear(_ animated: Bool) {
    super.viewWillAppear(animated)
    controller.appeared()
  }

  override func viewDidDisappear(_ animated: Bool) {
    super.viewDidDisappear(animated)
    controller.disappeared()
  }

  override func viewWillLayoutSubviews() {
    super.viewWillLayoutSubviews()
    controller.layoutChanged()
  }

  override func textDidChange(_ textInput: UITextInput?) {
    super.textDidChange(textInput)
    controller.textChanged()
  }

  // MARK: - KeyboardHost

  var proxy: UITextDocumentProxy { textDocumentProxy }
  var responderForOpening: UIResponder { self }
  var engineContainer: UIView { engineHost }

  func playInputClick() {
    UIDevice.current.playInputClick()
  }
}

/// `UIDevice.playInputClick()` only sounds when the visible input view adopts this protocol.
final class ClickingInputView: UIInputView, UIInputViewAudioFeedback {
  var enableInputClicksWhenVisible: Bool { true }
}
