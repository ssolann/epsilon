// native/capture/Sources/EpsilonCapture/MicSource.swift
import AVFoundation

/// Microphone through AVAudioEngine with voice processing on, which gives
/// macOS echo cancellation and noise suppression against whatever is playing.
///
/// All state changes (`start`, `stop`, `restart`) run on `commandQueue`; the
/// configuration-change observer hops onto it rather than mutating from the
/// NotificationCenter posting thread.
final class MicSource {
    private let engine = AVAudioEngine()
    private let resampler = Resampler(type: .micAudio)
    private var observer: NSObjectProtocol?
    private(set) var isRunning = false
    /// Called on `commandQueue` after a restart fails and the mic is gone, so
    /// the supervisor's state stays truthful.
    var stateChanged: (() -> Void)?

    func start() throws {
        if isRunning { return }
        try MicSource.ensurePermission()

        let input = engine.inputNode
        do {
            try input.setVoiceProcessingEnabled(true)
        } catch {
            log("mic: voice processing unavailable (\(error)); continuing without it")
        }
        let format = input.outputFormat(forBus: 0)
        guard format.sampleRate > 0, format.channelCount > 0 else {
            throw CaptureError.deviceLost("no input device")
        }
        input.installTap(onBus: 0, bufferSize: 2400, format: format) { [resampler] buffer, _ in
            resampler.push(buffer)
        }
        engine.prepare()
        do {
            try engine.start()
        } catch {
            input.removeTap(onBus: 0)
            throw error
        }
        isRunning = true
        observer = NotificationCenter.default.addObserver(
            forName: .AVAudioEngineConfigurationChange, object: engine, queue: nil
        ) { [weak self] _ in
            commandQueue.async { self?.restart() }
        }
        log("mic: started \(Int(format.sampleRate)) Hz x\(format.channelCount)")
    }

    func stop() {
        guard isRunning else { return }
        if let observer {
            NotificationCenter.default.removeObserver(observer)
            self.observer = nil
        }
        engine.inputNode.removeTap(onBus: 0)
        engine.stop()
        isRunning = false
        resampler.flush()
        log("mic: stopped")
    }

    private func restart() {
        guard isRunning else { return }
        log("mic: configuration changed, restarting")
        stop()
        do {
            try start()
        } catch {
            Output.shared.error("device_lost", source: "mic", message: "\(error)")
            stateChanged?()
        }
    }

    /// TCC: a child of the app, so the prompt is attributed to Epsilon.
    private static func ensurePermission() throws {
        switch AVCaptureDevice.authorizationStatus(for: .audio) {
        case .authorized:
            return
        case .notDetermined:
            let semaphore = DispatchSemaphore(value: 0)
            var granted = false
            AVCaptureDevice.requestAccess(for: .audio) { ok in
                granted = ok
                semaphore.signal()
            }
            semaphore.wait()
            if !granted { throw CaptureError.permissionDenied("microphone") }
        default:
            throw CaptureError.permissionDenied("microphone")
        }
    }
}
