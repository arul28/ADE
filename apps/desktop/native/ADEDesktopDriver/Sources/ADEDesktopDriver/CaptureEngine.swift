/// Pixels: screenshots, the numbered element map, the H.264 live stream, and
/// recordings. The loopback byte server and the VideoToolbox encoder it drives
/// live next door in `StreamByteServer.swift` and `H264Encoder.swift`.
///
/// Every capture is display-scoped or window-scoped, never screen-scoped. That
/// is one of the three rules the whole feature's isolation rests on: a lane
/// looks at its own display, or at one window on it, and can never accidentally
/// be handed a frame of the user's desktop.
///
/// The stream is deliberately the same shape as the iOS simulator's: Annex-B
/// H.264 access units behind the 12-byte `StreamRecord` header, over loopback
/// TCP. The renderer's reader is then one implementation for both surfaces
/// instead of two that drift. This driver serves the raw byte stream on
/// 127.0.0.1 and nothing else; the token-guarded HTTP endpoint in front of it is
/// the Node service's job.

import AVFoundation
import AppKit
import CoreGraphics
import CoreMedia
import CoreVideo
import Foundation
import Network
import ScreenCaptureKit
import VideoToolbox
import ADEDesktopDriverCore

enum CaptureError: Error {
    case noSurface(String)
    case failed(String)
}

// ---------------------------------------------------------------------------
// Frame source
// ---------------------------------------------------------------------------

/// The frame that arrives before a stream's state exists.
///
/// `startCaptureStream` pumps the run loop until ScreenCaptureKit confirms the
/// start, and the first frame often arrives inside that pump — before
/// `streams[laneId]` is assigned. A still, new display sends no second frame,
/// so dropping that one left `lastBuffer` nil for good: the keyframe on reader
/// attach and the 1 s keep-alive had nothing to re-encode, and every viewer got
/// the config record and no picture. Guarded by `CaptureEngine.lock`.
final class EarlyFrameBox {
    var buffer: CVPixelBuffer?
    var presentationTime: CMTime = .zero
}

@available(macOS 12.3, *)
final class CaptureFrameSink: NSObject, SCStreamOutput, SCStreamDelegate {
    private let onFrame: (CMSampleBuffer) -> Void
    private let onError: (Error) -> Void

    init(onFrame: @escaping (CMSampleBuffer) -> Void, onError: @escaping (Error) -> Void) {
        self.onFrame = onFrame
        self.onError = onError
    }

    func stream(_ stream: SCStream, didOutputSampleBuffer sampleBuffer: CMSampleBuffer, of type: SCStreamOutputType) {
        guard type == .screen, CMSampleBufferGetImageBuffer(sampleBuffer) != nil else { return }
        onFrame(sampleBuffer)
    }

    private let startLock = NSLock()
    private var startWatcher: ((Error) -> Void)?
    /// The stream this sink belongs to now: the attempt being started, then
    /// the one that started. One sink serves every retry's stream, and an
    /// abandoned attempt can still report a stop later. That report is about a
    /// stream nobody uses, so it must neither end the current attempt nor tell
    /// the client a running capture was interrupted.
    private weak var currentStream: SCStream?

    /// While a start waits for its completion, a stop error belongs to that
    /// start and goes to `watcher`, not to `onError`. ScreenCaptureKit can stop
    /// a stream with an error (-3805, the app connection interrupted) and then
    /// never call the start's completion; without this the start sat out its
    /// whole wait, every retry did the same, and a 15s request ran past 30s.
    func watchStart(_ stream: SCStream, _ watcher: @escaping (Error) -> Void) {
        startLock.lock()
        currentStream = stream
        startWatcher = watcher
        startLock.unlock()
    }

    /// The start answered or was given up on. Later stops go to `onError`.
    func endStartWatch() {
        startLock.lock()
        startWatcher = nil
        startLock.unlock()
    }

    func stream(_ stream: SCStream, didStopWithError error: Error) {
        startLock.lock()
        let isCurrent = currentStream === stream
        let watcher = startWatcher
        startLock.unlock()
        guard isCurrent else { return }
        if let watcher {
            watcher(error)
            return
        }
        onError(error)
    }
}

// ---------------------------------------------------------------------------
// The engine
// ---------------------------------------------------------------------------

final class CaptureEngine {
    struct StreamState {
        var server: StreamByteServer
        var encoder: H264Encoder
        var stream: SCStream
        var sink: AnyObject
        var fps: Int
        var width: Int
        var height: Int
        /// The display this stream captures, kept so a stream that ScreenCaptureKit
        /// has delivered no frame for can still be seeded through the screenshot
        /// path.
        var displayId: CGDirectDisplayID
        var codec: String?
        var startedAt: Date
        /// The last frame ScreenCaptureKit delivered, kept so a reader that
        /// attaches to a still screen can be handed a keyframe of it. While
        /// `hadRealFrame` is false this is a screenshot standing in for one.
        var lastBuffer: CVPixelBuffer?
        var lastPresentationTime: CMTime
        /// Whether ScreenCaptureKit has delivered a frame of its own. Until it
        /// has, the picture is a screenshot taken for the reader and must keep
        /// being retaken: a still re-broadcast every second is a frozen screen
        /// presented as a live one.
        var hadRealFrame: Bool
        /// Whether a screenshot is out. Set before the capture leaves, cleared
        /// when it lands, so the 1 s keep-alive cannot stack a second capture
        /// behind a slow one.
        var seedingFrame: Bool
        /// Screenshots that came back with no picture, one after another. The
        /// retry slows down as it climbs, to at most one every
        /// `maxSeedBackoff`, so a lane whose capture is broken and whose
        /// screenshots are broken too does not run a capture a second for ever.
        /// It never stops trying: a reader that stays attached is owed a
        /// picture, not the last one the desktop moved on from. A reader
        /// attaching starts the count again.
        var seedFailures: Int
        /// When the last screenshot left, for the failure backoff.
        var lastSeedAttemptAt: Date?
        /// When the encoder last produced an access unit, for the keepalive.
        var lastEncodedAt: Date
        var keepAlive: DispatchSourceTimer?
        /// Whether the captured picture includes the system pointer.
        var showsCursor: Bool
    }

    struct RecordingState {
        var writer: AVAssetWriter
        var input: AVAssetWriterInput
        var adaptor: AVAssetWriterInputPixelBufferAdaptor
        var stream: SCStream
        var sink: AnyObject
        var filePath: String
        var startedAt: Date
        /// ScreenCaptureKit's timestamp for the first frame. Every later frame
        /// is placed by its distance from this one.
        var firstPresentationTime: CMTime?
        /// When the first frame arrived, by the wall clock. `record.stop`
        /// measures the recording's real length from here.
        var firstFrameAt: Date?
        /// Where each frame goes in the file, with still stretches cut.
        var idleCut: RecordingIdleCut
        /// The newest frame the idle cut skipped, so a small change during a
        /// final still (a clock tick) is still what the file ends on.
        var pendingBuffer: CVPixelBuffer?
        /// What is recorded and at what size, so a recording of a screen that
        /// never changed can still be written from one still picture.
        var displayId: CGDirectDisplayID = 0
        var windowId: CGWindowID?
        /// The newest picture written and its time in the file. An MP4 track
        /// ends at its last sample, so a stop repeats it at the end time, or a
        /// screen that went still before the stop is missing from the file.
        var lastAppended: CVPixelBuffer?
        var lastAppendedTime: Double = -1
        var width: Int = 0
        var height: Int = 0
    }

    /// How long a reader may go without a picture on a screen where nothing is
    /// happening.
    ///
    /// ScreenCaptureKit delivers a frame when the content changes and not
    /// otherwise, so an untouched lane desktop is a stream that stops dead
    /// after its first frames — which is exactly the state a viewer opening the
    /// tab arrives in. The engine re-encodes the last captured frame as a
    /// keyframe at this cadence while somebody is reading, so the picture is
    /// never more than a second away and a reconnecting viewer is never
    /// waiting on the desktop to do something.
    private static let keepAliveInterval: TimeInterval = 1.0

    private var streams: [String: StreamState] = [:]
    /// Whether each lane's stream should draw the system pointer.
    ///
    /// Kept per lane rather than only inside `StreamState` because the fact
    /// outlives any one stream: a lane whose user holds control while the view
    /// reconnects must come back with the pointer still visible, and the
    /// service should be able to state the intention whether or not an encoder
    /// happens to be running at that instant.
    private var cursorVisibleByLane: [String: Bool] = [:]
    private var recordings: [String: RecordingState] = [:]
    /// Appended frames per recording lane, so "captured nothing" is a fact this
    /// process can state before `record.stop` decides what to do with a file.
    private var recordedFrameCounts: [String: Int] = [:]
    /// Lanes whose stream or recording is starting. A stop cancels the
    /// start; a second start is refused. See `CaptureStartReservations`.
    private let startingStreams = CaptureStartReservations()
    private let startingRecordings = CaptureStartReservations()
    private let lock = NSRecursiveLock()
    /// Where the screenshot that seeds a frame-less stream is taken.
    ///
    /// Serial, so the 1 s keep-alive cannot pile captures up behind a slow one,
    /// and off the main thread, which `captureImage` must never hold while its
    /// nested run-loop pump waits for ScreenCaptureKit.
    private let seedQueue = DispatchQueue(label: "com.ade.desktop-driver.seed")
    /// Serialises recording appends against the stop path.
    ///
    /// AVFoundation is explicit that `finishWriting` must not run concurrently
    /// with `appendPixelBuffer`, and that every append must have returned before
    /// it is invoked; the sample handler queue and the main thread are exactly
    /// the two threads that made that a race. A recording stop takes this lock
    /// first, so by the time it marks the input finished and asks the writer to
    /// close, no append can be in flight — and a frame that arrives afterwards
    /// waits for the stop and then finds its state gone.
    private let appendLock = NSLock()
    /// Writers whose finalize outlived the stop budget.
    ///
    /// A writer that is still finishing must not be released: AVFoundation
    /// finalises the moov asynchronously, and dropping the last reference
    /// mid-write is how a slow mux turns into a corrupt file. Kept only until
    /// their completion fires, which the completion itself reports.
    private var abandonedWriters: [AVAssetWriter] = []
    private let log: (String) -> Void
    private let emit: (DriverEvent) -> Void

    /// How long `record.stop` waits for `finishWriting` before answering.
    ///
    /// The operation the test drive wedged on waited fifteen seconds and still
    /// had not seen the completion. A correct close of a handful of frames is
    /// milliseconds (measured: ~20ms), so two seconds is a generous budget that
    /// still fails fast; a writer that needs longer is registered as abandoned
    /// rather than blocking the driver's single main thread.
    static let recordingFinalizeBudget: TimeInterval = 2.0

    init(log: @escaping (String) -> Void, emit: @escaping (DriverEvent) -> Void) {
        self.log = log
        self.emit = emit
    }

    // -----------------------------------------------------------------------
    // Content lookup
    // -----------------------------------------------------------------------

    @available(macOS 12.3, *)
    private func shareableContent(deadline: Date? = nil) throws -> SCShareableContent {
        let box = ValueBox<Result<SCShareableContent, Error>>()
        SCShareableContent.getExcludingDesktopWindows(true, onScreenWindowsOnly: false) { content, error in
            if let content {
                box.set(.success(content))
            } else {
                box.set(.failure(error ?? CaptureError.failed("ScreenCaptureKit returned no content.")))
            }
        }
        RunLoopPump.wait(until: { box.value != nil }, timeout: Self.waitWithin(10, deadline))
        switch box.value {
        case .success(let content):
            return content
        case .failure(let error):
            throw error
        case nil:
            throw CaptureError.failed("ScreenCaptureKit did not answer in time. Screen Recording may not be granted.")
        }
    }

    @available(macOS 12.3, *)
    private func filter(
        displayId: CGDirectDisplayID,
        windowId: CGWindowID?,
        deadline: Date? = nil
    ) throws -> (SCContentFilter, Int, Int) {
        let content = try shareableContent(deadline: deadline)
        if let windowId, let window = content.windows.first(where: { $0.windowID == windowId }) {
            let filter = SCContentFilter(desktopIndependentWindow: window)
            return (filter, Int(window.frame.width), Int(window.frame.height))
        }
        // A window capture with no display to fall back to (App Control records
        // one app window, not a lane display). A window that is not listed yet
        // is a race worth retrying; one that closed is not, and the retry
        // budget runs out on it.
        if let windowId, displayId == 0 {
            throw CaptureError.noSurface("Window \(windowId) is not available to ScreenCaptureKit. It may have closed.")
        }
        if displayId != 0, let display = content.displays.first(where: { $0.displayID == displayId }) {
            let filter = SCContentFilter(display: display, excludingWindows: content.windows.filter { $0.windowID == ScreenPulse.windowId })
            return (filter, display.width, display.height)
        }
        throw CaptureError.noSurface(
            displayId == 0
                ? "This lane is in offscreen-region mode, which has no display surface to capture. "
                    + "Capture one of its windows instead."
                : "No ScreenCaptureKit content for display \(displayId)."
        )
    }

    /// `filter`, with the same patience as a capture start.
    ///
    /// A display or a window is often missing from `SCShareableContent` for a
    /// beat after it appears — a virtual display that was just created, a
    /// window belonging to an app that was just launched. Sizing a capture is
    /// the first thing every caller does, so without this the retry below never
    /// gets a chance to run: the request has already failed on the measurement.
    @available(macOS 12.3, *)
    private func retryingFilter(
        displayId: CGDirectDisplayID,
        windowId: CGWindowID?,
        label: String,
        deadline: Date? = nil
    ) throws -> (SCContentFilter, Int, Int) {
        var attempt = 0
        while true {
            do {
                return try filter(displayId: displayId, windowId: windowId, deadline: deadline)
            } catch {
                guard displayId != 0 || windowId != nil,
                      attempt < Self.startBackoffs.count,
                      !Self.budgetSpent(deadline),
                      Self.isRetryableStartFailure(error)
                else { throw error }
                log("\(label) has no capture surface yet (\(Self.describe(error))); retrying in \(Int(Self.startBackoffs[attempt] * 1000))ms")
                RunLoopPump.wait(until: { false }, timeout: Self.waitWithin(Self.startBackoffs[attempt], deadline))
                attempt += 1
            }
        }
    }

    // -----------------------------------------------------------------------
    // Starting a capture
    // -----------------------------------------------------------------------

    /// The backoff between attempts to start a ScreenCaptureKit capture.
    ///
    /// An app that launched a moment ago is the case this exists for. Starting
    /// a stream within a few seconds of `app.launch` fails inside
    /// ScreenCaptureKit with `-3805` ("application connection being
    /// interrupted") roughly every time: the window server is still rebuilding
    /// the connection the new process just made, and the capture session is
    /// refused rather than queued. It is a transient state measured in
    /// hundreds of milliseconds, so the fix is to ask again rather than to make
    /// every caller sleep ten seconds before it records. Five seconds of
    /// budget, refreshing `SCShareableContent` each time so an attempt is never
    /// made against a stale content snapshot.
    static let startBackoffs: [TimeInterval] = [0.25, 0.5, 1.0, 2.0]

    /// How long the frame inside one `observe` may spend, retries and content
    /// lookups included.
    ///
    /// Derived from the driver's other clocks, not chosen. `observe` is the only
    /// caller on the agent path: its accessibility walk is bounded at
    /// `AXTimeouts.observeWalk` (5 s), the driver's watchdog answers at 15 s and
    /// the service gives up at 20 s. The capture half had no bound of its own —
    /// a 10 s wait per `SCScreenshotManager` attempt, up to five attempts
    /// (`startBackoffs`), each re-resolving the content filter with its own
    /// 10 s `SCShareableContent` wait — so one stalled ScreenCaptureKit call ran
    /// for the better part of a minute and the watchdog answered `observe` on
    /// its behalf ("observe did not complete within 15s") while the handler was
    /// alive and pumping the run loop. That is the failure this bounds, at the
    /// walk's own 5 s: this plus the walk plus the window list is what has to
    /// fit under the watchdog's 15 s and the service's 20 s. A frame that does
    /// not arrive is not a failure of the observation — the element tree is
    /// what an agent acts on, and `observe` already reports a capture that
    /// produced no frame.
    static let observeScreenshotBudget: TimeInterval = 5

    /// How long one explicit `screenshot` op may spend, retries and content
    /// lookups included.
    ///
    /// The agent's `screenshot` action wants the picture itself, so a frame
    /// that is slow but healthy must succeed. It is not bound by the walk's
    /// 5 s; it is bounded by the watchdog's 15 s (a handler past it is answered
    /// on its behalf) with a margin, so 10 s. Past that the capture is treated
    /// as stalled, the same as before, just with room for a slow start.
    static let explicitScreenshotBudget: TimeInterval = 10

    /// How long one wait may run: its own ceiling, or what is left of a budget
    /// handed down when that is less. `nil` is a caller with no budget.
    static func waitWithin(_ ceiling: TimeInterval, _ deadline: Date?) -> TimeInterval {
        guard let deadline else { return ceiling }
        return max(0.05, min(ceiling, deadline.timeIntervalSinceNow))
    }

    /// Whether a budget handed down is spent. `nil` is a caller with none.
    static func budgetSpent(_ deadline: Date?) -> Bool {
        guard let deadline else { return false }
        return Date() >= deadline
    }

    /// The `SCStreamError` codes worth trying again.
    ///
    /// Everything here describes the world being momentarily not ready — a
    /// connection being rebuilt, a content list that has not caught up with a
    /// display or a window that exists. The codes deliberately left out are the
    /// permanent ones: `userDeclined` (-3801) and `missingEntitlements`
    /// (-3803) are answers, not races, and retrying them only delays a message
    /// the user needs to read.
    static let retryableStartCodes: Set<Int> = [
        -3802, // failedToStart
        -3804, // failedApplicationConnectionInvalid
        -3805, // failedApplicationConnectionInterrupted
        -3806, // failedNoMatchingApplicationContext
        -3811, // internalError
        -3813, // noWindowList
        -3814, // noDisplayList
        -3815, // noCaptureSource
    ]

    static func isRetryableStartFailure(_ error: Error) -> Bool {
        if let captureError = error as? CaptureError {
            switch captureError {
            case .noSurface:
                // A display ScreenCaptureKit has not published yet. The
                // permanent version of this — a lane with no display surface at
                // all — is refused before any capture is attempted, in `filter`.
                return true
            case .failed:
                // Our own "it never answered": worth one more ask.
                return true
            }
        }
        return Self.retryableStartCodes.contains((error as NSError).code)
    }

    private static func describe(_ error: Error) -> String {
        if let captureError = error as? CaptureError {
            switch captureError {
            case .noSurface(let message), .failed(let message): return message
            }
        }
        let nsError = error as NSError
        return "\(nsError.localizedDescription) (\(nsError.domain) \(nsError.code))"
    }

    /// Builds a stream against a freshly resolved content filter and starts it,
    /// retrying the transient refusals above.
    ///
    /// Every exit is a value or a throw, and every attempt that got as far as
    /// an `SCStream` tears that stream down before the next one: a half-started
    /// stream left holding a capture session is the thing that makes the
    /// *second* attempt fail too.
    @available(macOS 12.3, *)
    private func startCaptureStream(
        displayId: CGDirectDisplayID,
        windowId: CGWindowID?,
        configuration: SCStreamConfiguration,
        sink: CaptureFrameSink,
        label: String
    ) throws -> SCStream {
        var attempt = 0
        var lastError: Error = CaptureError.failed("\(label) never started.")
        while true {
            do {
                let (contentFilter, _, _) = try filter(displayId: displayId, windowId: windowId)
                let stream = SCStream(filter: contentFilter, configuration: configuration, delegate: sink)
                do {
                    try stream.addStreamOutput(
                        sink,
                        type: .screen,
                        sampleHandlerQueue: .global(qos: .userInitiated)
                    )
                } catch {
                    stream.stopCapture { _ in }
                    throw error
                }
                let settled = SettledFlag()
                let failure = ValueBox<Error>()
                let stoppedWhileStarting = ValueBox<Error>()
                let start = AbandonableStart()
                sink.watchStart(stream) { error in stoppedWhileStarting.set(error) }
                defer { sink.endStartWatch() }
                stream.startCapture { error in
                    let givenUp = start.answer()
                    failure.set(error)
                    settled.set()
                    // Given up on before it answered: stopped only now, once
                    // it has. Stopping a stream whose start was still pending
                    // interrupted every other stream in the process.
                    if givenUp, error == nil { stream.stopCapture { _ in } }
                }
                RunLoopPump.wait(until: { settled.isSet || stoppedWhileStarting.value != nil }, timeout: 10)
                if !settled.isSet, let stopError = stoppedWhileStarting.value {
                    // The stream stopped before its start answered. Given up on
                    // the same way as a start that never answers, but at once.
                    if start.abandon(), failure.value == nil { stream.stopCapture { _ in } }
                    throw stopError
                }
                guard settled.isSet else {
                    // A completion that never came. Treated as a failure and
                    // never as a success: the old code carried on here, which
                    // handed back a stream that was not capturing and a reply
                    // that said it was. The stream is left to its completion
                    // (see above), unless it answered just now.
                    if start.abandon(), failure.value == nil { stream.stopCapture { _ in } }
                    throw CaptureError.failed("ScreenCaptureKit did not answer the \(label) start request.")
                }
                if let error = failure.value {
                    stream.stopCapture { _ in }
                    throw error
                }
                // Answered, but stopped in the same breath: not a live stream.
                if let stopError = stoppedWhileStarting.value {
                    stream.stopCapture { _ in }
                    throw stopError
                }
                if attempt > 0 {
                    log("\(label) started on attempt \(attempt + 1)")
                }
                return stream
            } catch {
                lastError = error
                guard attempt < Self.startBackoffs.count, Self.isRetryableStartFailure(error) else { break }
                let delay = Self.startBackoffs[attempt]
                log("\(label) start failed (\(Self.describe(error))); retrying in \(Int(delay * 1000))ms")
                // Pumped, not slept: the main thread is still answering every
                // other lane's requests while this one backs off.
                RunLoopPump.wait(until: { false }, timeout: delay)
                attempt += 1
            }
        }
        if case CaptureError.noSurface(let message) = lastError {
            throw CaptureError.noSurface(message)
        }
        throw CaptureError.failed(
            "\(label) could not start after \(attempt + 1) attempts: \(Self.describe(lastError))"
        )
    }

    // -----------------------------------------------------------------------
    // Screenshots
    // -----------------------------------------------------------------------

    /// When the screenshot now waiting on ScreenCaptureKit started, if one is.
    /// Main thread only: `screenshot` is reached from request handlers.
    private var screenshotWaitingSince: Date?

    /// How long a screenshot may have been waiting before a request that
    /// arrives inside its wait is refused rather than stacked on top of it.
    ///
    /// A request that arrives while another waits runs *inside* that wait (the
    /// run-loop pump), and the outer one cannot return until the inner one
    /// has. A healthy frame takes a few hundred milliseconds, so a nested
    /// capture behind one is fine. Past this the capture is stalled, and
    /// every nested capture would add its own full budget to the wait of every
    /// request below it: the observe and screenshot retries that piled up on
    /// 2026-10-13 held each other for minutes.
    static let nestedScreenshotPatience: TimeInterval = 1

    /// One PNG on disk. Returns its pixel size.
    ///
    /// Bounded by `budget`, retries and all: see `observeScreenshotBudget` and
    /// `explicitScreenshotBudget` for why each caller may not wait indefinitely.
    func screenshot(
        laneId: String,
        displayId: CGDirectDisplayID,
        windowId: CGWindowID?,
        path: String,
        budget: TimeInterval
    ) throws -> (width: Int, height: Int) {
        guard #available(macOS 12.3, *) else {
            throw CaptureError.failed("ScreenCaptureKit needs macOS 12.3 or newer.")
        }
        if let since = screenshotWaitingSince {
            let waited = Date().timeIntervalSince(since)
            if waited > Self.nestedScreenshotPatience {
                throw CaptureError.failed(
                    "Another screenshot has waited \(Int(waited.rounded()))s for ScreenCaptureKit; "
                        + "this one was not queued behind it. Try again in a few seconds."
                )
            }
        }
        let outer = screenshotWaitingSince
        if outer == nil { screenshotWaitingSince = Date() }
        defer { if outer == nil { screenshotWaitingSince = nil } }
        let image = try captureImage(
            displayId: displayId,
            windowId: windowId,
            deadline: Date().addingTimeInterval(budget)
        )
        try Self.writePNG(image, to: path)
        return (image.width, image.height)
    }

    @available(macOS 12.3, *)
    private func captureImage(
        displayId: CGDirectDisplayID,
        windowId: CGWindowID?,
        deadline: Date? = nil
    ) throws -> CGImage {
        let (contentFilter, width, height) = try retryingFilter(
            displayId: displayId,
            windowId: windowId,
            label: "screenshot",
            deadline: deadline
        )
        let configuration = SCStreamConfiguration()
        configuration.width = max(1, width)
        configuration.height = max(1, height)
        configuration.showsCursor = false

        if #available(macOS 14.0, *) {
            var attempt = 0
            var lastError: Error = CaptureError.failed("The screenshot never ran.")
            while true {
                // Re-resolved every attempt: a screenshot that failed because
                // the content list was stale must not be retried against the
                // same stale list.
                let attemptFilter = attempt == 0
                    ? contentFilter
                    : (try filter(displayId: displayId, windowId: windowId, deadline: deadline)).0
                let box = ValueBox<Result<CGImage, Error>>()
                SCScreenshotManager.captureImage(
                    contentFilter: attemptFilter,
                    configuration: configuration
                ) { image, error in
                    if let image {
                        box.set(.success(image))
                    } else {
                        box.set(.failure(error ?? CaptureError.failed("ScreenCaptureKit returned no image.")))
                    }
                }
                let attemptWait = Self.waitWithin(10, deadline)
                RunLoopPump.wait(until: { box.value != nil }, timeout: attemptWait)
                switch box.value {
                case .success(let image):
                    if attempt > 0 { log("screenshot succeeded on attempt \(attempt + 1)") }
                    return image
                case .failure(let error):
                    lastError = error
                case nil:
                    // Matched by the client's stall pattern, which samples
                    // this process once: a completion that never comes is
                    // ScreenCaptureKit's side, not the display's.
                    lastError = CaptureError.failed(
                        "ScreenCaptureKit did not answer the screenshot within \(Int(attemptWait.rounded()))s."
                    )
                }
                guard attempt < Self.startBackoffs.count,
                      !Self.budgetSpent(deadline),
                      Self.isRetryableStartFailure(lastError)
                else {
                    let tries = attempt == 0 ? "1 attempt" : "\(attempt + 1) attempts"
                    throw CaptureError.failed(
                        "The screenshot failed after \(tries): \(Self.describe(lastError))"
                    )
                }
                log("screenshot failed (\(Self.describe(lastError))); retrying in \(Int(Self.startBackoffs[attempt] * 1000))ms")
                RunLoopPump.wait(until: { false }, timeout: Self.waitWithin(Self.startBackoffs[attempt], deadline))
                attempt += 1
            }
        }

        // macOS 13: no screenshot API, so one frame is pulled off a short-lived
        // stream. Same content filter, same permission, more ceremony.
        let captured = ValueBox<CGImage>()
        let streamFailure = ValueBox<Error>()
        let sink = CaptureFrameSink(
            onFrame: { sampleBuffer in
                guard captured.value == nil, let buffer = CMSampleBufferGetImageBuffer(sampleBuffer) else { return }
                captured.set(Self.makeImage(from: buffer))
            },
            onError: { streamFailure.set($0) }
        )
        let stream = try startCaptureStream(
            displayId: displayId,
            windowId: windowId,
            configuration: configuration,
            sink: sink,
            label: "screenshot"
        )
        RunLoopPump.wait(until: { captured.value != nil || streamFailure.value != nil }, timeout: Self.waitWithin(10, deadline))
        stream.stopCapture { _ in }
        if let image = captured.value { return image }
        if let error = streamFailure.value { throw error }
        throw CaptureError.failed("No frame arrived from ScreenCaptureKit.")
    }

    static func makeImage(from buffer: CVPixelBuffer) -> CGImage? {
        var image: CGImage?
        VTCreateCGImageFromCVPixelBuffer(buffer, options: nil, imageOut: &image)
        return image
    }

    static func writePNG(_ image: CGImage, to path: String) throws {
        let url = URL(fileURLWithPath: path)
        try FileManager.default.createDirectory(
            at: url.deletingLastPathComponent(),
            withIntermediateDirectories: true
        )
        guard let destination = CGImageDestinationCreateWithURL(
            url as CFURL,
            "public.png" as CFString,
            1,
            nil
        ) else {
            throw CaptureError.failed("Could not open \(path) for writing.")
        }
        CGImageDestinationAddImage(destination, image, nil)
        guard CGImageDestinationFinalize(destination) else {
            throw CaptureError.failed("Could not write \(path).")
        }
    }

    /// The `--map` image: the screenshot with a numbered badge on each element.
    ///
    /// Drawn here rather than in the renderer because the numbers have to line
    /// up with the element list in the same observation, and the only place both
    /// exist at the same instant is this process.
    func writeElementMap(
        laneId: String,
        screenshotPath: String,
        mapPath: String,
        display: DisplayPlacement,
        elements: [ObservedElement]
    ) throws {
        guard let source = CGImageSourceCreateWithURL(URL(fileURLWithPath: screenshotPath) as CFURL, nil),
              let base = CGImageSourceCreateImageAtIndex(source, 0, nil)
        else {
            throw CaptureError.failed("Could not read \(screenshotPath) back to draw the element map.")
        }
        let width = base.width
        let height = base.height
        guard let context = CGContext(
            data: nil,
            width: width,
            height: height,
            bitsPerComponent: 8,
            bytesPerRow: 0,
            space: CGColorSpaceCreateDeviceRGB(),
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        ) else {
            throw CaptureError.failed("Could not build a drawing context for the element map.")
        }
        context.draw(base, in: CGRect(x: 0, y: 0, width: width, height: height))

        let pixelScale = CGFloat(width) / max(1, display.width)
        for element in elements {
            // Global points → display-local points → capture pixels, then flip:
            // CoreGraphics bitmap contexts are bottom-left origin and the rest of
            // this driver is top-left.
            let local = Geometry.toLocal(point: CGPoint(x: element.frame.midX, y: element.frame.midY), display: display)
            let x = local.x * pixelScale
            let y = CGFloat(height) - local.y * pixelScale
            guard x >= 0, y >= 0, x <= CGFloat(width), y <= CGFloat(height) else { continue }
            let badge = CGRect(x: x - 14, y: y - 11, width: 28, height: 22)
            context.setFillColor(CGColor(red: 0.05, green: 0.05, blue: 0.08, alpha: 0.85))
            context.setStrokeColor(CGColor(red: 1, green: 0.85, blue: 0.2, alpha: 1))
            context.setLineWidth(1.5)
            context.addPath(CGPath(roundedRect: badge, cornerWidth: 6, cornerHeight: 6, transform: nil))
            context.drawPath(using: .fillStroke)

            let text = "\(element.index)" as NSString
            let attributes: [NSAttributedString.Key: Any] = [
                .font: NSFont.monospacedDigitSystemFont(ofSize: 13, weight: .bold),
                .foregroundColor: NSColor.white,
            ]
            let graphicsContext = NSGraphicsContext(cgContext: context, flipped: false)
            NSGraphicsContext.saveGraphicsState()
            NSGraphicsContext.current = graphicsContext
            let size = text.size(withAttributes: attributes)
            text.draw(
                at: NSPoint(x: badge.midX - size.width / 2, y: badge.midY - size.height / 2),
                withAttributes: attributes
            )
            NSGraphicsContext.restoreGraphicsState()
        }
        guard let output = context.makeImage() else {
            throw CaptureError.failed("The element map context produced no image.")
        }
        try Self.writePNG(output, to: mapPath)
    }

    // -----------------------------------------------------------------------
    // Live stream
    // -----------------------------------------------------------------------

    /// The one place a live-stream configuration is built.
    ///
    /// Written twice before — once for `startStream` and once for
    /// `setStreamRate` — which is how a stream reconfigured for a new frame
    /// rate silently lost every other setting it had been given.
    @available(macOS 12.3, *)
    private static func streamConfiguration(
        width: Int,
        height: Int,
        fps: Int,
        showsCursor: Bool
    ) -> SCStreamConfiguration {
        let configuration = SCStreamConfiguration()
        configuration.width = width
        configuration.height = height
        configuration.minimumFrameInterval = CMTime(value: 1, timescale: CMTimeScale(max(1, fps)))
        configuration.pixelFormat = kCVPixelFormatType_32BGRA
        configuration.showsCursor = showsCursor
        configuration.queueDepth = 5
        return configuration
    }

    /// Whether this lane's stream draws the system pointer, from now on.
    ///
    /// Stored even when no stream is running, and applied to the running one in
    /// place: `updateConfiguration` keeps the same encoder, the same loopback
    /// port and the same reader, so a takeover does not blink the picture. It
    /// deliberately does not throw for a lane with no stream — the caller is
    /// stating an intention about the lane, not about an encoder, and the
    /// lease transition that calls it must not fail because the viewer happened
    /// to be closed.
    func setStreamCursorVisible(laneId: String, visible: Bool) throws {
        lock.lock()
        cursorVisibleByLane[laneId] = visible
        guard var state = streams[laneId], state.showsCursor != visible else {
            lock.unlock()
            return
        }
        state.showsCursor = visible
        streams[laneId] = state
        lock.unlock()
        guard #available(macOS 12.3, *) else { return }
        state.stream.updateConfiguration(
            Self.streamConfiguration(
                width: state.width,
                height: state.height,
                fps: state.fps,
                showsCursor: visible
            )
        ) { [weak self] error in
            if let error { self?.log("cursor visibility for lane \(laneId) failed: \(error)") }
        }
        // The pointer is not "content", so a still desktop produces no new
        // frame when it appears or goes. Without this the user takes control
        // and sees nothing until something else on the screen moves.
        refreshKeyframe(laneId: laneId)
    }

    func startStream(
        laneId: String,
        displayId: CGDirectDisplayID,
        fps: Int,
        showsCursor: Bool? = nil
    ) throws -> (port: UInt16, width: Int, height: Int, codec: String?) {
        guard #available(macOS 12.3, *) else {
            throw CaptureError.failed("ScreenCaptureKit needs macOS 12.3 or newer.")
        }
        lock.lock()
        if let existing = streams[laneId] {
            lock.unlock()
            return (existing.server.port, existing.width, existing.height, existing.codec)
        }
        // Reserved before the first wait: a `stream.stop` inside it cancels
        // this start instead of finding nothing to stop.
        guard let reservation = startingStreams.reserve(laneId) else {
            lock.unlock()
            throw CaptureStartReservations.alreadyStarting(laneId: laneId, what: "live stream")
        }
        lock.unlock()
        // Every exit that does not install a stream ends the reservation.
        var reservationEnded = false
        defer { if !reservationEnded { startingStreams.finish(reservation) } }
        let cancelled = {
            CaptureError.failed("Lane \(laneId)'s live stream was stopped while it was starting.")
        }

        let (_, width, height) = try retryingFilter(displayId: displayId, windowId: nil, label: "stream.start")
        guard !startingStreams.isCancelled(reservation) else { throw cancelled() }
        lock.lock()
        let cursorVisible = showsCursor ?? cursorVisibleByLane[laneId] ?? false
        cursorVisibleByLane[laneId] = cursorVisible
        lock.unlock()
        let configuration = Self.streamConfiguration(
            width: max(2, width - width % 2),
            height: max(2, height - height % 2),
            fps: fps,
            showsCursor: cursorVisible
        )

        let server = StreamByteServer()
        let port = try server.start()

        // Every callback below checks that the lane's stream is still THIS
        // one: a start that was cancelled keeps delivering for a beat after
        // its capture is told to stop, and must not write into the state of
        // the stream that replaced it.
        let encoder: H264Encoder
        do {
            encoder = try H264Encoder(
                width: configuration.width,
                height: configuration.height,
                fps: fps
            ) { [weak self] payload, keyframe, codec in
                guard let self else { return }
                self.lock.lock()
                let isCurrent = self.streams[laneId]?.server === server
                if isCurrent, let codec, self.streams[laneId]?.codec != codec {
                    self.streams[laneId]?.codec = codec
                    server.setConfig(codec: codec)
                }
                if isCurrent { self.streams[laneId]?.lastEncodedAt = Date() }
                self.lock.unlock()
                server.broadcast(StreamRecord.accessUnitRecord(payload: payload, keyframe: keyframe))
            }
        } catch {
            // The listener is already open, and a failed start must not leave
            // it listening.
            server.stop()
            throw error
        }
        // A reader attaching is the one moment a keyframe is owed immediately.
        // If the stream has no captured frame to re-encode yet, one is taken
        // through the screenshot path rather than leaving the reader with a
        // config record and no picture.
        server.onClientAttached = { [weak self] in
            guard let self else { return }
            self.lock.lock()
            // Someone just started watching: a screenshot that failed while
            // nobody was looking is worth trying again for them.
            self.streams[laneId]?.seedFailures = 0
            self.lock.unlock()
            self.refreshKeyframe(laneId: laneId)
            self.refreshFallbackFrame(laneId: laneId, server: server)
        }

        let early = EarlyFrameBox()
        let sink = CaptureFrameSink(
            onFrame: { [weak self] sampleBuffer in
                guard let buffer = CMSampleBufferGetImageBuffer(sampleBuffer) else { return }
                let time = CMSampleBufferGetPresentationTimeStamp(sampleBuffer)
                if let self {
                    self.lock.lock()
                    if let current = self.streams[laneId] {
                        if current.server === server {
                            self.streams[laneId]?.lastBuffer = buffer
                            // ScreenCaptureKit is delivering after all: the
                            // screenshot standing in for it is done, and is
                            // never taken again for this stream.
                            self.streams[laneId]?.hadRealFrame = true
                            if CMTIME_IS_NUMERIC(time) { self.streams[laneId]?.lastPresentationTime = time }
                        }
                    } else {
                        early.buffer = buffer
                        if CMTIME_IS_NUMERIC(time) { early.presentationTime = time }
                    }
                    self.lock.unlock()
                }
                encoder.encode(pixelBuffer: buffer, presentationTime: time)
            },
            onError: { [weak self] error in
                guard let self else { return }
                // The host ends the lane's run on this event, so a capture a
                // newer one has replaced must not report its own end.
                self.lock.lock()
                let replaced = self.streams[laneId].map { $0.server !== server } ?? false
                self.lock.unlock()
                guard !replaced else { return }
                self.emit(
                    DriverEvent(
                        event: "stream-error",
                        fields: ["laneId": .string(laneId), "message": .string("\(error)")]
                    )
                )
            }
        )
        // Every resource this request opened is released before a throw, so
        // a retry from the caller starts from the same state as the first
        // attempt rather than from a leaked listener and encoder.
        let release = {
            server.onClientAttached = nil
            server.stop()
            encoder.stop()
        }
        guard !startingStreams.isCancelled(reservation) else {
            release()
            throw cancelled()
        }
        let stream: SCStream
        do {
            stream = try startCaptureStream(
                displayId: displayId,
                windowId: nil,
                configuration: configuration,
                sink: sink,
                label: "stream.start"
            )
        } catch {
            release()
            throw error
        }

        lock.lock()
        // The start waited with the run loop pumping. A stop inside that wait
        // cancelled it; what it built goes, rather than streaming a lane
        // nobody is showing any more.
        guard startingStreams.finish(reservation), streams[laneId] == nil else {
            lock.unlock()
            reservationEnded = true
            stream.stopCapture { _ in }
            release()
            log("stream for lane \(laneId) was stopped while it was starting; discarded it")
            throw cancelled()
        }
        reservationEnded = true
        streams[laneId] = StreamState(
            server: server,
            encoder: encoder,
            stream: stream,
            sink: sink,
            fps: fps,
            width: configuration.width,
            height: configuration.height,
            displayId: displayId,
            codec: nil,
            startedAt: Date(),
            // A frame that landed during the start is kept, not lost.
            lastBuffer: early.buffer,
            lastPresentationTime: early.presentationTime,
            hadRealFrame: early.buffer != nil,
            seedingFrame: false,
            seedFailures: 0,
            lastSeedAttemptAt: nil,
            lastEncodedAt: Date(),
            keepAlive: nil,
            showsCursor: cursorVisible
        )
        early.buffer = nil
        lock.unlock()
        startKeepAlive(laneId: laneId, server: server)
        log("stream for lane \(laneId) on 127.0.0.1:\(port) at \(configuration.width)x\(configuration.height)@\(fps)")
        return (port, configuration.width, configuration.height, nil)
    }

    /// Re-encodes the lane's last captured frame as a keyframe.
    ///
    /// Everything about a still desktop's stream depends on this: the frame is
    /// the one ScreenCaptureKit last handed over, re-submitted with a forced
    /// IDR and a presentation time one frame later than the previous one, so
    /// the encoder accepts it and every reader — the one that just attached and
    /// the ones already watching — gets parameter sets and a whole picture.
    private func refreshKeyframe(laneId: String) {
        lock.lock()
        guard var state = streams[laneId], let buffer = state.lastBuffer else {
            lock.unlock()
            return
        }
        let step = CMTime(value: 1, timescale: CMTimeScale(max(1, state.fps)))
        let next = CMTimeAdd(state.lastPresentationTime, step)
        state.lastPresentationTime = next
        streams[laneId] = state
        let encoder = state.encoder
        lock.unlock()
        encoder.encode(pixelBuffer: buffer, presentationTime: next, forceKeyframe: true)
    }

    /// The longest the fallback waits between screenshots after failures.
    ///
    /// The streak never stops the fallback: a reader that stays attached must
    /// not be left with a still the desktop has moved on from, which is worse
    /// than either a live picture or an honest "no picture". A lane whose
    /// screenshots keep failing settles here instead, at most two attempts a
    /// minute.
    private static let maxSeedBackoff: TimeInterval = 30
    /// Failures at which the fallback is down to that slowed cadence, logged
    /// once per streak.
    private static let seedStreakLogFailures = 5

    /// The lane's picture while ScreenCaptureKit has delivered none of its own.
    ///
    /// `SCStream` can report a successful start and then never call
    /// `didOutputSampleBuffer` — macOS 26/27's window server does this here,
    /// answering `-3805` on the way in and then going quiet — while
    /// `SCScreenshotManager` keeps working. Without this the stream's
    /// `lastBuffer` stays nil for its whole life, so the keyframe owed to a
    /// reader that attaches and the 1 s keep-alive both have nothing to
    /// re-encode and the viewer sits on "Connecting" behind a config record
    /// and no picture.
    ///
    /// The screenshot is retaken on every reader attach and on every keep-alive
    /// tick, which is what makes the fallback a slow live picture rather than
    /// one frozen moment: the still goes stale the instant anything on the
    /// desktop moves, and a reader cannot tell a stale still from a live one.
    /// It stops for good once ScreenCaptureKit delivers a frame of its own.
    ///
    /// Taken off the main thread on purpose: `captureImage` pumps a nested run
    /// loop and can block for seconds, and the command loop must keep answering
    /// every other lane while this one is being fixed. `seedingFrame` is set
    /// before the work leaves, so a slow capture cannot be stacked behind by
    /// the next keep-alive tick, and a screenshot that comes back empty slows
    /// the next attempt down (`seedFailures`) rather than stopping it.
    private func refreshFallbackFrame(laneId: String, server: StreamByteServer) {
        guard #available(macOS 12.3, *) else { return }
        lock.lock()
        guard let state = streams[laneId], state.server === server,
              !state.hadRealFrame, !state.seedingFrame else {
            lock.unlock()
            return
        }
        if let lastAttempt = state.lastSeedAttemptAt, state.seedFailures > 0 {
            let backoff = min(Self.maxSeedBackoff, pow(2, Double(state.seedFailures)))
            guard Date().timeIntervalSince(lastAttempt) >= backoff else {
                lock.unlock()
                return
            }
        }
        let failures = state.seedFailures
        let firstSeed = state.lastBuffer == nil
        streams[laneId]?.seedingFrame = true
        streams[laneId]?.lastSeedAttemptAt = Date()
        let displayId = state.displayId
        lock.unlock()

        seedQueue.async { [weak self] in
            guard let self else { return }
            // `captureImage` waits by pumping this thread's run loop. A thread
            // with no run-loop source at all would spin on the wait instead of
            // blocking on it, so the pump is given one to park on.
            let pump = Port()
            RunLoop.current.add(pump, forMode: .default)
            let image = try? self.captureImage(displayId: displayId, windowId: nil)
            RunLoop.current.remove(pump, forMode: .default)

            self.lock.lock()
            // A stream replaced or stopped while the screenshot was in flight
            // is not this one: the same check every capture callback makes.
            guard var current = self.streams[laneId], current.server === server else {
                self.lock.unlock()
                return
            }
            current.seedingFrame = false
            // A real frame that arrived while the screenshot was being taken is
            // newer, and has already ended this fallback.
            let seeded = current.hadRealFrame
                ? nil
                : image.flatMap { Self.pixelBuffer(from: $0, width: current.width, height: current.height) }
            if let seeded {
                current.lastBuffer = seeded
                // Host time, the same clock ScreenCaptureKit's sample buffers
                // are stamped with, so a real frame that turns up later is
                // later than this one and `refreshKeyframe` steps forward from
                // here in the meantime.
                current.lastPresentationTime = CMClockGetTime(CMClockGetHostTimeClock())
                current.seedFailures = 0
            } else if !current.hadRealFrame {
                current.seedFailures += 1
            }
            // ScreenCaptureKit delivering a frame while the screenshot was in
            // flight leaves the streak where it was, and that is not news.
            let degraded = !current.hadRealFrame && current.seedFailures == Self.seedStreakLogFailures
            self.streams[laneId] = current
            self.lock.unlock()
            guard seeded != nil else {
                if degraded {
                    self.log("stream for lane \(laneId) has no ScreenCaptureKit frame and its screenshots keep failing; retrying every \(Int(Self.maxSeedBackoff))s")
                }
                return
            }
            self.refreshKeyframe(laneId: laneId)
            // Logged when the fallback starts and when it comes back from a
            // run of failures, not once a second: the retake itself is the
            // normal case while ScreenCaptureKit is quiet.
            if firstSeed || failures > 0 {
                self.log("stream for lane \(laneId) has no ScreenCaptureKit frame; showing a screenshot instead")
            }
        }
    }

    /// A BGRA pixel buffer of `width`×`height` with `image` drawn to fill it —
    /// the shape both the H.264 encoder and the recording input take.
    private static func pixelBuffer(from image: CGImage, width: Int, height: Int) -> CVPixelBuffer? {
        guard width > 0, height > 0 else { return nil }
        var pixelBuffer: CVPixelBuffer?
        let attributes: [String: Any] = [
            kCVPixelBufferCGImageCompatibilityKey as String: true,
            kCVPixelBufferCGBitmapContextCompatibilityKey as String: true,
        ]
        guard
            CVPixelBufferCreate(kCFAllocatorDefault, width, height, kCVPixelFormatType_32BGRA, attributes as CFDictionary, &pixelBuffer) == kCVReturnSuccess,
            let buffer = pixelBuffer
        else { return nil }
        CVPixelBufferLockBaseAddress(buffer, [])
        let drawn: Bool = {
            guard let context = CGContext(
                data: CVPixelBufferGetBaseAddress(buffer),
                width: width,
                height: height,
                bitsPerComponent: 8,
                bytesPerRow: CVPixelBufferGetBytesPerRow(buffer),
                space: CGColorSpaceCreateDeviceRGB(),
                bitmapInfo: CGImageAlphaInfo.premultipliedFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue
            ) else { return false }
            context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
            return true
        }()
        CVPixelBufferUnlockBaseAddress(buffer, [])
        return drawn ? buffer : nil
    }

    /// The idle heartbeat: one keyframe a second while somebody is reading and
    /// the screen has produced nothing. It stops costing anything the moment
    /// the desktop is busy, because a real frame resets the clock, and it does
    /// no work at all while no reader is attached.
    private func startKeepAlive(laneId: String, server: StreamByteServer) {
        let timer = DispatchSource.makeTimerSource(queue: DispatchQueue.global(qos: .utility))
        timer.schedule(deadline: .now() + Self.keepAliveInterval, repeating: Self.keepAliveInterval)
        timer.setEventHandler { [weak self] in
            guard let self, server.clientCount > 0 else { return }
            self.lock.lock()
            let due = self.streams[laneId].map {
                Date().timeIntervalSince($0.lastEncodedAt) >= Self.keepAliveInterval
            } ?? false
            self.lock.unlock()
            guard due else { return }
            self.refreshKeyframe(laneId: laneId)
            // A stream ScreenCaptureKit has never fed has nothing of its own to
            // re-encode, so the keep-alive also carries the screenshot that
            // keeps its picture current — same reader-attached guard, same 1 Hz
            // cadence.
            self.refreshFallbackFrame(laneId: laneId, server: server)
        }
        timer.resume()
        lock.lock()
        streams[laneId]?.keepAlive = timer
        lock.unlock()
    }

    func setStreamRate(laneId: String, fps: Int) throws {
        lock.lock()
        guard var state = streams[laneId] else {
            lock.unlock()
            throw CaptureError.noSurface("Lane \(laneId) has no running stream.")
        }
        state.fps = fps
        streams[laneId] = state
        lock.unlock()
        state.encoder.setRate(fps: fps)
        guard #available(macOS 12.3, *) else { return }
        state.stream.updateConfiguration(
            Self.streamConfiguration(
                width: state.width,
                height: state.height,
                fps: fps,
                // Carried over rather than re-defaulted: a rate change during a
                // takeover used to hide the pointer the user was driving with.
                showsCursor: state.showsCursor
            )
        ) { _ in }
    }

    func streamStatus(laneId: String) -> (running: Bool, fps: Int, port: UInt16, clients: Int, codec: String?, width: Int, height: Int) {
        lock.lock()
        defer { lock.unlock() }
        guard let state = streams[laneId] else {
            return (false, 0, 0, 0, nil, 0, 0)
        }
        return (true, state.fps, state.server.port, state.server.clientCount, state.codec, state.width, state.height)
    }

    @discardableResult
    func stopStream(laneId: String) -> Bool {
        lock.lock()
        guard let state = streams.removeValue(forKey: laneId) else {
            // A start still waiting on ScreenCaptureKit is cancelled: it tears
            // down what it built when it resumes.
            let cancelled = startingStreams.cancel(laneId)
            lock.unlock()
            return cancelled
        }
        lock.unlock()
        state.keepAlive?.cancel()
        state.server.onClientAttached = nil
        state.stream.stopCapture { _ in }
        state.encoder.stop()
        state.server.stop()
        return true
    }

    // -----------------------------------------------------------------------
    // Recording
    // -----------------------------------------------------------------------

    /// `windowId` records one window instead of the lane's display: App
    /// Control records the app it drives, wherever that window sits. The
    /// capture follows the window when it moves; a resize is scaled into the
    /// size measured at start. `displayId` is 0 for such a recording.
    func startRecording(
        laneId: String,
        displayId: CGDirectDisplayID,
        windowId: CGWindowID? = nil,
        fps: Int,
        filePath: String,
        keepIdle: Bool = false
    ) throws -> Date {
        guard #available(macOS 12.3, *) else {
            throw CaptureError.failed("ScreenCaptureKit needs macOS 12.3 or newer.")
        }
        lock.lock()
        let alreadyRunning = recordings[laneId] != nil
        // Reserved before the first wait, the same as a stream start: a
        // `record.stop` inside it cancels this start, and a second
        // `record.start` is refused rather than racing it for the same lane.
        let reservation = alreadyRunning ? nil : startingRecordings.reserve(laneId)
        lock.unlock()
        guard !alreadyRunning else {
            throw CaptureError.failed("Lane \(laneId) is already recording.")
        }
        guard let reservation else {
            throw CaptureStartReservations.alreadyStarting(laneId: laneId, what: "recording")
        }
        var reservationEnded = false
        defer { if !reservationEnded { startingRecordings.finish(reservation) } }
        let cancelled = {
            CaptureError.failed("Lane \(laneId)'s recording was stopped while it was starting.")
        }

        let (measuredFilter, pointWidth, pointHeight) = try retryingFilter(
            displayId: displayId,
            windowId: windowId,
            label: "record.start"
        )
        guard !startingRecordings.isCancelled(reservation) else { throw cancelled() }
        // A window filter measures in points. Record it in pixels, as a display
        // capture is, or a Retina window comes out at half resolution.
        var pixelScale: CGFloat = 1
        if windowId != nil, #available(macOS 14.0, *) {
            pixelScale = CGFloat(measuredFilter.pointPixelScale)
        }
        let width = Int((CGFloat(pointWidth) * pixelScale).rounded())
        let height = Int((CGFloat(pointHeight) * pixelScale).rounded())
        let evenWidth = max(2, width - width % 2)
        let evenHeight = max(2, height - height % 2)
        let url = URL(fileURLWithPath: filePath)
        try FileManager.default.createDirectory(
            at: url.deletingLastPathComponent(),
            withIntermediateDirectories: true
        )
        try? FileManager.default.removeItem(at: url)

        let writer = try AVAssetWriter(outputURL: url, fileType: .mp4)
        let input = AVAssetWriterInput(
            mediaType: .video,
            outputSettings: [
                AVVideoCodecKey: AVVideoCodecType.h264,
                AVVideoWidthKey: evenWidth,
                AVVideoHeightKey: evenHeight,
            ]
        )
        input.expectsMediaDataInRealTime = true
        let adaptor = AVAssetWriterInputPixelBufferAdaptor(
            assetWriterInput: input,
            sourcePixelBufferAttributes: [
                kCVPixelBufferPixelFormatTypeKey as String: Int(kCVPixelFormatType_32BGRA),
                kCVPixelBufferWidthKey as String: evenWidth,
                kCVPixelBufferHeightKey as String: evenHeight,
            ]
        )
        guard writer.canAdd(input) else {
            throw CaptureError.failed("AVAssetWriter refused the video input.")
        }
        writer.add(input)

        let configuration = SCStreamConfiguration()
        configuration.width = evenWidth
        configuration.height = evenHeight
        configuration.minimumFrameInterval = CMTime(value: 1, timescale: CMTimeScale(max(1, fps)))
        configuration.pixelFormat = kCVPixelFormatType_32BGRA
        configuration.showsCursor = false
        configuration.queueDepth = 5
        if windowId != nil, #available(macOS 14.0, *) {
            // The window can grow after the start measured it. Scale it into
            // the writer's fixed size rather than crop its right and bottom.
            configuration.scalesToFit = true
        }

        let sink = CaptureFrameSink(
            onFrame: { [weak self] sampleBuffer in
                guard let self, let buffer = CMSampleBufferGetImageBuffer(sampleBuffer) else { return }
                // Held across the state check and the append so a stop that
                // removed the recording can never overlap an append the sample
                // handler was already committed to. It also makes this handler
                // the state's only writer until a stop takes it, so the
                // thumbnail below can be made without holding `lock`.
                self.appendLock.lock()
                defer { self.appendLock.unlock() }
                let time = CMSampleBufferGetPresentationTimeStamp(sampleBuffer)
                self.lock.lock()
                guard var state = self.recordings[laneId] else {
                    self.lock.unlock()
                    return
                }
                self.lock.unlock()
                if state.firstPresentationTime == nil {
                    state.firstPresentationTime = time
                    state.firstFrameAt = Date()
                    if writer.startWriting() {
                        // The file's clock starts at zero: the idle cut places
                        // each frame by its distance from the first, minus
                        // whatever still time it has cut before it.
                        writer.startSession(atSourceTime: .zero)
                    } else {
                        // Nothing can be appended after this, and `record.stop`
                        // is the request that has to say so; it reads the
                        // writer's status. Logged here because this is the
                        // moment the reason exists.
                        self.log(
                            "recording writer on lane \(laneId) refused to start: "
                                + "\(writer.error.map { "\($0)" } ?? "no reason given")"
                        )
                    }
                }
                let first = state.firstPresentationTime ?? time
                let elapsed = max(0, CMTimeGetSeconds(CMTimeSubtract(time, first)))
                // ScreenCaptureKit sends a frame only when the display was
                // redrawn, so each one is classified: a real change is
                // activity, a caret blink or a clock tick is not.
                let placed = state.idleCut.place(frameAt: elapsed) { Self.idleThumbnail(of: buffer) }
                let willAppend = placed != nil && input.isReadyForMoreMediaData && writer.status == .writing
                state.pendingBuffer = willAppend ? nil : buffer
                if willAppend, let placed {
                    state.lastAppended = buffer
                    state.lastAppendedTime = placed
                }
                self.lock.lock()
                self.recordings[laneId] = state
                if willAppend {
                    self.recordedFrameCounts[laneId] = (self.recordedFrameCounts[laneId] ?? 0) + 1
                }
                self.lock.unlock()
                guard willAppend, let placed else { return }
                adaptor.append(buffer, withPresentationTime: CMTime(seconds: placed, preferredTimescale: 600))
            },
            onError: { [weak self] error in
                self?.log("recording stream error on lane \(laneId): \(error)")
                // A window recording's stream ends when its window closes or
                // its app quits. Say so, so the client can stop the recording
                // and file what it already has instead of waiting for a stop.
                if windowId != nil {
                    self?.emit(DriverEvent(event: "recording-interrupted", fields: [
                        "laneId": .string(laneId),
                        "windowId": .int(Int(windowId ?? 0)),
                        "error": .string("\(error)"),
                    ]))
                }
            }
        )
        let stream: SCStream
        do {
            stream = try startCaptureStream(
                displayId: displayId,
                windowId: windowId,
                configuration: configuration,
                sink: sink,
                label: "record.start"
            )
        } catch {
            // The writer never received a frame, so there is no moov atom to
            // finalise and nothing to salvage: cancel it and take the empty
            // file with it, or the next `record.start` inherits a stale path.
            writer.cancelWriting()
            try? FileManager.default.removeItem(at: url)
            throw error
        }

        let startedAt = Date()
        lock.lock()
        // A stop inside the capture wait cancelled this start. The writer has
        // not been handed a frame (the sink finds no state), so it is
        // cancelled with its empty file.
        guard startingRecordings.finish(reservation), recordings[laneId] == nil else {
            lock.unlock()
            reservationEnded = true
            stream.stopCapture { _ in }
            writer.cancelWriting()
            try? FileManager.default.removeItem(at: url)
            log("recording for lane \(laneId) was stopped while it was starting; discarded it")
            throw cancelled()
        }
        reservationEnded = true
        recordings[laneId] = RecordingState(
            writer: writer,
            input: input,
            adaptor: adaptor,
            stream: stream,
            sink: sink,
            filePath: filePath,
            startedAt: startedAt,
            firstPresentationTime: nil,
            firstFrameAt: nil,
            idleCut: RecordingIdleCut(enabled: !keepIdle),
            pendingBuffer: nil,
            displayId: displayId,
            windowId: windowId,
            width: evenWidth,
            height: evenHeight
        )
        lock.unlock()
        return startedAt
    }

    /// A finished recording. `durationMs` is the file's length, after idle
    /// cutting; `wallDurationMs` the real time from the first frame to the
    /// stop; `idleCutMs` the difference, cut as dead time.
    struct FinishedRecording {
        var filePath: String
        var durationMs: Int
        var wallDurationMs: Int
        var idleCutMs: Int
    }

    /// `finalizeBudget` bounds the wait for `finishWriting`; shutdown passes
    /// what is left of its own deadline.
    func stopRecording(
        laneId: String,
        finalizeBudget: TimeInterval = CaptureEngine.recordingFinalizeBudget
    ) throws -> FinishedRecording {
        // Taken before the state is removed and held through the finalize:
        // every append either finished before this line or will find its
        // recording gone and return without touching the adaptor.
        appendLock.lock()
        defer { appendLock.unlock() }
        lock.lock()
        guard let state = recordings.removeValue(forKey: laneId) else {
            let cancelledStart = startingRecordings.cancel(laneId)
            lock.unlock()
            throw DriverError(
                code: DriverErrorCode.recordingNotRunning,
                message: cancelledStart
                    ? "Lane \(laneId)'s recording was still starting; the start was cancelled and there is no file."
                    : "Lane \(laneId) is not recording."
            )
        }
        lock.unlock()
        state.stream.stopCapture { _ in }
        lock.lock()
        recordedFrameCounts.removeValue(forKey: laneId)
        lock.unlock()

        // ScreenCaptureKit sends a frame only when the content is redrawn, so a
        // screen that did not change for the whole recording gives none. That
        // is a still video, not a failure: it is written from one picture of
        // what was recorded, held for the real length. Only when even that
        // picture cannot be taken is the recording refused.
        guard state.firstPresentationTime != nil else {
            if let still = writeStillRecording(state: state, finalizeBudget: finalizeBudget) {
                log("recording for lane \(laneId) had no redraw; wrote one still picture for \(still.wallDurationMs) ms")
                return still
            }
            state.writer.cancelWriting()
            try? FileManager.default.removeItem(at: URL(fileURLWithPath: state.filePath))
            throw DriverError(
                code: DriverErrorCode.internalError,
                message: "The recording for lane \(laneId) captured no frames; "
                    + "the display produced no picture while it was running."
            )
        }

        // The real length runs from the first frame to now. The file keeps
        // what the idle cut leaves of it, and a still that runs to the stop is
        // cut like any other.
        var idleCut = state.idleCut
        let wallSeconds = max(0, Date().timeIntervalSince(state.firstFrameAt ?? state.startedAt))
        let finish = idleCut.finish(at: wallSeconds, pendingFrame: state.pendingBuffer != nil)
        var lastTime = state.lastAppendedTime
        var lastBuffer = state.lastAppended
        if let finalFrame = finish.finalFrame,
           let buffer = state.pendingBuffer,
           state.writer.status == .writing,
           state.input.isReadyForMoreMediaData,
           state.adaptor.append(buffer, withPresentationTime: CMTime(seconds: finalFrame, preferredTimescale: 600)) {
            lastTime = finalFrame
            lastBuffer = buffer
        }
        // Hold the last picture to the end: repeat it just before the end
        // time, so the track (and the video's length) reaches the stop.
        let holdTime = finish.end - 1.0 / 60
        if let buffer = lastBuffer,
           holdTime > lastTime + 1.0 / 60,
           state.writer.status == .writing,
           state.input.isReadyForMoreMediaData {
            state.adaptor.append(buffer, withPresentationTime: CMTime(seconds: holdTime, preferredTimescale: 600))
        }

        if state.writer.status == .writing {
            // Close the session where the idle cut says the file ends.
            // AVFoundation otherwise leaves the session open to the writer's
            // own idea of "now", and the mp4 container's length matches
            // neither the pictures nor the report below.
            let writer = state.writer
            let settled = Self.finalizeRecordingWriter(
                writer: writer,
                input: state.input,
                endTime: CMTime(seconds: finish.end, preferredTimescale: 600),
                timeout: finalizeBudget,
                onCompletion: { [weak self] in self?.releaseAbandonedWriter(writer) }
            )
            if !settled {
                // The mux is still running — usually a long recording, or a
                // writer that hit an AVFoundation stall. Answering `ok` here
                // would hand the caller a file whose moov may not exist yet,
                // and waiting is what wedged the driver's single main thread
                // for the test drive. Keep the writer alive so the completion
                // can still finish the file, and report the partial path.
                abandonWriter(writer)
                throw DriverError(
                    code: DriverErrorCode.internalError,
                    message: "The recording for lane \(laneId) did not finalise within "
                        + "\(String(format: "%.1f", finalizeBudget))s; \(state.filePath) may be unplayable, "
                        + "and its finalisation is still running."
                )
            }
        }
        if state.writer.status == .failed {
            // An mp4 that never got its moov atom is not a short video, it is
            // not a video, and answering `ok` with its path would send the
            // caller to a file no player can open.
            throw DriverError(
                code: DriverErrorCode.internalError,
                message: "The recording for lane \(laneId) failed: "
                    + "\(state.writer.error.map { "\($0)" } ?? "AVAssetWriter gave no reason")."
            )
        }
        // The reported duration is the session's end, so it matches the
        // container the caller is about to open.
        let durationMs = Int((finish.end * 1000).rounded())
        let wallDurationMs = Int((wallSeconds * 1000).rounded())
        return FinishedRecording(
            filePath: state.filePath,
            durationMs: durationMs,
            wallDurationMs: wallDurationMs,
            idleCutMs: max(wallDurationMs - durationMs, 0)
        )
    }

    /// A recording whose screen never changed, written from one picture held
    /// from the start to the stop. Nil when the picture or the writer fails.
    private func writeStillRecording(state: RecordingState, finalizeBudget: TimeInterval) -> FinishedRecording? {
        guard #available(macOS 12.3, *), state.width > 0, state.height > 0 else { return nil }
        guard let image = try? captureImage(displayId: state.displayId, windowId: state.windowId),
              let buffer = Self.pixelBuffer(from: image, width: state.width, height: state.height)
        else { return nil }
        guard state.writer.startWriting() else { return nil }
        state.writer.startSession(atSourceTime: .zero)
        guard state.input.isReadyForMoreMediaData, state.adaptor.append(buffer, withPresentationTime: .zero) else { return nil }
        let wallSeconds = max(0.5, Date().timeIntervalSince(state.startedAt))
        let writer = state.writer
        let settled = Self.finalizeRecordingWriter(
            writer: writer,
            input: state.input,
            endTime: CMTime(seconds: wallSeconds, preferredTimescale: 600),
            timeout: finalizeBudget,
            onCompletion: { [weak self] in self?.releaseAbandonedWriter(writer) }
        )
        guard settled, writer.status == .completed else {
            if !settled { abandonWriter(writer) }
            return nil
        }
        let wallMs = Int((wallSeconds * 1000).rounded())
        return FinishedRecording(filePath: state.filePath, durationMs: wallMs, wallDurationMs: wallMs, idleCutMs: 0)
    }

    /// A greyscale thumbnail of a captured BGRA frame, for the idle cut.
    static func idleThumbnail(of buffer: CVPixelBuffer) -> ScreenChange.Thumbnail? {
        guard
            CVPixelBufferGetPixelFormatType(buffer) == kCVPixelFormatType_32BGRA,
            CVPixelBufferLockBaseAddress(buffer, .readOnly) == kCVReturnSuccess
        else { return nil }
        defer { CVPixelBufferUnlockBaseAddress(buffer, .readOnly) }
        guard let base = CVPixelBufferGetBaseAddress(buffer) else { return nil }
        let height = CVPixelBufferGetHeight(buffer)
        let bytesPerRow = CVPixelBufferGetBytesPerRow(buffer)
        return ScreenChange.thumbnail(
            bgra: UnsafeRawBufferPointer(start: base, count: bytesPerRow * height),
            width: CVPixelBufferGetWidth(buffer),
            height: height,
            bytesPerRow: bytesPerRow
        )
    }

    /// The one finalize sequence `stopRecording` runs.
    ///
    /// Extracted so a test can hold a real `AVAssetWriter` to the same budget
    /// without a window server: the bug this replaces was a stop that waited
    /// fifteen seconds on a writer that had nothing left to say, and the
    /// completion never arrived in that window. `onCompletion` fires on the
    /// writer's own queue exactly once, late or on time.
    @discardableResult
    static func finalizeRecordingWriter(
        writer: AVAssetWriter,
        input: AVAssetWriterInput,
        endTime: CMTime?,
        timeout: TimeInterval = CaptureEngine.recordingFinalizeBudget,
        onCompletion: (() -> Void)? = nil
    ) -> Bool {
        // Status first: `markAsFinished` raises an ObjC exception on a writer
        // that never started (`status == .unknown`), which is a legal state —
        // it is what a display that produced no frame leaves behind — and an
        // exception here is a crash, not a refusal. `finishWriting` marks every
        // unfinished input finished itself, so there is nothing to do for a
        // writer that never began.
        guard writer.status == .writing else { return writer.status == .completed }
        input.markAsFinished()
        if let endTime {
            writer.endSession(atSourceTime: endTime)
        }
        let finished = SettledFlag()
        writer.finishWriting {
            onCompletion?()
            finished.set()
        }
        RunLoopPump.wait(until: { finished.isSet }, timeout: timeout)
        return finished.isSet
    }

    /// Keeps a late-finalising writer alive until its own completion runs.
    private func abandonWriter(_ writer: AVAssetWriter) {
        guard writer.status == .writing else { return }
        lock.lock()
        if !abandonedWriters.contains(where: { $0 === writer }) {
            abandonedWriters.append(writer)
        }
        lock.unlock()
    }

    private func releaseAbandonedWriter(_ writer: AVAssetWriter) {
        lock.lock()
        abandonedWriters.removeAll { $0 === writer }
        let remaining = abandonedWriters.count
        lock.unlock()
        log("recording writer finished late (status \(writer.status.rawValue)); \(remaining) still pending")
    }

    func isRecording(laneId: String) -> Bool {
        lock.lock()
        defer { lock.unlock() }
        return recordings[laneId] != nil
    }

    /// How many frames the lane's recording has appended so far.
    ///
    /// Read by the live test to wait for a picture before stopping, and by
    /// nobody else: the stop path decides "captured nothing" from the state it
    /// removed, not from this counter.
    func recordedFrameCount(laneId: String) -> Int {
        lock.lock()
        defer { lock.unlock() }
        return recordedFrameCounts[laneId] ?? 0
    }

    /// Stops everything. `finalizeBudget` is shared by all recordings, so a
    /// driver that is exiting finishes inside the client's kill window
    /// however many lanes were recording.
    func dispose(finalizeBudget: TimeInterval = CaptureEngine.recordingFinalizeBudget) {
        lock.lock()
        startingStreams.cancelAll()
        startingRecordings.cancelAll()
        let laneIds = Array(streams.keys)
        let recordingLanes = Array(recordings.keys)
        lock.unlock()
        for laneId in laneIds {
            stopStream(laneId: laneId)
        }
        let deadline = Date().addingTimeInterval(finalizeBudget)
        for laneId in recordingLanes {
            _ = try? stopRecording(
                laneId: laneId,
                finalizeBudget: max(0.05, deadline.timeIntervalSinceNow)
            )
        }
    }
}
