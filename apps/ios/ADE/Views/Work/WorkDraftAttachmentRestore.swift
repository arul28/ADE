import Foundation

// MARK: - Token numbering

extension WorkComposerDraftStore.AttachmentOrdinals {
  /// The numbering `list` gives its tokens: the composer's rule (images count
  /// among images, everything else among files, the limit notice not at all).
  init(numbering list: [WorkChatInputAttachment]) {
    var image: [String] = []
    var file: [String] = []
    for attachment in list where !workChatInputAttachmentIsLimitNotice(attachment) {
      if attachment.kind == .image {
        image.append(attachment.id.uuidString)
      } else {
        file.append(attachment.id.uuidString)
      }
    }
    self.init(image: image, file: file)
  }
}

extension WorkAttachmentTokenGrammar {
  /// Moves every `[Image #k]` / `[File #k: name]` in `text` from the numbering
  /// it was written against (`previous`) to the one `next` gives — the Swift
  /// twin of desktop's `renumberAttachmentTokens`, matched by stable id rather
  /// than path. A token follows its attachment to its new number; a token
  /// whose attachment is gone is dropped; a token that named nothing before
  /// is left as it was.
  @MainActor
  static func renumbered(
    _ text: String,
    from previous: WorkComposerDraftStore.AttachmentOrdinals,
    to next: [WorkChatInputAttachment]
  ) -> String {
    let ns = text as NSString
    let found = Self.tokens(in: ns)
    guard !found.isEmpty else { return text }
    let numbers = WorkComposerPillEngine.attachmentNumbers(
      next.filter { !workChatInputAttachmentIsLimitNotice($0) }
    )
    var out = ""
    var cursor = 0
    for token in found {
      guard let id = previous.id(for: token) else { continue }
      out += ns.substring(with: NSRange(location: cursor, length: token.range.location - cursor))
      if let uuid = UUID(uuidString: id), let number = numbers[uuid] {
        out += number.token
      }
      cursor = NSMaxRange(token.range)
    }
    return out + ns.substring(from: cursor)
  }
}

// MARK: - Per-slot restore

/// What a per-slot draft restore produced.
struct WorkChatDraftAttachmentRestore {
  /// Restored tiles, in the saved order, each under its saved id.
  var attachments: [WorkChatInputAttachment]
  /// The numbering the saved text was written against. Nil for an entry
  /// written before numbering was saved; its text is then left as it was.
  var savedOrdinals: WorkComposerDraftStore.AttachmentOrdinals?
  /// At least one host ref could not be fetched (offline, a resting host, a
  /// different computer) and had no cached copy. Its slot comes back as a
  /// ref-only tile, so nothing is lost while the host is away; the composer
  /// does not write this restore back over the stored entry.
  var hasUnresolvedRefs = false

  /// `text` with its tokens moved to the numbering `list` gives (the restored
  /// tiles, plus anything the composer gained meanwhile after them).
  @MainActor
  func renumberedText(_ text: String, against list: [WorkChatInputAttachment]? = nil) -> String {
    guard let savedOrdinals else { return text }
    return WorkAttachmentTokenGrammar.renumbered(text, from: savedOrdinals, to: list ?? attachments)
  }
}

/// One saved attachment slot: its stable id and every copy of it the entry
/// holds.
struct WorkChatDraftAttachmentSlot: Equatable {
  let id: UUID
  var ref: AgentChatFileRef?
  var localFile: WorkComposerDraftAttachmentCache.StoredFile?
}

extension WorkComposerDraftStore.Entry {
  /// Every saved slot, in tray order. An entry written before slot order
  /// existed keeps the order restore always used: refs, then cache-only files.
  var orderedAttachmentSlots: [WorkChatDraftAttachmentSlot] {
    var refsById: [UUID: AgentChatFileRef] = [:]
    var refSlots: [WorkChatDraftAttachmentSlot] = []
    for (index, ref) in attachments.enumerated() {
      let saved = index < attachmentIds.count ? UUID(uuidString: attachmentIds[index]) : nil
      let id = saved ?? UUID()
      refsById[id] = ref
      refSlots.append(WorkChatDraftAttachmentSlot(id: id, ref: ref))
    }
    var localById: [UUID: WorkComposerDraftAttachmentCache.StoredFile] = [:]
    var localSlots: [WorkChatDraftAttachmentSlot] = []
    for file in localFiles {
      let id = file.id ?? UUID()
      guard localById[id] == nil else { continue }
      localById[id] = file
      localSlots.append(WorkChatDraftAttachmentSlot(id: id, localFile: file))
    }

    var slots: [WorkChatDraftAttachmentSlot] = []
    var placed = Set<UUID>()
    for raw in attachmentOrder {
      guard let id = UUID(uuidString: raw), !placed.contains(id) else { continue }
      guard refsById[id] != nil || localById[id] != nil else {
        // Named in the order but saved nowhere (the cache dropped it over its
        // caps): still a slot, so restore drops it and renumbers around it.
        placed.insert(id)
        slots.append(WorkChatDraftAttachmentSlot(id: id))
        continue
      }
      placed.insert(id)
      slots.append(WorkChatDraftAttachmentSlot(id: id, ref: refsById[id], localFile: localById[id]))
    }
    // Legacy entries (no order), plus anything the order somehow missed.
    for slot in refSlots where !placed.contains(slot.id) {
      placed.insert(slot.id)
      slots.append(WorkChatDraftAttachmentSlot(id: slot.id, ref: slot.ref, localFile: localById[slot.id]))
    }
    for slot in localSlots where !placed.contains(slot.id) {
      placed.insert(slot.id)
      slots.append(slot)
    }
    return slots
  }
}

/// Restores a saved draft's attachments one slot at a time, in saved order.
///
/// Each slot tries its host ref first. A ref that fails comes back from its
/// own cached copy by id. With no cached copy it comes back as a ref-only tile
/// (the same shape a restored document gets) and `hasUnresolvedRefs` is set:
/// a failed fetch usually means the phone is offline or the host is asleep,
/// not that the file is gone, and dropping the slot here used to delete it
/// from the stored draft for good. Only a slot saved nowhere is dropped, and
/// the text is renumbered around it.
///
/// Cancellation (a tab switch, the chat closing) is rethrown at once, never
/// counted as a failed ref, so a half-finished restore loses nothing.
///
/// `resolveRef` must return the attachment under the id it is given.
@MainActor
func workChatRestoreDraftAttachments(
  _ entry: WorkComposerDraftStore.Entry,
  for key: String,
  resolveRef: (AgentChatFileRef, UUID) async throws -> WorkChatInputAttachment
) async throws -> WorkChatDraftAttachmentRestore {
  var result = WorkChatDraftAttachmentRestore(attachments: [], savedOrdinals: entry.attachmentOrdinals)
  for slot in entry.orderedAttachmentSlots {
    try Task.checkCancellation()
    if let ref = slot.ref {
      do {
        let resolved = try await resolveRef(ref, slot.id)
        try Task.checkCancellation()
        if resolved.id == slot.id {
          result.attachments.append(resolved)
          continue
        }
      } catch {
        // A cancelled fetch can surface as a transport error (URLError
        // .cancelled); the task's own flag is the truth.
        if error is CancellationError || Task.isCancelled { throw CancellationError() }
      }
    }
    if let file = slot.localFile,
       let cached = WorkComposerDraftAttachmentCache.read([file], for: key).first {
      if let ref = slot.ref {
        // The ref is dead; the cached bytes are this slot now. Drop a tracked
        // upload that still names the dead ref, so these bytes upload again
        // and the next persist does not write that ref back.
        WorkComposerAttachmentUploads.shared.invalidateIfMatching(id: slot.id, path: ref.path)
      }
      result.attachments.append(cached)
      continue
    }
    if let ref = slot.ref {
      // Same kind as when it was saved, so the saved numbering still holds and
      // the text needs no renumbering for this slot.
      let kind = slot.localFile.flatMap { WorkChatInputAttachmentKind(rawValue: $0.kind) }
        ?? workChatAttachmentRefKind(ref)
      result.hasUnresolvedRefs = true
      result.attachments.append(WorkChatInputAttachment(
        id: slot.id,
        filename: slot.localFile?.filename ?? workChatAttachmentDisplayName(ref),
        mimeType: slot.localFile?.mimeType ?? (kind == .image ? "image/jpeg" : "application/octet-stream"),
        kind: kind,
        hostRef: ref,
        state: .ready
      ))
    }
  }
  return result
}
