import SwiftUI
import ImageIO
import PhotosUI
import UIKit

private let workChatRemoteImageMaxBytes = 5 * 1024 * 1024
private let workChatRemoteImageTimeoutSeconds: TimeInterval = 12
private let workChatAttachmentPreviewMinimumPixels: CGFloat = 96
// Mirrors `LEGACY_MAX_CHAT_ATTACHMENT_BYTES` in
// apps/desktop/src/shared/chatAttachmentLimits.ts: the phone always stages
// attachments as base64 over sync, which is the leg that cap governs. Change
// both together.
let workChatInputAttachmentMaxBytes = 10 * 1024 * 1024
private let workChatInputAttachmentInitialMaxDimension: CGFloat = 2400
private let workChatInputAttachmentMinimumMaxDimension: CGFloat = 960
let workChatInputAttachmentLimit = 10

private let workChatRemoteImageSession: URLSession = {
  let configuration = URLSessionConfiguration.ephemeral
  configuration.timeoutIntervalForRequest = workChatRemoteImageTimeoutSeconds
  configuration.timeoutIntervalForResource = workChatRemoteImageTimeoutSeconds
  configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
  configuration.urlCache = nil
  return URLSession(configuration: configuration)
}()

private enum WorkChatRemoteImageError: Error {
  case responseTooLarge
}

/// Placeholder scheme for an image the composer has accepted but not yet saved
/// to the host. The local echo carries these refs so the user's bubble and its
/// thumbnails paint on the tap frame; `sendMessage` swaps them for the real host
/// paths once the save round-trip returns, before the message is sent.
///
/// A ref with this prefix never reaches the wire.
let workPendingUploadPathPrefix = "ade-pending-upload://"

/// Roughly one message's worth of attachments (`workChatInputAttachmentLimit`).
let workPendingUploadPreviewLimit = 10

/// Chips render at 56-72pt, so ~256px covers 3x displays. The composer's own
/// image is the *upload* render at up to 2400px — around 23 MB decoded, which
/// ten of would be a quarter-gigabyte resident for thumbnails nobody sees at
/// that size.
private let workPendingUploadPreviewMaxPixels: CGFloat = 256

func workAttachmentIsPendingUpload(_ ref: AgentChatFileRef) -> Bool {
  ref.path.hasPrefix(workPendingUploadPathPrefix)
}

/// Holds the composer's already-downscaled `UIImage` for the images a send is
/// carrying, first under a placeholder path and then under the real host path.
///
/// Keeping it past the upload is deliberate. Swapping the echo's refs replaces
/// the chip, and a fresh chip loading the host copy asynchronously would show
/// the generic placeholder in the gap — a visible flash of the image the phone
/// already has in memory. Promoting the entry to the host path also means the
/// phone never re-downloads its own upload.
///
/// Bounded by `workPendingUploadPreviewLimit` in insertion order, so it holds
/// about one message's worth of attachments rather than growing with the chat.
@MainActor
final class WorkPendingUploadPreviewStore {
  static let shared = WorkPendingUploadPreviewStore()

  private var imagesByPath: [String: UIImage] = [:]
  private var insertionOrder: [String] = []

  private init() {}

  func register(_ attachments: [WorkChatInputAttachment]) -> [AgentChatFileRef] {
    attachments.map { attachment in
      let ref = AgentChatFileRef(
        path: "\(workPendingUploadPathPrefix)\(attachment.id.uuidString)",
        type: "image"
      )
      if let thumbnail = attachment.image.map(workPendingUploadThumbnail) {
        store(thumbnail, forPath: ref.path)
      }
      return ref
    }
  }

  /// Drops every held thumbnail. Called on `didReceiveMemoryWarning` — these
  /// exist only to smooth a handoff, and the host copy can always be refetched.
  func purge() {
    imagesByPath.removeAll()
    insertionOrder.removeAll()
  }

  /// Re-keys each placeholder's image onto the host path the save returned.
  /// Positional, so it only applies when the save produced a ref for every
  /// placeholder; otherwise the placeholders are simply released, because a
  /// mismatched pairing would attach one image's bytes to another's path.
  func promote(_ placeholders: [AgentChatFileRef], to saved: [AgentChatFileRef]) {
    guard placeholders.count == saved.count else {
      release(placeholders)
      return
    }
    for (placeholder, savedRef) in zip(placeholders, saved) {
      guard workAttachmentIsPendingUpload(placeholder) else { continue }
      let image = imagesByPath[placeholder.path]
      removeEntry(forPath: placeholder.path)
      guard let image, !workAttachmentIsPendingUpload(savedRef) else { continue }
      store(image, forPath: savedRef.path)
    }
  }

  /// Re-keys each image from one set of refs onto the next (the phone's
  /// copy, then the machine's path; a new lane's path after a Retry).
  /// Positional: a count mismatch releases the old ones instead.
  func move(_ refs: [AgentChatFileRef], to saved: [AgentChatFileRef]) {
    guard refs.count == saved.count else {
      release(refs)
      return
    }
    for (ref, savedRef) in zip(refs, saved) where ref.path != savedRef.path {
      guard let image = imagesByPath[ref.path] else { continue }
      removeEntry(forPath: ref.path)
      store(image, forPath: savedRef.path)
    }
  }

  func image(forPath path: String) -> UIImage? {
    imagesByPath[path]
  }

  func release(_ refs: [AgentChatFileRef]) {
    for ref in refs {
      removeEntry(forPath: ref.path)
    }
  }

  private func store(_ image: UIImage, forPath path: String) {
    if imagesByPath[path] == nil {
      insertionOrder.append(path)
    }
    imagesByPath[path] = image
    while insertionOrder.count > workPendingUploadPreviewLimit {
      let oldest = insertionOrder.removeFirst()
      imagesByPath.removeValue(forKey: oldest)
    }
  }

  private func removeEntry(forPath path: String) {
    guard imagesByPath.removeValue(forKey: path) != nil else { return }
    insertionOrder.removeAll { $0 == path }
  }
}

/// The refs a DAEX Cloud launch's first message shows its files with, from
/// the phone's own attachments at Send: an image under a phone-only path
/// whose thumbnail the pending-upload store holds (no machine has it yet),
/// any other file by its name.
@MainActor
func workCloudLaunchShownFiles(_ attachments: [WorkChatInputAttachment]) -> [AgentChatFileRef] {
  attachments.map { attachment in
    if attachment.kind == .image, attachment.image != nil {
      return WorkPendingUploadPreviewStore.shared.register([attachment])[0]
    }
    return AgentChatFileRef(path: attachment.filename, type: "file")
  }
}

/// 16pt rounded thumbnails for `[Image #k]` chips inside sent bubbles, keyed
/// by the attachment's host path. Filled by the bubble's own attachment tiles
/// as they load (and by the pending-upload store for the phone's own sends),
/// so the inline chip never fetches bytes on its own.
@MainActor
final class WorkChatAttachmentThumbnailStore: ObservableObject {
  static let shared = WorkChatAttachmentThumbnailStore()
  private static let limit = 64
  private static let side: CGFloat = 16

  /// Bumped when a thumbnail lands, so observing bubbles redraw.
  @Published private(set) var revision = 0
  private var thumbnailsByPath: [String: UIImage] = [:]
  private var insertionOrder: [String] = []

  private init() {}

  func inlineThumbnail(forPath path: String) -> UIImage? {
    if let cached = thumbnailsByPath[path] { return cached }
    guard let local = WorkPendingUploadPreviewStore.shared.image(forPath: path) else { return nil }
    return Self.render(local)
  }

  func store(_ image: UIImage, forPath path: String) {
    guard thumbnailsByPath[path] == nil else { return }
    insertionOrder.append(path)
    thumbnailsByPath[path] = Self.render(image)
    while insertionOrder.count > Self.limit {
      thumbnailsByPath.removeValue(forKey: insertionOrder.removeFirst())
    }
    revision &+= 1
  }

  private static func render(_ image: UIImage) -> UIImage {
    let rect = CGRect(x: 0, y: 0, width: side, height: side)
    let format = UIGraphicsImageRendererFormat.default()
    format.opaque = false
    return UIGraphicsImageRenderer(size: rect.size, format: format).image { _ in
      UIBezierPath(roundedRect: rect, cornerRadius: 4).addClip()
      let size = image.size
      guard size.width > 0, size.height > 0 else { return }
      let scale = max(side / size.width, side / size.height)
      let drawn = CGSize(width: size.width * scale, height: size.height * scale)
      image.draw(in: CGRect(
        x: (side - drawn.width) / 2,
        y: (side - drawn.height) / 2,
        width: drawn.width,
        height: drawn.height
      ))
    }
  }
}

/// Downscales the composer's upload-sized render to chip size. Returns the
/// original when it is already small enough.
@MainActor
private func workPendingUploadThumbnail(_ image: UIImage) -> UIImage {
  let longestSide = max(image.size.width, image.size.height)
  guard longestSide > workPendingUploadPreviewMaxPixels, longestSide > 0 else { return image }
  let scale = workPendingUploadPreviewMaxPixels / longestSide
  let target = CGSize(width: image.size.width * scale, height: image.size.height * scale)
  let format = UIGraphicsImageRendererFormat.default()
  format.scale = 1
  return UIGraphicsImageRenderer(size: target, format: format).image { _ in
    image.draw(in: CGRect(origin: .zero, size: target))
  }
}

func workChatAttachmentIsImage(_ ref: AgentChatFileRef) -> Bool {
  let type = ref.type.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
  return type == "image" || type == "image-url"
}

/// The ref as the HOST will accept it.
///
/// `parseAgentChatFileRefs` matches the exact literals `image` and `file` and
/// silently drops every other spelling, so a ref that says `File` — including
/// one restored from a draft written by a build that spelled it that way —
/// vanishes from `chat.send` with no error anywhere. Normalizing on the way out
/// is the one place that cannot be forgotten by a new call site.
func workChatNormalizedOutboundRef(_ ref: AgentChatFileRef) -> AgentChatFileRef {
  var normalized = ref
  normalized.type = workChatAttachmentIsImage(ref) ? "image" : "file"
  return normalized
}

func workChatAttachmentDisplayName(_ ref: AgentChatFileRef) -> String {
  if ref.type == "image-url", let url = ref.url?.trimmingCharacters(in: .whitespacesAndNewlines), !url.isEmpty {
    if let host = URL(string: url)?.host, !host.isEmpty {
      return host
    }
    return "Image link"
  }
  let basename = (ref.path as NSString).lastPathComponent
  return basename.isEmpty ? ref.path : basename
}

func workChatAttachmentAccessibilityLabel(_ attachments: [AgentChatFileRef]) -> String {
  let names = attachments.map(workChatAttachmentDisplayName)
  if names.count == 1 {
    return "Attachment: \(names[0])"
  }
  return "\(names.count) attachments: \(names.joined(separator: ", "))"
}

enum WorkChatInputAttachmentState: Equatable {
  case loading
  case ready
  case failed(String)
  /// The bytes are here but the background upload failed: a tap uploads them
  /// again. Its own case, so retry never depends on the message's wording;
  /// the tile shows `workChatAttachmentUploadFailedMessage`.
  case uploadFailed
}

struct WorkChatInputAttachment: Identifiable {
  let id: UUID
  var image: UIImage?
  var uploadData: Data?
  var filename: String
  var mimeType: String
  /// Decides the chip, the preview, and which host staging route runs.
  var kind: WorkChatInputAttachmentKind
  /// Set when the host already holds these bytes — either the upload-on-attach
  /// task finished, or this attachment was restored from a persisted draft ref.
  /// A send reuses it instead of uploading the same bytes twice, and it is what
  /// lets a ref-restored attachment be sendable with no local bytes at all.
  var hostRef: AgentChatFileRef?
  var state: WorkChatInputAttachmentState
  /// Bumped whenever the bytes are replaced under the same id (an annotation,
  /// or reverting one). Part of the persistence signature, so the composer
  /// re-uploads and re-persists; the id — and with it the tile's place and
  /// its `[Image #k]` — never changes.
  var revision: Int
  /// Names these exact bytes in the on-disk draft cache. A new value is minted
  /// whenever the bytes change (every init, an annotation, a revert), and a
  /// copy that keeps its bytes keeps it, so a re-persist of unchanged bytes
  /// finds its file by name without reading or hashing them. Unlike
  /// `revision`, it never repeats: a restore starts `revision` over at 0, so
  /// an edit after one could land on a stale file left by an earlier edit.
  var cacheToken: UUID

  init(
    id: UUID = UUID(),
    image: UIImage? = nil,
    uploadData: Data? = nil,
    filename: String,
    mimeType: String = "image/jpeg",
    kind: WorkChatInputAttachmentKind = .image,
    hostRef: AgentChatFileRef? = nil,
    state: WorkChatInputAttachmentState,
    revision: Int = 0,
    cacheToken: UUID = UUID()
  ) {
    self.id = id
    self.image = image
    self.uploadData = uploadData
    self.filename = filename
    self.mimeType = mimeType
    self.kind = kind
    self.hostRef = hostRef
    self.state = state
    self.revision = revision
    self.cacheToken = cacheToken
  }

  var isReady: Bool {
    if case .ready = state { return uploadData != nil || hostRef != nil }
    return false
  }

  var isLoading: Bool {
    if case .loading = state { return true }
    return false
  }

  /// A background upload that failed, with the bytes still here to try again.
  var isUploadFailed: Bool {
    if case .uploadFailed = state { return uploadData != nil }
    return false
  }

  /// What the tile says went wrong; display only.
  var errorMessage: String? {
    switch state {
    case .failed(let message): return message
    case .uploadFailed: return workChatAttachmentUploadFailedMessage
    case .loading, .ready: return nil
    }
  }
}

func workChatOutgoingText(_ text: String, attachmentCount: Int) -> String {
  let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
  if !trimmed.isEmpty { return trimmed }
  guard attachmentCount > 0 else { return "" }
  return attachmentCount == 1 ? "Attached image." : "Attached \(attachmentCount) images."
}

func workCliInitialInput(text: String, attachments: [AgentChatFileRef]) -> String {
  let manifest: String
  if attachments.isEmpty {
    manifest = ""
  } else {
    let lines = attachments.enumerated().map { index, attachment in
      if attachment.type == "image-url" {
        return "\(index + 1). Image URL: \(attachment.url ?? "")"
      }
      let label = attachment.type == "image" ? "Image file" : "File"
      return "\(index + 1). \(label): \(attachment.path)"
    }
    manifest = (["Attached files and images:"] + lines).joined(separator: "\n")
  }

  return [manifest, text.trimmingCharacters(in: .whitespacesAndNewlines)]
    .filter { !$0.isEmpty }
    .joined(separator: "\n\n")
}

func workChatInputReadyAttachments(_ attachments: [WorkChatInputAttachment]) -> [WorkChatInputAttachment] {
  attachments.filter(\.isReady)
}

func workChatInputHasLoadingAttachments(_ attachments: [WorkChatInputAttachment]) -> Bool {
  attachments.contains(where: \.isLoading)
}

func workChatInputHasFailedAttachments(_ attachments: [WorkChatInputAttachment]) -> Bool {
  attachments.contains { $0.errorMessage != nil }
}

/// Note what is deliberately absent: an "is uploading" term.
///
/// Attachments upload the moment they are staged (see
/// `WorkComposerAttachmentUploads`), so an in-flight upload is background work,
/// not a reason to grey out send. The send awaits the in-flight task instead —
/// disabling the button here would make attaching a 40 MB video block the
/// composer for seconds with no explanation. `.loading` still blocks, because
/// that is the *local* decode: those attachments have no bytes yet.
func workChatInputCanSend(
  text: String,
  attachments: [WorkChatInputAttachment],
  baseEnabled: Bool,
  canUploadAttachments: Bool,
  hasSendableThreadComments: Bool = false
) -> Bool {
  let readyAttachments = workChatInputReadyAttachments(attachments)
  return baseEnabled
    && !workChatInputHasLoadingAttachments(attachments)
    && !workChatInputHasFailedAttachments(attachments)
    && (
      !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        || !readyAttachments.isEmpty
        || hasSendableThreadComments
    )
    && (readyAttachments.isEmpty || canUploadAttachments)
}

func workChatInputAttachmentDataURL(_ attachment: WorkChatInputAttachment) -> String? {
  guard let uploadData = attachment.uploadData else { return nil }
  return "data:\(attachment.mimeType);base64,\(uploadData.base64EncodedString())"
}

@MainActor
func workChatInputAttachment(from image: UIImage, filename: String? = nil, id: UUID = UUID()) -> WorkChatInputAttachment? {
  guard let encoded = workChatJPEGDataForUpload(image) else { return nil }
  let cleanedFilename = filename?.trimmingCharacters(in: .whitespacesAndNewlines)
  let resolvedFilename: String
  if let cleanedFilename, !cleanedFilename.isEmpty {
    resolvedFilename = cleanedFilename
  } else {
    resolvedFilename = "image-\(id.uuidString.prefix(8)).jpg"
  }
  return WorkChatInputAttachment(
    id: id,
    image: encoded.image,
    uploadData: encoded.data,
    filename: resolvedFilename,
    state: .ready
  )
}

@MainActor
func workChatInputPasteImages(_ images: [UIImage], into attachments: Binding<[WorkChatInputAttachment]>) {
  guard !images.isEmpty else { return }
  var next = attachments.wrappedValue
  next.removeAll { $0.filename == "attachment-limit" }
  let availableSlots = max(0, workChatInputAttachmentLimit - next.count)
  for image in images.prefix(availableSlots) {
    let id = UUID()
    if let attachment = workChatInputAttachment(from: image, filename: "pasted-\(id.uuidString.prefix(8)).jpg", id: id) {
      next.append(attachment)
    } else {
      next.append(WorkChatInputAttachment(
        id: id,
        filename: "pasted-\(id.uuidString.prefix(8)).jpg",
        state: .failed("This image could not be prepared for upload.")
      ))
    }
  }
  if images.count > availableSlots {
    next.append(WorkChatInputAttachment(
      filename: "attachment-limit",
      state: .failed("You can attach up to \(workChatInputAttachmentLimit) images at a time.")
    ))
  }
  attachments.wrappedValue = next
}

/// Stages one attachment's bytes on the host and returns its ref.
///
/// The raw host call, with no upload-tracker lookup in front of it. That
/// separation is load-bearing: `WorkComposerAttachmentUploads`'s own upload task
/// calls this, and when it instead went back through
/// `workChatSaveInputAttachments` the task awaited its own completion — a
/// permanent deadlock that left every message carrying an image stuck at
/// "Sending" with no failure and no retry.
///
/// Images keep the historical base64 `chat.saveTempAttachment` route (the host
/// sniffs the bytes); everything else rides the chunked file route.
@MainActor
func workChatStageAttachmentOnHost(
  _ attachment: WorkChatInputAttachment,
  syncService: SyncService,
  chatSessionId: String? = nil,
  targetProjectId: String? = nil,
  targetProjectRootPath: String? = nil
) async throws -> AgentChatFileRef {
  guard let uploadData = attachment.uploadData, !uploadData.isEmpty else {
    throw NSError(
      domain: "ADE",
      code: 30,
      userInfo: [NSLocalizedDescriptionKey: "This attachment has no data to upload."]
    )
  }
  if attachment.kind != .image {
    let saved = try await syncService.saveChatFileAttachment(
      data: uploadData,
      filename: attachment.filename,
      chatSessionId: chatSessionId,
      targetProjectId: targetProjectId,
      targetProjectRootPath: targetProjectRootPath
    )
    // Lowercase: the host ref parser drops any `type` that is not exactly
    // `image` or `file`.
    return AgentChatFileRef(path: saved.path, type: "file")
  }
  guard let dataUrl = workChatInputAttachmentDataURL(attachment) else {
    throw NSError(
      domain: "ADE",
      code: 30,
      userInfo: [NSLocalizedDescriptionKey: "This attachment has no data to upload."]
    )
  }
  let saved: SavedChatTempAttachment
  if let chatSessionId, !chatSessionId.isEmpty {
    saved = try await syncService.saveChatTempAttachmentForChat(
      sessionId: chatSessionId,
      dataUrl: dataUrl,
      filename: attachment.filename
    )
  } else {
    saved = try await syncService.saveChatTempAttachment(
      dataUrl: dataUrl,
      filename: attachment.filename,
      targetProjectId: targetProjectId,
      targetProjectRootPath: targetProjectRootPath
    )
  }
  return AgentChatFileRef(path: saved.path, type: "image")
}

@MainActor
/// The staged files' bytes for a message the account holds (a sleeping ADE
/// Cloud chat). A file restored from a saved draft has no bytes on the phone.
func workChatCloudQueuedFiles(_ attachments: [WorkChatInputAttachment]) throws -> [CloudQueuedFile] {
  try workChatInputReadyAttachments(attachments).map { attachment in
    guard let data = attachment.uploadData ?? attachment.image?.jpegData(compressionQuality: 0.85) else {
      throw NSError(domain: "ADE", code: 47, userInfo: [NSLocalizedDescriptionKey: "\(attachment.filename) isn't on this phone anymore. Attach it again."])
    }
    let contentType = attachment.uploadData == nil ? "image/jpeg" : attachment.mimeType
    return CloudQueuedFile(name: attachment.filename, contentType: contentType, data: data)
  }
}

func workChatSaveInputAttachments(
  _ attachments: [WorkChatInputAttachment],
  syncService: SyncService,
  chatSessionId: String? = nil,
  targetProjectId: String? = nil,
  targetProjectRootPath: String? = nil
) async throws -> [AgentChatFileRef] {
  var refs: [AgentChatFileRef] = []
  for attachment in workChatInputReadyAttachments(attachments) {
    // Already on the host: the upload-on-attach task finished, or this came
    // back from a persisted draft. Re-uploading would duplicate the bytes and,
    // for a ref-restored attachment, there are no local bytes to send.
    if let hostRef = attachment.hostRef {
      refs.append(workChatNormalizedOutboundRef(hostRef))
      continue
    }
    // The upload started when the attachment was staged; wait for it rather
    // than racing a second upload of the same bytes.
    switch await WorkComposerAttachmentUploads.shared.resolve(attachment.id) {
    case .ref(let resolved):
      refs.append(workChatNormalizedOutboundRef(resolved))
      continue
    case .abandoned:
      // The staged upload passed its deadline. A second inline upload would
      // queue behind the same wedged leg, so fail now — the send path restores
      // the draft and offers a retry.
      throw workChatAttachmentUploadTimedOutError(attachment.filename)
    case .stageInline:
      break
    }
    refs.append(try await workChatStageAttachmentOnHost(
      attachment,
      syncService: syncService,
      chatSessionId: chatSessionId,
      targetProjectId: targetProjectId,
      targetProjectRootPath: targetProjectRootPath
    ))
  }
  return refs
}

/// All-or-nothing restore of a ref list (a claimed shared draft wants exactly
/// that). The composer's own draft restores slot by slot instead
/// (`workChatRestoreDraftAttachments`), so one lost ref costs one tile.
@MainActor
func workChatInputAttachments(
  from refs: [AgentChatFileRef],
  syncService: SyncService,
  chatSessionId: String?,
  projectId: String?,
  projectRootPath: String?
) async throws -> [WorkChatInputAttachment] {
  var restored: [WorkChatInputAttachment] = []
  for ref in refs {
    restored.append(try await workChatInputAttachment(
      fromRef: ref,
      id: UUID(),
      syncService: syncService,
      chatSessionId: chatSessionId,
      projectId: projectId,
      projectRootPath: projectRootPath
    ))
  }
  return restored
}

/// One host ref back as a composer tile, under the id it is given, so a
/// restored slot keeps its place, its `[Image #k]` and its upload identity.
@MainActor
func workChatInputAttachment(
  fromRef ref: AgentChatFileRef,
  id: UUID,
  syncService: SyncService,
  chatSessionId: String?,
  projectId: String?,
  projectRootPath: String?
) async throws -> WorkChatInputAttachment {
  if ref.type == "image-url", let urlString = ref.url ?? Optional(ref.path),
     let url = URL(string: urlString),
     let scheme = url.scheme?.lowercased(),
     scheme == "http" || scheme == "https" {
    let data = try await workChatRemoteImageData(from: url)
    guard let image = WorkChatAttachmentImagePreview.downsampledImage(
            data: data,
            maxPixelSize: 2400
          ),
          let attachment = workChatInputAttachment(
            from: image,
            filename: workChatAttachmentDisplayName(ref),
            id: id
          ) else {
      throw workChatDraftImageRestoreError
    }
    return attachment
  }
  guard ref.type == "image" else {
    // A document or a video: the host already holds it, so the composer only
    // needs a chip. Preview pulls the bytes on demand
    // (`WorkChatAttachmentPreviewSheet`) rather than eagerly downloading a
    // 40 MB video into a draft restore.
    return WorkChatInputAttachment(
      id: id,
      filename: workChatAttachmentDisplayName(ref),
      mimeType: "application/octet-stream",
      kind: workChatAttachmentRefKind(ref),
      hostRef: ref,
      state: .ready
    )
  }
  let dataUrl: String
  if let chatSessionId, !chatSessionId.isEmpty {
    dataUrl = try await syncService.chatImageDataUrlForChat(sessionId: chatSessionId, path: ref.path)
  } else if syncService.canInvokeRemoteAction("chat.getImageDataUrl") {
    dataUrl = try await syncService.chatImageDataUrl(
      path: ref.path,
      targetProjectId: projectId,
      targetProjectRootPath: projectRootPath
    )
  } else {
    throw workChatDraftImageRestoreError
  }
  guard let source = WorkChatAttachmentImagePreview.decodedDataUrl(
          dataUrl,
          maxBytes: workChatInputAttachmentMaxBytes
        ),
        let display = WorkChatAttachmentImagePreview.downsampledImage(
          data: source.data,
          maxPixelSize: 2400
        ) else {
    throw workChatDraftImageRestoreError
  }
  // Keep the host's own bytes (a PNG stays a PNG) as the upload and cache
  // copy; only the tile's picture is downsampled. A payload that does not
  // name an image type is re-encoded, as before.
  if source.mimeType.hasPrefix("image/") {
    return WorkChatInputAttachment(
      id: id,
      image: display,
      uploadData: source.data,
      filename: workChatAttachmentDisplayName(ref),
      mimeType: source.mimeType,
      kind: .image,
      hostRef: ref,
      state: .ready
    )
  }
  guard var attachment = workChatInputAttachment(
    from: display,
    filename: workChatAttachmentDisplayName(ref),
    id: id
  ) else {
    throw workChatDraftImageRestoreError
  }
  attachment.hostRef = ref
  return attachment
}

private let workChatDraftImageRestoreError = NSError(
  domain: "ADE",
  code: 28,
  userInfo: [NSLocalizedDescriptionKey: "Could not restore a draft image. The draft is still available on the machine that made it."]
)

private func workChatJPEGDataForUpload(_ image: UIImage) -> (image: UIImage, data: Data)? {
  var maxDimension = min(
    workChatInputAttachmentInitialMaxDimension,
    max(image.size.width, image.size.height)
  )
  let qualities: [CGFloat] = [0.88, 0.76, 0.64, 0.52, 0.40]
  var attempted = false

  while !attempted || maxDimension >= workChatInputAttachmentMinimumMaxDimension {
    attempted = true
    guard let rendered = workChatRenderedJPEGImage(image, maxDimension: maxDimension) else { return nil }
    for quality in qualities {
      guard let data = rendered.jpegData(compressionQuality: quality) else { continue }
      if data.count <= workChatInputAttachmentMaxBytes {
        return (rendered, data)
      }
    }
    if maxDimension <= workChatInputAttachmentMinimumMaxDimension {
      break
    }
    maxDimension *= 0.75
  }

  return nil
}

private func workChatRenderedJPEGImage(_ image: UIImage, maxDimension: CGFloat) -> UIImage? {
  guard image.size.width > 0, image.size.height > 0 else { return nil }
  let longest = max(image.size.width, image.size.height)
  let scale = min(1, maxDimension / longest)
  let targetSize = CGSize(
    width: max(1, floor(image.size.width * scale)),
    height: max(1, floor(image.size.height * scale))
  )
  let format = UIGraphicsImageRendererFormat()
  format.scale = 1
  format.opaque = true
  return UIGraphicsImageRenderer(size: targetSize, format: format).image { context in
    UIColor.white.setFill()
    context.fill(CGRect(origin: .zero, size: targetSize))
    image.draw(in: CGRect(origin: .zero, size: targetSize))
  }
}

/// The images-only photo picker filter, read off the main thread.
///
/// PhotosUI sets up `PHPickerFilter.images` once, the first time anything
/// reads it. Read in a view body on the main thread, that setup held the app
/// for 11-12 seconds (Sentry 7840398384). A picker asks for it here when it is
/// about to open and opens once it has it; after the first read it is instant.
enum ADEPhotoPickerFilter {
  private static let imagesTask = Task.detached(priority: .userInitiated) { PHPickerFilter.images }

  static func images() async -> PHPickerFilter {
    await imagesTask.value
  }
}

private struct WorkChatAttachmentPickerModifier: ViewModifier {
  @Binding var isPresented: Bool
  @Binding var attachments: [WorkChatInputAttachment]
  let onDismiss: () -> Void

  @State private var pickerItems: [PhotosPickerItem] = []
  /// Nil until the first open asks for it; the picker shows once it is set.
  @State private var imageFilter: PHPickerFilter?

  func body(content: Content) -> some View {
    content
      .photosPicker(
        isPresented: Binding(
          get: { isPresented && imageFilter != nil },
          set: { isPresented = $0 }
        ),
        selection: $pickerItems,
        maxSelectionCount: max(1, workChatInputAttachmentLimit - attachments.count),
        matching: imageFilter,
        preferredItemEncoding: .automatic
      )
      .task(id: isPresented) {
        guard isPresented, imageFilter == nil else { return }
        imageFilter = await ADEPhotoPickerFilter.images()
      }
      .onChange(of: pickerItems) { _, newItems in
        guard !newItems.isEmpty else { return }
        pickerItems = []
        Task { await appendPhotoPickerItems(newItems) }
      }
      .onChange(of: isPresented) { wasPresented, nowPresented in
        if wasPresented && !nowPresented {
          onDismiss()
        }
      }
  }

  @MainActor
  private func appendPhotoPickerItems(_ items: [PhotosPickerItem]) async {
    for item in items {
      let id = UUID()
      let fallbackName = "image-\(id.uuidString.prefix(8)).jpg"
      attachments.append(WorkChatInputAttachment(
        id: id,
        filename: fallbackName,
        state: .loading
      ))
      do {
        guard let data = try await item.loadTransferable(type: Data.self) else {
          markAttachment(id: id, failed: "This image could not be read.")
          continue
        }
        // Decoding a full camera photo and re-encoding it as JPEG (up to five
        // qualities per size) takes seconds; keep it off the main thread.
        let encoded = await Task.detached(priority: .userInitiated) { () -> WorkChatEncodedPickedImage in
          guard let image = UIImage(data: data) else { return .unreadable }
          guard let encoded = workChatJPEGDataForUpload(image) else { return .tooLarge }
          return .ready(image: encoded.image, data: encoded.data)
        }.value
        switch encoded {
        case .unreadable:
          markAttachment(id: id, failed: "This image could not be read.")
        case .tooLarge:
          markAttachment(id: id, failed: "This image is too large to upload.")
        case .ready(let image, let data):
          replaceAttachment(id: id, with: WorkChatInputAttachment(
            id: id,
            image: image,
            uploadData: data,
            filename: fallbackName,
            state: .ready
          ))
        }
      } catch is CancellationError {
        attachments.removeAll { $0.id == id }
      } catch {
        markAttachment(
          id: id,
          failed: "Could not load this image from camera roll. If it is in iCloud, check your connection and try again."
        )
      }
    }
  }

  @MainActor
  private func replaceAttachment(id: UUID, with attachment: WorkChatInputAttachment) {
    guard let index = attachments.firstIndex(where: { $0.id == id }) else { return }
    attachments[index] = attachment
  }

  @MainActor
  private func markAttachment(id: UUID, failed message: String) {
    guard let index = attachments.firstIndex(where: { $0.id == id }) else { return }
    attachments[index].state = .failed(message)
  }
}

private enum WorkChatEncodedPickedImage: Sendable {
  case unreadable
  case tooLarge
  case ready(image: UIImage, data: Data)
}

extension View {
  func workChatAttachmentPicker(
    isPresented: Binding<Bool>,
    attachments: Binding<[WorkChatInputAttachment]>,
    onDismiss: @escaping () -> Void
  ) -> some View {
    modifier(WorkChatAttachmentPickerModifier(
      isPresented: isPresented,
      attachments: attachments,
      onDismiss: onDismiss
    ))
  }
}

struct WorkChatInputAttachmentTray: View {
  @Binding var attachments: [WorkChatInputAttachment]
  /// Collapsed composer mode: 24 pt chips in one row, no header, no remove
  /// badge. Nothing is unstaged — this is a view mode over the same array.
  var compact = false
  /// Tapping a compact chip asks the composer to expand again, so the collapsed
  /// state is never something the user has to work out how to escape.
  var onExpand: (() -> Void)?
  /// Routes a preview's byte fetch to the right project scope. Nil on the
  /// projectless "new chat" composers, which fall back to the active project.
  var chatSessionId: String?
  /// Set by the composer when an image or file pill is tapped. The tray opens
  /// that attachment's preview and clears the request.
  var openRequest: Binding<UUID?>? = nil
  /// The composer's draft key. An annotation's original is recorded under it,
  /// so only this composer's persist prunes it. Nil on the keyless composers.
  var draftKey: String? = nil
  /// ONE presentation state, not two. Two `.sheet(item:)` modifiers on the same
  /// view are not a supported SwiftUI arrangement — whichever one loses can
  /// silently never present — and the two states are mutually exclusive anyway:
  /// a tap opens either the image sheet or the file/video sheet.
  @State private var preview: WorkChatInputTrayPreview?

  private var attachmentCountLabel: String {
    let readyCount = attachments.filter(\.isReady).count
    let loadingCount = attachments.filter(\.isLoading).count
    if loadingCount > 0 {
      return loadingCount == 1 ? "Loading attachment" : "Loading \(loadingCount) attachments"
    }
    if readyCount == 1 { return "1 attachment" }
    return "\(readyCount) attachments"
  }

  private var trayGlyph: String {
    let kinds = Set(attachments.map(\.kind))
    if kinds == [.image] { return "photo.on.rectangle" }
    if kinds == [.video] { return "film" }
    return "paperclip"
  }

  var body: some View {
    trayContent
      // A background upload that failed shows on its tile right away, not at send.
      .onReceive(NotificationCenter.default.publisher(for: .workComposerAttachmentUploadFailed)) { note in
        guard let id = note.userInfo?["id"] as? UUID,
              let index = attachments.firstIndex(where: { $0.id == id }),
              attachments[index].isReady,
              attachments[index].hostRef == nil
        else { return }
        attachments[index].state = .uploadFailed
      }
      // An upload that failed while this chat was not on screen posted a
      // notification nobody heard, and the draft kept the tile `.ready`. The
      // tracker still holds that failure, so a restored tile shows it with Retry.
      .onChange(of: attachments.map(\.id), initial: true) { _, _ in
        markStoredUploadFailures()
      }
      .onChange(of: openRequest?.wrappedValue) { _, requested in
        guard let requested else { return }
        openRequest?.wrappedValue = nil
        guard let attachment = attachments.first(where: { $0.id == requested }) else { return }
        if compact { onExpand?() }
        open(attachment)
      }
      .sheet(item: $preview) { item in
        switch item {
        case let .image(attachment):
          // The live tile, so a saved annotation shows here at once.
          WorkChatInputAttachmentPreview(
            attachment: attachments.first(where: { $0.id == attachment.id }) ?? attachment,
            canRevertAnnotation: WorkImageAnnotationOriginals.shared.hasOriginal(for: attachment.id),
            onRemove: {
              attachments.removeAll { $0.id == attachment.id }
              preview = nil
            },
            onAnnotate: { annotated in
              guard attachments.contains(where: { $0.id == attachment.id }) else {
                return "This image is no longer attached to the message."
              }
              guard let updated = WorkImageAnnotationEdit.applying(
                annotated,
                to: attachment.id,
                in: attachments,
                ownerKey: draftKey
              ) else {
                return "The marked-up image could not be prepared. Try again."
              }
              attachments = updated
              return nil
            },
            onRevertAnnotation: {
              guard let updated = WorkImageAnnotationEdit.reverting(attachment.id, in: attachments) else { return }
              attachments = updated
            }
          )
        case let .file(request):
          WorkChatAttachmentPreviewSheet(request: request)
        }
      }
  }

  @ViewBuilder
  private var trayContent: some View {
    if attachments.isEmpty {
      EmptyView()
    } else if compact {
      // One control, not one per chip: every chip did the same thing (expand),
      // and a 24pt chip is far under the 44pt minimum. The row carries the hit
      // area and the spoken summary; the chips are decoration inside it. The
      // tap stays a gesture rather than a Button so the row still scrolls.
      ScrollView(.horizontal, showsIndicators: false) {
        HStack(spacing: 6) {
          ForEach(attachments) { attachment in
            WorkChatCompactAttachmentChip(attachment: attachment)
          }
        }
        .padding(.horizontal, 2)
        .frame(minHeight: 44)
      }
      .frame(minHeight: 44)
      .contentShape(Rectangle())
      .onTapGesture { onExpand?() }
      .accessibilityElement(children: .ignore)
      .accessibilityAddTraits(.isButton)
      .accessibilityLabel(attachmentCountLabel)
      .accessibilityHint("Expands the composer")
      .accessibilityAction { onExpand?() }
    } else {
      expandedTray
    }
  }

  @ViewBuilder
  private var expandedTray: some View {
    if !attachments.isEmpty {
      // One row of 44pt thumbnails. The count header is gone: every
      // attachment also has a numbered pill in the text, which says the same
      // thing where the user is looking.
      ScrollView(.horizontal, showsIndicators: false) {
        HStack(spacing: 8) {
          ForEach(attachments) { attachment in
            WorkChatInputAttachmentThumb(attachment: attachment) {
              if canRetryUpload(attachment) {
                retryUpload(attachment)
              } else {
                open(attachment)
              }
            } onRemove: {
              attachments.removeAll { $0.id == attachment.id }
            }
          }
        }
        // Room for the remove badge, which sits over the thumbnail's corner.
        .padding(.top, 4)
        .padding(.trailing, 4)
      }
      .padding(.horizontal, 2)
      .accessibilityElement(children: .contain)
      .accessibilityLabel(attachmentCountLabel)
    }
  }

  /// A tile whose background upload failed still holds its bytes: a tap
  /// uploads it again (the composer's upload task starts once it is `.ready`).
  private func canRetryUpload(_ attachment: WorkChatInputAttachment) -> Bool {
    attachment.isUploadFailed
  }

  private func markStoredUploadFailures() {
    let uploads = WorkComposerAttachmentUploads.shared
    for index in attachments.indices
    where attachments[index].isReady
      && attachments[index].hostRef == nil
      && uploads.failure(for: attachments[index].id) != nil {
      attachments[index].state = .uploadFailed
    }
  }

  private func retryUpload(_ attachment: WorkChatInputAttachment) {
    guard let index = attachments.firstIndex(where: { $0.id == attachment.id }) else { return }
    WorkComposerAttachmentUploads.shared.retry(attachment.id)
    attachments[index].state = .ready
  }

  /// Images keep the existing full-screen image sheet; documents and videos get
  /// QuickLook / `VideoPlayer` without leaving the thread.
  private func open(_ attachment: WorkChatInputAttachment) {
    guard attachment.kind != .image else {
      preview = .image(attachment)
      return
    }
    let source: WorkChatAttachmentPreviewSource
    if let data = attachment.uploadData, !data.isEmpty {
      source = .localBytes(data)
    } else if let hostRef = attachment.hostRef {
      source = .hostPath(hostRef.path)
    } else {
      return
    }
    preview = .file(WorkChatAttachmentPreviewRequest(
      filename: attachment.filename,
      kind: attachment.kind,
      source: source,
      chatSessionId: chatSessionId
    ))
  }
}

/// The one thing an input tray can have open: the image sheet or the
/// file/video sheet.
private enum WorkChatInputTrayPreview: Identifiable {
  case image(WorkChatInputAttachment)
  case file(WorkChatAttachmentPreviewRequest)

  var id: String {
    switch self {
    case let .image(attachment): return "image:\(attachment.id.uuidString)"
    case let .file(request): return "file:\(request.id.uuidString)"
    }
  }
}

/// 24 pt chip for the collapsed composer. No remove badge on purpose: collapsing
/// must not put a destructive control under the user's thumb.
struct WorkChatCompactAttachmentChip: View {
  let attachment: WorkChatInputAttachment

  var body: some View {
    ZStack {
      RoundedRectangle(cornerRadius: 6, style: .continuous)
        .fill(ADEColor.surfaceBackground.opacity(0.42))
        .frame(width: 24, height: 24)
        .overlay(
          RoundedRectangle(cornerRadius: 6, style: .continuous)
            .stroke(ADEColor.border.opacity(0.34), lineWidth: 0.7)
        )
      if let image = attachment.image {
        Image(uiImage: image)
          .resizable()
          .scaledToFill()
          .frame(width: 24, height: 24)
          .clipShape(RoundedRectangle(cornerRadius: 6, style: .continuous))
      } else {
        Image(systemName: attachment.errorMessage == nil ? attachment.kind.glyph : "exclamationmark.triangle")
          .font(.system(size: 11, weight: .semibold))
          .foregroundStyle(attachment.errorMessage == nil ? ADEColor.textSecondary : ADEColor.warning)
      }
    }
    .accessibilityLabel("Attachment \(attachment.filename)")
  }
}

private struct WorkChatInputAttachmentThumb: View {
  let attachment: WorkChatInputAttachment
  let onOpen: () -> Void
  let onRemove: () -> Void

  private let side: CGFloat = 44
  private let radius: CGFloat = 10

  var body: some View {
    ZStack(alignment: .topTrailing) {
      Button(action: onOpen) {
        ZStack {
          RoundedRectangle(cornerRadius: radius, style: .continuous)
            .fill(ADEColor.surfaceBackground.opacity(0.42))
            .frame(width: side, height: side)

          if let image = attachment.image {
            Image(uiImage: image)
              .resizable()
              .scaledToFill()
              .frame(width: side, height: side)
              .clipShape(RoundedRectangle(cornerRadius: radius, style: .continuous))
              .opacity(attachment.errorMessage == nil ? 1 : 0.45)
            if attachment.errorMessage != nil {
              Image(systemName: "exclamationmark.triangle.fill")
                .font(.system(size: 15, weight: .semibold))
                .foregroundStyle(ADEColor.warning)
            }
          } else if attachment.kind != .image, attachment.errorMessage == nil, !attachment.isLoading {
            documentFace
          } else {
            placeholder
          }
        }
        .overlay(
          RoundedRectangle(cornerRadius: radius, style: .continuous)
            .stroke(ADEColor.glassBorder, lineWidth: 0.75)
        )
        .shadow(color: Color.black.opacity(0.12), radius: 3, x: 0, y: 1)
      }
      .buttonStyle(.plain)
      .accessibilityLabel(accessibilityLabel)

      Button(action: onRemove) {
        Image(systemName: "xmark")
          .font(.system(size: 7, weight: .bold))
          .foregroundStyle(Color.white)
          .frame(width: 16, height: 16)
          .background(Color.black.opacity(0.66), in: Circle())
          .overlay(Circle().stroke(Color.white.opacity(0.7), lineWidth: 1))
      }
      .buttonStyle(.plain)
      // The 16pt badge keeps a 32pt hit area without growing the tile.
      .frame(width: 32, height: 32, alignment: .topTrailing)
      .contentShape(Rectangle())
      .offset(x: 6, y: -6)
      // The tray now stages videos and documents too, so the label follows the
      // chip's kind rather than always saying "image".
      .accessibilityLabel("Remove \(attachment.kind.rawValue)")
    }
  }

  /// Non-image chips carry a glyph and their name — a video or a PDF has no
  /// thumbnail the composer can render without decoding the whole file.
  private var documentFace: some View {
    VStack(spacing: 2) {
      Image(systemName: attachment.kind == .file ? "doc.text" : attachment.kind.glyph)
        .font(.system(size: 15, weight: .semibold))
        .foregroundStyle(ADEColor.textSecondary)
      Text((attachment.filename as NSString).pathExtension.uppercased())
        .font(.system(size: 8, weight: .bold))
        .foregroundStyle(ADEColor.textMuted)
        .lineLimit(1)
    }
    .frame(width: side, height: side)
  }

  @ViewBuilder
  private var placeholder: some View {
    switch attachment.state {
    case .loading:
      ProgressView()
        .controlSize(.small)
        .tint(ADEColor.textSecondary)
    case .ready:
      Image(systemName: "photo")
        .font(.system(size: 15, weight: .semibold))
        .foregroundStyle(ADEColor.textSecondary)
    case .failed, .uploadFailed:
      Image(systemName: "photo.badge.exclamationmark")
        .font(.system(size: 15, weight: .semibold))
        .foregroundStyle(ADEColor.warning)
    }
  }

  private var accessibilityLabel: String {
    switch attachment.state {
    case .loading:
      return "Image loading"
    case .ready:
      return "Open attached image"
    case .failed(let message):
      return "Image failed. \(message)"
    case .uploadFailed:
      return "Image failed. \(workChatAttachmentUploadFailedMessage)"
    }
  }
}

/// A STAGED image's preview: the one place a picture can still be marked up.
/// Sent pictures open in the transcript's read-only viewer instead.
private struct WorkChatInputAttachmentPreview: View {
  let attachment: WorkChatInputAttachment
  /// An earlier annotation's original is kept for this attachment.
  let canRevertAnnotation: Bool
  let onRemove: () -> Void
  /// The flattened picture, to replace this attachment's bytes in place. Nil
  /// on success; otherwise what went wrong, and the editor stays open.
  let onAnnotate: (UIImage) -> String?
  let onRevertAnnotation: () -> Void

  @Environment(\.dismiss) private var dismiss
  @State private var annotating = false

  private var canAnnotate: Bool {
    attachment.kind == .image && attachment.image != nil && !attachment.isLoading
  }

  var body: some View {
    NavigationStack {
      VStack(spacing: 16) {
        if let image = attachment.image {
          Image(uiImage: image)
            .resizable()
            .scaledToFit()
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(Color.black.opacity(0.18), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        } else if attachment.isLoading {
          ProgressView("Loading image…")
            .foregroundStyle(ADEColor.textSecondary)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        } else {
          VStack(spacing: 10) {
            Image(systemName: "photo.badge.exclamationmark")
              .font(.system(size: 34, weight: .semibold))
              .foregroundStyle(ADEColor.warning)
            Text(attachment.errorMessage ?? "This image could not be loaded.")
              .font(.body)
              .foregroundStyle(ADEColor.textSecondary)
              .multilineTextAlignment(.center)
          }
          .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
      }
      .padding(16)
      .background(ADEColor.pageBackground.ignoresSafeArea())
      .navigationTitle("Attached image")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .topBarLeading) {
          Button("Done") { dismiss() }
        }
        ToolbarItemGroup(placement: .topBarTrailing) {
          Button {
            annotating = true
          } label: {
            Label("Annotate", systemImage: "pencil.tip.crop.circle")
          }
          .disabled(!canAnnotate)

          Button {
            if let image = attachment.image {
              UIPasteboard.general.image = image
              ADEHaptics.success()
            }
          } label: {
            Label("Copy", systemImage: "doc.on.doc")
          }
          .disabled(attachment.image == nil)

          Button(role: .destructive) {
            onRemove()
          } label: {
            Label("Remove", systemImage: "trash")
          }
        }
      }
    }
    .fullScreenCover(isPresented: $annotating) {
      if let image = attachment.image {
        WorkImageAnnotatorSheet(
          image: image,
          canRevert: canRevertAnnotation,
          onDone: onAnnotate,
          onRevert: onRevertAnnotation
        )
      }
    }
  }
}

private func workChatAttachmentStableIdentity(_ ref: AgentChatFileRef) -> String {
  let type = ref.type.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
  let path = ref.path.trimmingCharacters(in: .whitespacesAndNewlines)
  let url = ref.url?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
  return "\(type.count):\(type)|\(path.count):\(path)|\(url.count):\(url)"
}

private struct WorkChatAttachmentItem: Identifiable {
  let id: String
  let attachment: AgentChatFileRef
}

private func workChatAttachmentItems(_ attachments: [AgentChatFileRef]) -> [WorkChatAttachmentItem] {
  var seen: [String: Int] = [:]
  return attachments.map { attachment in
    let baseId = workChatAttachmentStableIdentity(attachment)
    let occurrence = seen[baseId, default: 0]
    seen[baseId] = occurrence + 1
    let id = occurrence == 0 ? baseId : "\(baseId)#\(occurrence)"
    return WorkChatAttachmentItem(id: id, attachment: attachment)
  }
}

enum WorkChatAttachmentTrayStyle {
  /// Standalone tray below the bubble (composer / legacy layout).
  case standalone
  /// Thumbnails live inside the user bubble, matching desktop `ChatAttachmentTray`.
  case embeddedInBubble
}

/// Compact attachment tray for user messages — mirrors desktop's
/// `ChatAttachmentTray` with mobile-friendly placeholders when image bytes
/// have not synced from the desktop host yet.
struct WorkChatAttachmentTray: View {
  let attachments: [AgentChatFileRef]
  var alignment: HorizontalAlignment = .trailing
  var style: WorkChatAttachmentTrayStyle = .standalone

  @Environment(\.workChatLaneId) private var laneId
  @Environment(\.workChatRequestedCwd) private var requestedCwd

  private var chipSize: CGFloat {
    style == .embeddedInBubble ? 56 : 72
  }

  var body: some View {
    VStack(alignment: alignment, spacing: 6) {
      if style == .standalone, attachments.count > 1 {
        Text("\(attachments.count) attachments")
          .font(.caption2.weight(.semibold))
          .foregroundStyle(ADEColor.textMuted)
      }

      if style == .embeddedInBubble {
        LazyVGrid(
          columns: [GridItem(.adaptive(minimum: chipSize, maximum: chipSize), spacing: 8)],
          alignment: alignment,
          spacing: 8
        ) {
          ForEach(workChatAttachmentItems(attachments)) { item in
            WorkChatAttachmentChip(attachment: item.attachment, size: chipSize)
          }
        }
      } else {
        ScrollView(.horizontal, showsIndicators: false) {
          HStack(spacing: 8) {
            ForEach(workChatAttachmentItems(attachments)) { item in
              WorkChatAttachmentChip(attachment: item.attachment, size: chipSize)
            }
          }
        }
      }
    }
    .frame(maxWidth: .infinity, alignment: alignment == .trailing ? .trailing : .leading)
    .accessibilityElement(children: .contain)
    .accessibilityLabel(workChatAttachmentAccessibilityLabel(attachments))
  }
}

private struct WorkChatAttachmentChip: View {
  let attachment: AgentChatFileRef
  var size: CGFloat = 72

  /// Not `@EnvironmentObject`: user bubbles render this chip inside transcript
  /// cells (see `WorkSyncServiceReference`).
  @Environment(\.workSyncService) private var syncReference
  @Environment(\.workChatLaneId) private var laneId
  @Environment(\.workChatRequestedCwd) private var requestedCwd
  @Environment(\.workChatIsPersonal) private var isPersonalChat
  @Environment(\.workChatSessionId) private var chatSessionId
  @Environment(\.displayScale) private var displayScale

  @State private var previewImage: UIImage?
  @State private var loadFailed = false
  @State private var filePreview: WorkChatAttachmentPreviewRequest?

  private var isUploading: Bool {
    workAttachmentIsPendingUpload(attachment)
  }

  var body: some View {
    Group {
      if workChatAttachmentIsImage(attachment) {
        imageChip
      } else {
        fileChip
      }
    }
    .task(id: workChatAttachmentStableIdentity(attachment)) {
      await loadPreviewIfNeeded()
    }
    // The same picture feeds the bubble's inline `[Image #k]` chip.
    .onChange(of: previewImage) { _, image in
      guard let image, !workAttachmentIsPendingUpload(attachment) else { return }
      WorkChatAttachmentThumbnailStore.shared.store(image, forPath: attachment.path)
    }
  }

  private var imageChip: some View {
    ZStack {
      RoundedRectangle(cornerRadius: 8, style: .continuous)
        .fill(Color.white.opacity(0.08))
        .frame(width: size, height: size)
        .overlay(
          RoundedRectangle(cornerRadius: 8, style: .continuous)
            .stroke(Color.white.opacity(0.16), lineWidth: 0.8)
        )

      if let previewImage {
        Image(uiImage: previewImage)
          .resizable()
          .scaledToFill()
          .frame(width: size, height: size)
          .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
          .opacity(isUploading ? 0.55 : 1)
          .overlay {
            if isUploading {
              ProgressView()
                .controlSize(.small)
                .tint(Color.white)
            }
          }
      } else {
        VStack(spacing: 4) {
          Image(systemName: loadFailed ? "photo.badge.exclamationmark" : "photo")
            .font(.system(size: 18, weight: .semibold))
            .foregroundStyle(Color.white.opacity(0.82))
          Text(loadFailed ? "No preview" : (isUploading ? "Sending" : "Image"))
            .font(.system(size: 9, weight: .semibold))
            .foregroundStyle(Color.white.opacity(0.72))
            .lineLimit(1)
        }
      }
    }
    .accessibilityLabel(
      isUploading
        ? "Image attachment, sending"
        : "Image attachment \(workChatAttachmentDisplayName(attachment))"
    )
  }

  private var fileChip: some View {
    Button {
      filePreview = WorkChatAttachmentPreviewRequest(
        filename: workChatAttachmentDisplayName(attachment),
        kind: workChatAttachmentRefKind(attachment),
        source: .hostPath(attachment.path),
        // Without the owning session the host resolves this path against
        // whichever project is active, so a file from another project's chat
        // fails to load.
        chatSessionId: chatSessionId
      )
    } label: {
      fileChipFace
    }
    .buttonStyle(.plain)
    .sheet(item: $filePreview) { request in
      WorkChatAttachmentPreviewSheet(request: request)
    }
  }

  private var fileChipFace: some View {
    HStack(spacing: 6) {
      Image(systemName: workChatAttachmentRefKind(attachment).glyph)
        .font(.system(size: 11, weight: .bold))
      Text(workChatAttachmentDisplayName(attachment))
        .font(.caption2.weight(.semibold))
        .lineLimit(1)
        .truncationMode(.middle)
    }
    .foregroundStyle(Color.white.opacity(0.9))
    .padding(.horizontal, 10)
    .padding(.vertical, 7)
    .background(Color.white.opacity(0.10), in: Capsule(style: .continuous))
    .overlay(
      Capsule(style: .continuous)
        .stroke(Color.white.opacity(0.18), lineWidth: 0.8)
    )
    .frame(maxWidth: 220)
    .accessibilityLabel("File attachment \(workChatAttachmentDisplayName(attachment))")
  }

  @MainActor
  private func loadPreviewIfNeeded() async {
    guard workChatAttachmentIsImage(attachment) else { return }
    // The phone already holds this image if it is the one being sent — while it
    // uploads under a placeholder path, and afterwards under the host path it
    // was promoted to. Resolving locally avoids both a placeholder flash across
    // the swap and a re-download of our own upload.
    if let local = WorkPendingUploadPreviewStore.shared.image(forPath: attachment.path) {
      previewImage = local
      loadFailed = false
      return
    }
    if workAttachmentIsPendingUpload(attachment) {
      previewImage = nil
      loadFailed = false
      return
    }
    let maxPixelSize = max(workChatAttachmentPreviewMinimumPixels, ceil(size * displayScale))
    if attachment.type == "image-url", let urlString = attachment.url,
       let url = URL(string: urlString), let scheme = url.scheme?.lowercased(),
       scheme == "http" || scheme == "https" {
      do {
        let data = try await workChatRemoteImageData(from: url)
        if let image = WorkChatAttachmentImagePreview.downsampledImage(data: data, maxPixelSize: maxPixelSize) {
          previewImage = image
          loadFailed = false
          return
        }
      } catch {
        loadFailed = true
        return
      }
    }

    guard let syncService = syncReference.service else {
      loadFailed = true
      return
    }
    if isPersonalChat {
      guard syncService.canInvokeRemoteAction("personalChats.getImageDataUrl") else {
        loadFailed = true
        return
      }
      do {
        let dataUrl = try await syncService.personalChatImageDataUrl(path: attachment.path)
        if let image = WorkChatAttachmentImagePreview.image(fromDataUrl: dataUrl, maxPixelSize: maxPixelSize) {
          previewImage = image
          loadFailed = false
          return
        }
        loadFailed = true
        return
      } catch {
        loadFailed = true
        return
      }
    }

    // The chat's own machine first: a chat on an ADE Cloud computer or a
    // second computer keeps its files there, not on the focused machine.
    if let chatSessionId, !chatSessionId.isEmpty,
       let dataUrl = try? await syncService.chatScopedImageDataUrl(sessionId: chatSessionId, path: attachment.path),
       let image = WorkChatAttachmentImagePreview.image(fromDataUrl: dataUrl, maxPixelSize: maxPixelSize) {
      previewImage = image
      loadFailed = false
      return
    }

    guard let laneId, !laneId.isEmpty else {
      loadFailed = true
      return
    }

    do {
      let workspaces = try await syncService.listWorkspaces()
      guard let workspace = workFilesWorkspace(for: laneId, in: workspaces) else {
        loadFailed = true
        return
      }
      let relativePath = normalizeWorkFileReference(
        attachment.path,
        workspaceRoot: workspace.rootPath,
        requestedCwd: requestedCwd
      )
      guard !relativePath.isEmpty else {
        loadFailed = true
        return
      }
      let blob = try await syncService.readFile(workspaceId: workspace.id, path: relativePath)
      if let dataUrl = blob.dataUrl,
         let image = WorkChatAttachmentImagePreview.image(fromDataUrl: dataUrl, maxPixelSize: maxPixelSize) {
        previewImage = image
        loadFailed = false
        return
      }
      if blob.isBinary,
         !blob.content.isEmpty,
         let data = WorkChatAttachmentImagePreview.base64DecodedImageData(blob.content, maxBytes: workChatRemoteImageMaxBytes),
         let image = WorkChatAttachmentImagePreview.downsampledImage(data: data, maxPixelSize: maxPixelSize) {
        previewImage = image
        loadFailed = false
        return
      }
      loadFailed = true
    } catch {
      loadFailed = true
    }
  }
}

private func workChatRemoteImageData(from url: URL) async throws -> Data {
  let (bytes, response) = try await workChatRemoteImageSession.bytes(from: url)
  if response.expectedContentLength > Int64(workChatRemoteImageMaxBytes) {
    throw WorkChatRemoteImageError.responseTooLarge
  }

  var data = Data()
  if response.expectedContentLength > 0 {
    data.reserveCapacity(min(Int(response.expectedContentLength), workChatRemoteImageMaxBytes))
  }
  for try await byte in bytes {
    guard data.count < workChatRemoteImageMaxBytes else {
      throw WorkChatRemoteImageError.responseTooLarge
    }
    data.append(byte)
  }
  return data
}

struct WorkChatTranscriptEnvironmentModifier: ViewModifier {
  let provider: String?
  let modelId: String?
  let modelLabel: String?
  let laneId: String
  let requestedCwd: String?
  let isPersonalChat: Bool
  /// The session these messages belong to. Attachment reads are routed by it,
  /// so a chat from another project resolves against ITS project rather than
  /// whichever one happens to be active on the host.
  let sessionId: String?

  func body(content: Content) -> some View {
    content
      .environment(\.workChatProvider, provider)
      .environment(\.workChatModelId, modelId)
      .environment(\.workChatModelLabel, modelLabel)
      .environment(\.workChatLaneId, laneId)
      .environment(\.workChatRequestedCwd, requestedCwd)
      .environment(\.workChatIsPersonal, isPersonalChat)
      .environment(\.workChatSessionId, sessionId)
  }
}

private struct WorkChatLaneIdEnvironmentKey: EnvironmentKey {
  static let defaultValue: String? = nil
}

private struct WorkChatRequestedCwdEnvironmentKey: EnvironmentKey {
  static let defaultValue: String? = nil
}

private struct WorkChatIsPersonalEnvironmentKey: EnvironmentKey {
  static let defaultValue = false
}

private struct WorkChatSessionIdEnvironmentKey: EnvironmentKey {
  static let defaultValue: String? = nil
}

extension EnvironmentValues {
  var workChatLaneId: String? {
    get { self[WorkChatLaneIdEnvironmentKey.self] }
    set { self[WorkChatLaneIdEnvironmentKey.self] = newValue }
  }

  var workChatRequestedCwd: String? {
    get { self[WorkChatRequestedCwdEnvironmentKey.self] }
    set { self[WorkChatRequestedCwdEnvironmentKey.self] = newValue }
  }


  var workChatIsPersonal: Bool {
    get { self[WorkChatIsPersonalEnvironmentKey.self] }
    set { self[WorkChatIsPersonalEnvironmentKey.self] = newValue }
  }

  var workChatSessionId: String? {
    get { self[WorkChatSessionIdEnvironmentKey.self] }
    set { self[WorkChatSessionIdEnvironmentKey.self] = newValue }
  }
}

enum WorkChatAttachmentImagePreview {
  static func base64DecodedImageData(_ base64: String, maxBytes: Int) -> Data? {
    let encodedBytes = base64.utf8.count
    let decodedUpperBound = ((encodedBytes + 3) / 4) * 3
    guard decodedUpperBound <= maxBytes,
          let data = Data(base64Encoded: base64),
          data.count <= maxBytes else {
      return nil
    }
    return data
  }

  static func downsampledImage(data: Data, maxPixelSize: CGFloat) -> UIImage? {
    guard !data.isEmpty, maxPixelSize > 0 else { return nil }
    let sourceOptions = [
      kCGImageSourceShouldCache: false
    ] as CFDictionary
    guard let source = CGImageSourceCreateWithData(data as CFData, sourceOptions) else { return nil }
    let thumbnailOptions = [
      kCGImageSourceCreateThumbnailFromImageAlways: true,
      kCGImageSourceCreateThumbnailWithTransform: true,
      kCGImageSourceShouldCacheImmediately: true,
      kCGImageSourceThumbnailMaxPixelSize: Int(ceil(maxPixelSize))
    ] as CFDictionary
    guard let cgImage = CGImageSourceCreateThumbnailAtIndex(source, 0, thumbnailOptions) else { return nil }
    return UIImage(cgImage: cgImage)
  }

  /// The bytes and MIME type of a `data:<mime>;base64,<payload>` URL, or nil
  /// when it is malformed or decodes past `maxBytes` (checked before the bytes
  /// are allocated). A URL with no type reads as `application/octet-stream`.
  static func decodedDataUrl(_ dataUrl: String, maxBytes: Int) -> (data: Data, mimeType: String)? {
    guard dataUrl.hasPrefix("data:"), let commaIndex = dataUrl.firstIndex(of: ",") else { return nil }
    let header = dataUrl[dataUrl.index(dataUrl.startIndex, offsetBy: 5)..<commaIndex]
    let parameters = header.split(separator: ";", omittingEmptySubsequences: false)
    guard parameters.dropFirst().contains(where: { $0.lowercased() == "base64" }) else { return nil }
    let declared = parameters.first.map { $0.trimmingCharacters(in: .whitespaces).lowercased() } ?? ""
    let base64 = String(dataUrl[dataUrl.index(after: commaIndex)...])
    guard let data = base64DecodedImageData(base64, maxBytes: maxBytes) else { return nil }
    return (data, declared.isEmpty ? "application/octet-stream" : declared)
  }

  static func image(
    fromDataUrl dataUrl: String,
    maxPixelSize: CGFloat,
    maxBytes: Int = workChatRemoteImageMaxBytes
  ) -> UIImage? {
    guard let commaIndex = dataUrl.firstIndex(of: ",") else { return nil }
    let base64 = String(dataUrl[dataUrl.index(after: commaIndex)...])
    guard let data = base64DecodedImageData(base64, maxBytes: maxBytes) else { return nil }
    return downsampledImage(data: data, maxPixelSize: maxPixelSize)
  }
}
