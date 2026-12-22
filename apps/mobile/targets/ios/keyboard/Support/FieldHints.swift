import UIKit

/// What the field says about itself, in the names `@undertone/core/keyboard` uses
/// (`fieldKindFromHints`): the UIKit names without prefixes.
enum FieldHints {
  static func from(_ traits: UITextDocumentProxy) -> [String: String] {
    var hints: [String: String] = [:]
    let content: UITextContentType? = traits.textContentType ?? nil
    if let content, let name = contentName(content) { hints["textContentType"] = name }
    hints["keyboardType"] = keyboardName(traits.keyboardType ?? .default)
    hints["returnKeyType"] = returnName(traits.returnKeyType ?? .default)
    return hints
  }

  static func contentName(_ type: UITextContentType) -> String? {
    switch type {
    case .emailAddress: return "emailAddress"
    case .URL: return "url"
    case .username: return "username"
    case .password: return "password"
    case .newPassword: return "newPassword"
    case .oneTimeCode: return "oneTimeCode"
    case .telephoneNumber: return "telephoneNumber"
    case .creditCardNumber: return "creditCardNumber"
    case .postalCode: return "postalCode"
    case .flightNumber: return "flightNumber"
    case .shipmentTrackingNumber: return "shipmentTrackingNumber"
    default: return nil
    }
  }

  static func keyboardName(_ type: UIKeyboardType) -> String {
    switch type {
    case .asciiCapable: return "asciiCapable"
    case .numbersAndPunctuation: return "numbersAndPunctuation"
    case .URL: return "URL"
    case .numberPad: return "numberPad"
    case .phonePad: return "phonePad"
    case .namePhonePad: return "namePhonePad"
    case .emailAddress: return "emailAddress"
    case .decimalPad: return "decimalPad"
    case .twitter: return "twitter"
    case .webSearch: return "webSearch"
    case .asciiCapableNumberPad: return "asciiCapableNumberPad"
    default: return "default"
    }
  }

  static func returnName(_ type: UIReturnKeyType) -> String {
    switch type {
    case .go: return "go"
    case .google: return "google"
    case .join: return "join"
    case .next: return "next"
    case .route: return "route"
    case .search: return "search"
    case .send: return "send"
    case .yahoo: return "yahoo"
    case .done: return "done"
    case .emergencyCall: return "emergencyCall"
    case .continue: return "continue"
    default: return "default"
    }
  }

  /// The label the return key shows for the field.
  static func returnLabel(_ type: UIReturnKeyType) -> String {
    switch type {
    case .go: return String(localized: "go", comment: "Return key")
    case .google, .yahoo, .search: return String(localized: "search", comment: "Return key")
    case .join: return String(localized: "join", comment: "Return key")
    case .next: return String(localized: "next", comment: "Return key")
    case .route: return String(localized: "route", comment: "Return key")
    case .send: return String(localized: "send", comment: "Return key")
    case .done: return String(localized: "done", comment: "Return key")
    case .emergencyCall: return String(localized: "SOS", comment: "Return key")
    case .continue: return String(localized: "continue", comment: "Return key")
    default: return String(localized: "return", comment: "Return key")
    }
  }
}
