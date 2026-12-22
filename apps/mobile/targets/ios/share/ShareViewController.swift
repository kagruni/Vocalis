import ImageIO
import SwiftUI
import UIKit
import UniformTypeIdentifiers

/// The share sheet's entry point: reads what was shared (text, a link, or one picture), then
/// shows ShareView. Nothing leaves the phone until the user taps Polish or Ask.
final class ShareViewController: UIViewController {
  private let model = ShareModel()

  override func viewDidLoad() {
    super.viewDidLoad()
    model.close = { [weak self] in
      self?.extensionContext?.completeRequest(returningItems: nil)
    }
    let host = UIHostingController(rootView: ShareView(model: model))
    addChild(host)
    host.view.translatesAutoresizingMaskIntoConstraints = false
    view.addSubview(host.view)
    NSLayoutConstraint.activate([
      host.view.leadingAnchor.constraint(equalTo: view.leadingAnchor),
      host.view.trailingAnchor.constraint(equalTo: view.trailingAnchor),
      host.view.topAnchor.constraint(equalTo: view.topAnchor),
      host.view.bottomAnchor.constraint(equalTo: view.bottomAnchor),
    ])
    host.didMove(toParent: self)
    loadSharedItem()
  }

  private func loadSharedItem() {
    let providers = (extensionContext?.inputItems as? [NSExtensionItem] ?? []).flatMap { $0.attachments ?? [] }
    if let image = providers.first(where: { $0.hasItemConformingToTypeIdentifier(UTType.image.identifier) }) {
      image.loadDataRepresentation(forTypeIdentifier: UTType.image.identifier) { [weak self] data, _ in
        let encoded = data.flatMap(SharedPicture.encode)
        DispatchQueue.main.async {
          if let encoded { self?.model.received(.picture(encoded)) } else { self?.model.received(.unreadable) }
        }
      }
    } else if let text = providers.first(where: { $0.hasItemConformingToTypeIdentifier(UTType.plainText.identifier) }) {
      text.loadItem(forTypeIdentifier: UTType.plainText.identifier) { [weak self] item, _ in
        let string = (item as? String) ?? (item as? Data).flatMap { String(data: $0, encoding: .utf8) }
        DispatchQueue.main.async { self?.model.received(string.map { .text($0) } ?? .unreadable) }
      }
    } else if let link = providers.first(where: { $0.hasItemConformingToTypeIdentifier(UTType.url.identifier) }) {
      link.loadItem(forTypeIdentifier: UTType.url.identifier) { [weak self] item, _ in
        let url = (item as? URL)?.absoluteString
        DispatchQueue.main.async { self?.model.received(url.map { .text($0) } ?? .unreadable) }
      }
    } else {
      model.received(.unreadable)
    }
  }
}

/// A shared picture, scaled so its long edge is at most 1568 px and JPEG-encoded for the model.
struct SharedPicture {
  let base64: String
  let preview: UIImage

  static let maxEdge: CGFloat = 1568

  /// Decodes the picture straight to the scaled size. Decoding a 48-megapixel photo in full takes
  /// about 190 MB, more than a share extension may use (about 120 MB), so ImageIO's thumbnail
  /// path does the scaling while decoding instead, and applies the photo's orientation.
  static func encode(_ data: Data) -> SharedPicture? {
    guard let source = CGImageSourceCreateWithData(data as CFData, [kCGImageSourceShouldCache: false] as CFDictionary) else { return nil }
    let options: [CFString: Any] = [
      kCGImageSourceCreateThumbnailFromImageAlways: true,
      kCGImageSourceCreateThumbnailWithTransform: true,
      kCGImageSourceShouldCacheImmediately: true,
      kCGImageSourceThumbnailMaxPixelSize: Int(maxEdge),
    ]
    guard let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else { return nil }
    let scaled = UIImage(cgImage: image)
    guard let jpeg = scaled.jpegData(compressionQuality: 0.8) else { return nil }
    return SharedPicture(base64: jpeg.base64EncodedString(), preview: scaled)
  }
}
