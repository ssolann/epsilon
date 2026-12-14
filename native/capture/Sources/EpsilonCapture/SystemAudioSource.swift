// native/capture/Sources/EpsilonCapture/SystemAudioSource.swift
import AVFoundation
import CoreMedia
import ScreenCaptureKit

/// System audio through an audio-only SCStream. Video is configured at the
/// minimum size and 1 fps and no video output is attached, so no frames are
/// delivered. Needs Screen Recording permission, attributed to the parent app.
///
/// `start` and `stop` run on `commandQueue`. The SCStreamDelegate callback
/// arrives on an SCK thread and hops onto `commandQueue` before touching state.
final class SystemAudioSource: NSObject, SCStreamOutput, SCStreamDelegate {
    private var stream: SCStream?
    private let resampler = Resampler(type: .systemAudio)
    private let sampleQueue = DispatchQueue(label: "epsilon.capture.system")
    private(set) var isRunning = false
    /// Called on `commandQueue` after the stream dies on its own, so the
    /// supervisor's state stays truthful.
    var stateChanged: (() -> Void)?

    /// Result of the async open, handed back across the semaphore. A class so
    /// the Task closure may write it (a captured `var` is rejected as a data race).
    /// `abandoned` is set by `start()` when it gives up waiting: an open that
    /// completes after that must stop its stream instead of handing it back.
    private final class OpenResult {
        private let lock = NSLock()
        private var value: Result<SCStream, Error>?
        private var abandoned = false

        /// Returns false when nobody is waiting any more.
        func set(_ result: Result<SCStream, Error>) -> Bool {
            lock.lock()
            defer { lock.unlock() }
            if abandoned { return false }
            value = result
            return true
        }

        /// Takes the result, or marks the box abandoned when there is none yet.
        func take() -> Result<SCStream, Error>? {
            lock.lock()
            defer { lock.unlock() }
            if value == nil { abandoned = true }
            return value
        }
    }

    /// Bound on the XPC round trips into replayd (SCShareableContent,
    /// startCapture). Without one a wedged replayd blocks `commandQueue`
    /// forever while pings still succeed.
    private static let startTimeout: DispatchTimeInterval = .seconds(10)
    private static let stopTimeout: DispatchTimeInterval = .seconds(3)

    func start() throws {
        if isRunning { return }
        let semaphore = DispatchSemaphore(value: 0)
        let result = OpenResult()
        Task {
            let opened: Result<SCStream, Error>
            do {
                opened = .success(try await self.open())
            } catch {
                opened = .failure(error)
            }
            if result.set(opened) {
                semaphore.signal()
            } else if case .success(let late) = opened {
                log("system: open completed after timeout, discarding stream")
                try? await late.stopCapture()
            }
        }
        _ = semaphore.wait(timeout: .now() + SystemAudioSource.startTimeout)
        // On timeout take() finds no value and marks the box abandoned, so a
        // late open stops its stream instead of leaking it.
        switch result.take() {
        case .success(let s):
            stream = s
        case .failure(let failure):
            throw mapSCKError(failure)
        case nil:
            throw CaptureError.sckFailed("timed out")
        }
        isRunning = true
        log("system: started")
    }

    private func open() async throws -> SCStream {
        let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
        guard let display = content.displays.first else { throw CaptureError.sckFailed("no display") }
        let filter = SCContentFilter(display: display,
                                     excludingApplications: parentApplications(in: content),
                                     exceptingWindows: [])
        let config = SCStreamConfiguration()
        config.capturesAudio = true
        config.excludesCurrentProcessAudio = true
        config.sampleRate = 24000
        config.channelCount = 1
        config.width = 2
        config.height = 2
        config.minimumFrameInterval = CMTime(value: 1, timescale: 1)
        config.showsCursor = false
        let s = SCStream(filter: filter, configuration: config, delegate: self)
        try s.addStreamOutput(self, type: .audio, sampleHandlerQueue: sampleQueue)
        try await s.startCapture()
        return s
    }

    func stop() {
        guard isRunning else { return }
        // `didStopWithError` may already have cleared the stream; just settle state.
        if let s = stream {
            let semaphore = DispatchSemaphore(value: 0)
            Task {
                try? await s.stopCapture()
                semaphore.signal()
            }
            if semaphore.wait(timeout: .now() + SystemAudioSource.stopTimeout) == .timedOut {
                log("system: stopCapture timed out, dropping the stream")
            }
        }
        stream = nil
        isRunning = false
        resampler.flush()
        log("system: stopped")
    }

    // MARK: SCStreamOutput

    func stream(_ stream: SCStream, didOutputSampleBuffer sampleBuffer: CMSampleBuffer, of type: SCStreamOutputType) {
        // A stream `stop()` already tore down (or a timed-out open discarded)
        // may still deliver a few buffers. This runs on `sampleQueue` while
        // `self.stream` is written on `commandQueue`: a deliberate unlocked
        // pointer compare. A torn read is impossible for a single pointer,
        // and the worst outcome is a stale frame dropped or one appended to a
        // resampler that is flushed right after, so no lock is taken here.
        guard stream === self.stream else { return }
        guard type == .audio, sampleBuffer.isValid,
              let description = sampleBuffer.formatDescription,
              var asbd = description.audioStreamBasicDescription,
              let format = AVAudioFormat(streamDescription: &asbd) else { return }
        let frames = AVAudioFrameCount(sampleBuffer.numSamples)
        guard frames > 0, let pcm = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: frames) else { return }
        pcm.frameLength = frames
        let status = CMSampleBufferCopyPCMDataIntoAudioBufferList(
            sampleBuffer, at: 0, frameCount: Int32(frames), into: pcm.mutableAudioBufferList)
        guard status == noErr else { return }
        resampler.push(pcm)
    }

    // MARK: SCStreamDelegate

    func stream(_ stream: SCStream, didStopWithError error: Error) {
        commandQueue.async { [weak self] in
            guard let self else { return }
            // Ignore a stale callback for a stream `stop()` already tore down
            // (or that a later `start()` replaced).
            guard self.stream === stream else { return }
            log("system: stopped with error \(error)")
            self.stream = nil
            self.isRunning = false
            self.resampler.flush()
            Output.shared.error("sck_failed", source: "system", message: "\(error)")
            self.stateChanged?()
        }
    }
}
