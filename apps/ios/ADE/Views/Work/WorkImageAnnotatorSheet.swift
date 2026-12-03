import AVFoundation
import PencilKit
import SwiftUI
import UIKit

// MARK: - Originals

/// The un-annotated bytes of every composer image that has been marked up,
/// keyed by the attachment's stable id, so "Revert to original" brings back
/// the exact pixels even after the annotation was saved, re-uploaded and
/// annotated again.
///
/// In memory and bounded: a draft image is at most a few MB of JPEG, the
/// composer holds at most `workChatInputAttachmentLimit` of them, and an
/// original only matters while its attachment is still staged.
///
/// One store serves every composer, so each original remembers the draft key
/// of the composer that annotated it (nil for the composers with no key). An
/// in-chat composer calls `retain(only:forOwner:)` with its own key and tray
/// on every persist, which prunes only that chat's originals: chat B saving
/// never costs chat A its Revert. The bound covers the keyless composers.
@MainActor
final class WorkImageAnnotationOriginals {
  static let shared = WorkImageAnnotationOriginals()

  struct Original: Equatable {
    let data: Data
    let filename: String
    let mimeType: String
  }

  private var originals: [UUID: Original] = [:]
  private var owners: [UUID: String] = [:]
  private var order: [UUID] = []
  private let maxEntries: Int

  init(maxEntries: Int = workChatInputAttachmentLimit + 2) {
    self.maxEntries = max(1, maxEntries)
  }

  func hasOriginal(for id: UUID) -> Bool {
    originals[id] != nil
  }

  func original(for id: UUID) -> Original? {
    originals[id]
  }

  /// Keeps the FIRST bytes seen for an id. A second annotation on top of the
  /// first must not replace the true original with the first markup.
  /// `ownerKey` is the annotating composer's draft key, nil when it has none.
  func rememberIfAbsent(_ attachment: WorkChatInputAttachment, ownerKey: String? = nil) {
    guard originals[attachment.id] == nil else { return }
    guard let data = attachment.uploadData ?? attachment.image?.jpegData(compressionQuality: 0.9) else { return }
    originals[attachment.id] = Original(data: data, filename: attachment.filename, mimeType: attachment.mimeType)
    owners[attachment.id] = ownerKey.flatMap { $0.isEmpty ? nil : $0 }
    order.removeAll { $0 == attachment.id }
    order.append(attachment.id)
    while order.count > maxEntries {
      let oldest = order.removeFirst()
      originals[oldest] = nil
      owners[oldest] = nil
    }
  }

  /// Hands the original back and forgets it: after a revert the attachment
  /// IS the original again.
  func take(_ id: UUID) -> Original? {
    order.removeAll { $0 == id }
    owners[id] = nil
    return originals.removeValue(forKey: id)
  }

  func forget(_ ids: [UUID]) {
    for id in ids {
      originals[id] = nil
      owners[id] = nil
      order.removeAll { $0 == id }
    }
  }

  /// Drops `ownerKey`'s originals whose attachment is no longer in `ids`.
  /// Originals another chat (or a keyless composer) recorded are never
  /// touched, whatever `ids` holds.
  func retain(only ids: Set<UUID>, forOwner ownerKey: String) {
    guard !ownerKey.isEmpty else { return }
    let stale: [UUID] = owners.compactMap { id, owner in owner == ownerKey && !ids.contains(id) ? id : nil }
    guard !stale.isEmpty else { return }
    forget(stale)
  }
}

// MARK: - In-place byte replacement

/// Replaces a staged image's bytes under its SAME stable id, which is what
/// keeps its tray slot and its `[Image #k]` pill exactly where they were.
///
/// Whatever the host held for the old bytes is stale the moment the bytes
/// change, so the old ref is cleared and its tracked upload released; the
/// bumped `revision` changes the composer's attachment signature, which
/// starts a fresh upload of the new bytes (or keeps them for a cloud or
/// offline send) and re-persists the draft.
@MainActor
enum WorkImageAnnotationEdit {
  /// `attachments` with `id`'s bytes replaced by `annotated`, or nil when the
  /// id is not a staged image or the picture could not be encoded.
  ///
  /// Saved as lossless PNG, like desktop's annotator, so ink and text edges
  /// stay crisp; JPEG (the composer's usual sizing) only when the PNG would be
  /// over the image upload limit.
  ///
  /// `ownerKey` is the composer's draft key; the original it records is
  /// pruned only by that composer (`retain(only:forOwner:)`).
  static func applying(
    _ annotated: UIImage,
    to id: UUID,
    in attachments: [WorkChatInputAttachment],
    ownerKey: String? = nil,
    originals: WorkImageAnnotationOriginals? = nil,
    uploads: WorkComposerAttachmentUploads? = nil
  ) -> [WorkChatInputAttachment]? {
    let originals = originals ?? .shared
    let uploads = uploads ?? .shared
    guard let index = attachments.firstIndex(where: { $0.id == id }),
          attachments[index].kind == .image else { return nil }
    let current = attachments[index]
    var replacement: WorkChatInputAttachment
    if let png = annotated.pngData(), !png.isEmpty, png.count <= workChatInputAttachmentMaxBytes {
      replacement = WorkChatInputAttachment(
        id: id,
        image: annotated,
        uploadData: png,
        filename: annotatedFilename(current.filename, fileExtension: "png"),
        mimeType: "image/png",
        kind: .image,
        state: .ready
      )
    } else if let jpeg = workChatInputAttachment(
      from: annotated,
      filename: annotatedFilename(current.filename, fileExtension: "jpg"),
      id: id
    ) {
      replacement = jpeg
    } else {
      return nil
    }
    originals.rememberIfAbsent(current, ownerKey: ownerKey)
    replacement.revision = current.revision + 1
    // New bytes, new cache file name (see `cacheToken`).
    replacement.cacheToken = UUID()
    uploads.release([id])
    var next = attachments
    next[index] = replacement
    return next
  }

  /// `attachments` with `id` back to the bytes it had before its first
  /// annotation, or nil when there is no original to go back to.
  static func reverting(
    _ id: UUID,
    in attachments: [WorkChatInputAttachment],
    originals: WorkImageAnnotationOriginals? = nil,
    uploads: WorkComposerAttachmentUploads? = nil
  ) -> [WorkChatInputAttachment]? {
    let originals = originals ?? .shared
    let uploads = uploads ?? .shared
    guard let index = attachments.firstIndex(where: { $0.id == id }),
          let original = originals.take(id) else { return nil }
    let current = attachments[index]
    uploads.release([id])
    var next = attachments
    next[index] = WorkChatInputAttachment(
      id: id,
      image: UIImage(data: original.data),
      uploadData: original.data,
      filename: original.filename,
      mimeType: original.mimeType,
      kind: .image,
      hostRef: nil,
      state: .ready,
      revision: current.revision + 1,
      cacheToken: UUID()
    )
    return next
  }

  /// The name says what the annotated bytes are (PNG, or JPEG when the PNG
  /// was too large) whatever the source was; the stem stays the user's.
  static func annotatedFilename(_ filename: String, fileExtension: String) -> String {
    let stem = (filename as NSString).deletingPathExtension.trimmingCharacters(in: .whitespacesAndNewlines)
    return "\(stem.isEmpty ? "image" : stem).\(fileExtension)"
  }
}

// MARK: - Compositing

enum WorkImageAnnotationCompositor {
  /// Flattens `drawing` onto `base` at the base image's full resolution.
  ///
  /// The drawing lives in the canvas's coordinate space, which is the image's
  /// aspect-fit rect (`canvasSize`, in points at zoom 1). Rendering the ink at
  /// `pixelScale` makes one canvas point cover exactly the base pixels it sat
  /// over, so strokes land 1:1 whatever the screen, orientation or zoom. Ink
  /// renders in the light appearance, the same one the canvas draws in, so
  /// black ink stays black in dark mode.
  static func composite(base: UIImage, drawing: PKDrawing, canvasSize: CGSize) -> UIImage {
    guard canvasSize.width > 0, canvasSize.height > 0, !drawing.strokes.isEmpty,
          base.size.width > 0, base.size.height > 0 else { return base }
    let pixelScale = (base.size.width * base.scale) / canvasSize.width
    var ink = UIImage()
    UITraitCollection(userInterfaceStyle: .light).performAsCurrent {
      ink = drawing.image(from: CGRect(origin: .zero, size: canvasSize), scale: pixelScale)
    }
    let format = UIGraphicsImageRendererFormat()
    format.scale = base.scale
    format.opaque = false
    let rect = CGRect(origin: .zero, size: base.size)
    return UIGraphicsImageRenderer(size: base.size, format: format).image { _ in
      // `draw(in:)` applies the base image's orientation, the same one the
      // canvas underlay showed.
      base.draw(in: rect)
      ink.draw(in: rect)
    }
  }
}

// MARK: - Canvas

/// A `PKCanvasView` laid exactly over the image's aspect-fit rect, with the
/// image as an underlay inside the canvas so it scrolls and zooms with the ink.
final class WorkImageAnnotatorCanvasHost: UIView, PKCanvasViewDelegate {
  let image: UIImage
  let canvasView = PKCanvasView()
  private let underlay = UIImageView()
  private let toolPicker = PKToolPicker()
  /// The canvas's drawing space at zoom 1: the image's fitted size in points.
  private(set) var canvasSize: CGSize = .zero
  var onDrawingChange: (() -> Void)?

  init(image: UIImage) {
    self.image = image
    super.init(frame: .zero)
    backgroundColor = .black

    underlay.image = image
    underlay.contentMode = .scaleToFill
    underlay.isUserInteractionEnabled = false

    canvasView.backgroundColor = .clear
    canvasView.isOpaque = false
    canvasView.drawingPolicy = .anyInput
    // Ink colours are chosen against the photo, not the app's appearance.
    canvasView.overrideUserInterfaceStyle = .light
    canvasView.minimumZoomScale = 1
    canvasView.maximumZoomScale = 5
    canvasView.bouncesZoom = true
    canvasView.showsVerticalScrollIndicator = false
    canvasView.showsHorizontalScrollIndicator = false
    canvasView.contentInsetAdjustmentBehavior = .never
    canvasView.delegate = self
    canvasView.insertSubview(underlay, at: 0)
    addSubview(canvasView)

    toolPicker.colorUserInterfaceStyle = .light
    toolPicker.addObserver(canvasView)
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) {
    nil
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    let fitted = AVMakeRect(aspectRatio: image.size, insideRect: bounds.insetBy(dx: 12, dy: 12))
    guard fitted.width > 0, fitted.height > 0 else { return }
    if fitted.size != canvasSize {
      // A rotation or a size class change refits the image; ink already
      // drawn scales with it so it stays on the same pixels.
      if !canvasView.drawing.strokes.isEmpty {
        canvasView.drawing = Self.drawing(canvasView.drawing, scaledFrom: canvasSize, to: fitted.size)
      }
      canvasSize = fitted.size
      canvasView.zoomScale = 1
      canvasView.contentSize = fitted.size
    }
    canvasView.frame = fitted
    layoutUnderlay()
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    if window == nil {
      toolPicker.setVisible(false, forFirstResponder: canvasView)
      return
    }
    toolPicker.setVisible(true, forFirstResponder: canvasView)
    canvasView.becomeFirstResponder()
  }

  private func layoutUnderlay() {
    let zoom = canvasView.zoomScale
    underlay.frame = CGRect(
      x: 0,
      y: 0,
      width: canvasSize.width * zoom,
      height: canvasSize.height * zoom
    )
  }

  func scrollViewDidZoom(_ scrollView: UIScrollView) {
    layoutUnderlay()
  }

  func canvasViewDrawingDidChange(_ canvasView: PKCanvasView) {
    onDrawingChange?()
  }

  /// Clear, as one undoable step.
  func clearDrawing() {
    let previous = canvasView.drawing
    guard !previous.strokes.isEmpty else { return }
    replaceDrawing(with: PKDrawing())
  }

  /// Swaps in `drawing`, drawn when the canvas was `size`, and registers the
  /// swap back. Each snapshot keeps the canvas size it was taken at: a
  /// rotation between Clear and its undo (or redo) refits the canvas, and the
  /// snapshot is scaled the way live ink was, so it lands on the same pixels.
  private func replaceDrawing(with drawing: PKDrawing, drawnAt size: CGSize? = nil) {
    let current = canvasView.drawing
    let currentSize = canvasSize
    canvasView.drawing = Self.drawing(drawing, scaledFrom: size ?? canvasSize, to: canvasSize)
    canvasView.undoManager?.registerUndo(withTarget: self) { host in
      MainActor.assumeIsolated {
        host.replaceDrawing(with: current, drawnAt: currentSize)
      }
    }
  }

  /// `drawing` moved from a canvas of `oldSize` to one of `newSize`. The
  /// canvas is always the image's aspect-fit rect, so one scale covers both
  /// axes. Unchanged when either size is not laid out yet.
  private static func drawing(_ drawing: PKDrawing, scaledFrom oldSize: CGSize, to newSize: CGSize) -> PKDrawing {
    guard oldSize.width > 0, newSize.width > 0, oldSize != newSize, !drawing.strokes.isEmpty else { return drawing }
    let scale = newSize.width / oldSize.width
    return drawing.transformed(using: CGAffineTransform(scaleX: scale, y: scale))
  }

  func flattened() -> UIImage {
    WorkImageAnnotationCompositor.composite(base: image, drawing: canvasView.drawing, canvasSize: canvasSize)
  }
}

/// Undo/redo/clear state for the sheet's toolbar, read off the live canvas.
@MainActor
final class WorkImageAnnotatorModel: ObservableObject {
  @Published private(set) var canUndo = false
  @Published private(set) var canRedo = false
  @Published private(set) var hasStrokes = false

  weak var host: WorkImageAnnotatorCanvasHost?

  /// Hops a turn: the canvas can report a change from inside a layout pass
  /// that SwiftUI is driving, where publishing is not allowed.
  func scheduleRefresh() {
    DispatchQueue.main.async { [weak self] in
      self?.refresh()
    }
  }

  func refresh() {
    guard let host else { return }
    let undoManager = host.canvasView.undoManager
    canUndo = undoManager?.canUndo ?? false
    canRedo = undoManager?.canRedo ?? false
    hasStrokes = !host.canvasView.drawing.strokes.isEmpty
  }

  func undo() {
    host?.canvasView.undoManager?.undo()
    refresh()
  }

  func redo() {
    host?.canvasView.undoManager?.redo()
    refresh()
  }

  func clear() {
    host?.clearDrawing()
    refresh()
  }

  func flattened() -> UIImage? {
    host?.flattened()
  }
}

private struct WorkImageAnnotatorCanvas: UIViewRepresentable {
  let image: UIImage
  let model: WorkImageAnnotatorModel

  func makeUIView(context: Context) -> WorkImageAnnotatorCanvasHost {
    let host = WorkImageAnnotatorCanvasHost(image: image)
    host.onDrawingChange = { [weak model] in model?.scheduleRefresh() }
    model.host = host
    return host
  }

  func updateUIView(_ host: WorkImageAnnotatorCanvasHost, context: Context) {}

  static func dismantleUIView(_ host: WorkImageAnnotatorCanvasHost, coordinator: ()) {
    host.onDrawingChange = nil
  }
}

// MARK: - Sheet

/// Markup for a staged composer image: PencilKit's own tools (pen, marker,
/// pencil, eraser, lasso, ruler, colour, width) with Apple Pencil and finger.
///
/// iOS deliberately uses native PencilKit ink (`PKCanvasView` + `PKToolPicker`)
/// rather than porting desktop/web's annotator; blur/redact, crop, text and
/// callouts live only there.
///
/// Only draft images come here; a sent message's pictures stay read-only.
struct WorkImageAnnotatorSheet: View {
  let image: UIImage
  /// An earlier annotation's original is still kept for this attachment.
  let canRevert: Bool
  /// Saves the flattened picture into the attachment. Nil on success; on
  /// failure, the sentence to show, and the editor stays open with the ink.
  let onDone: (UIImage) -> String?
  let onRevert: () -> Void

  @Environment(\.dismiss) private var dismiss
  @StateObject private var model = WorkImageAnnotatorModel()
  @State private var confirmingDiscard = false
  @State private var confirmingRevert = false
  @State private var saveFailure: String?

  var body: some View {
    NavigationStack {
      WorkImageAnnotatorCanvas(image: image, model: model)
        .ignoresSafeArea(edges: .bottom)
        .background(Color.black.ignoresSafeArea())
        .navigationTitle("Annotate")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
          ToolbarItem(placement: .cancellationAction) {
            Button("Cancel") {
              if model.hasStrokes {
                confirmingDiscard = true
              } else {
                dismiss()
              }
            }
          }
          ToolbarItemGroup(placement: .topBarTrailing) {
            Button {
              model.undo()
            } label: {
              Label("Undo", systemImage: "arrow.uturn.backward")
            }
            .disabled(!model.canUndo)

            Button {
              model.redo()
            } label: {
              Label("Redo", systemImage: "arrow.uturn.forward")
            }
            .disabled(!model.canRedo)

            ADEMenu {
              Button(role: .destructive) {
                model.clear()
              } label: {
                Label("Clear", systemImage: "trash")
              }
              .disabled(!model.hasStrokes)

              if canRevert {
                Button(role: .destructive) {
                  confirmingRevert = true
                } label: {
                  Label("Revert to original", systemImage: "arrow.counterclockwise")
                }
              }
            } label: {
              Label("More", systemImage: "ellipsis")
            }
          }
          ToolbarItem(placement: .confirmationAction) {
            Button("Done") {
              finish()
            }
            .buttonStyle(.borderedProminent)
            .tint(ADEColor.accent)
          }
        }
    }
    .confirmationDialog("Discard your markup?", isPresented: $confirmingDiscard, titleVisibility: .visible) {
      Button("Discard", role: .destructive) { dismiss() }
      Button("Keep editing", role: .cancel) {}
    }
    .confirmationDialog(
      "Go back to the original image?",
      isPresented: $confirmingRevert,
      titleVisibility: .visible
    ) {
      Button("Revert to original", role: .destructive) {
        onRevert()
        dismiss()
      }
      Button("Cancel", role: .cancel) {}
    } message: {
      Text("Every annotation on this image is removed.")
    }
    .alert(
      "Couldn't save your markup",
      isPresented: Binding(
        get: { saveFailure != nil },
        set: { if !$0 { saveFailure = nil } }
      )
    ) {
      Button("OK", role: .cancel) {}
    } message: {
      Text(saveFailure ?? "")
    }
  }

  /// Dismisses only once the attachment holds the markup. A failed save
  /// (the picture could not be encoded, the attachment was removed) keeps
  /// the editor open with every stroke, and says what went wrong.
  private func finish() {
    guard model.hasStrokes, let flattened = model.flattened() else {
      dismiss()
      return
    }
    if let failure = onDone(flattened) {
      ADEHaptics.error()
      saveFailure = failure
      return
    }
    ADEHaptics.success()
    dismiss()
  }
}
