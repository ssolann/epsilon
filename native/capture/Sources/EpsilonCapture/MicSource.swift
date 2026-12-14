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
    /// True only while the engine runs with voice processing (echo
    /// cancellation) actually engaged; false after the fallback below.
    private(set) var voiceProcessing = false
    /// When the voice-processing start last failed and the fallback was taken.
    /// A failed VPIO start can itself post a configuration change, whose
    /// `restart()` would try VPIO again and sit through another ~8 s outage;
    /// while this is recent, `start()` goes straight to the plain path. Only a
    /// user-initiated `stop()` clears it, so a later stop/start retries
    /// echo cancellation.
    private var voiceProcessingFailedAt: Date?
    private static let voiceProcessingRetryAfter: TimeInterval = 60
    /// Called on `commandQueue` after a restart fails and the mic is gone, so
    /// the supervisor's state stays truthful.
    var stateChanged: (() -> Void)?

    func start() throws {
        if isRunning { return }
        try MicSource.ensurePermission()

        let input = engine.inputNode
        var vpio = false
        if let failedAt = voiceProcessingFailedAt,
           Date().timeIntervalSince(failedAt) < MicSource.voiceProcessingRetryAfter {
            log("mic: voice processing failed \(Int(Date().timeIntervalSince(failedAt))) s ago, starting without echo cancellation")
            try? input.setVoiceProcessingEnabled(false)
        } else {
            do {
                try input.setVoiceProcessingEnabled(true)
                // Voice processing ducks every other app's output by default
                // ("voice chat" mode): a playing video drops to a whisper the
                // moment Listen starts. Keep the echo canceller, minimise the
                // ducking. Only valid while voice processing is on.
                input.voiceProcessingOtherAudioDuckingConfiguration =
                    AVAudioVoiceProcessingOtherAudioDuckingConfiguration(enableAdvancedDucking: false, duckingLevel: .min)
                vpio = true
            } catch {
                log("mic: voice processing unavailable (\(error)); continuing without it")
            }
        }

        var format: AVAudioFormat
        do {
            format = try run(input)
        } catch {
            // Seen with AirPods on A2DP: with voice processing on, engine.start()
            // blocks ~8 s then fails with kAUStartIO (-10863/35) and the mic is
            // lost. There is no speaker leak to cancel through headphones, so
            // running without echo cancellation is acceptable there.
            guard vpio else { throw CaptureError.deviceLost("\(error)") }
            log("mic: voice processing failed (\(error)), retrying without echo cancellation")
            voiceProcessingFailedAt = Date()
            vpio = false
            try? input.setVoiceProcessingEnabled(false)
            do {
                format = try run(input)
            } catch {
                throw CaptureError.deviceLost("\(error)")
            }
        }

        isRunning = true
        voiceProcessing = vpio
        observer = NotificationCenter.default.addObserver(
            forName: .AVAudioEngineConfigurationChange, object: engine, queue: nil
        ) { [weak self] _ in
            commandQueue.async { self?.restart() }
        }
        log("mic: started \(Int(format.sampleRate)) Hz x\(format.channelCount) (voice processing \(vpio ? "on" : "off"))")
    }

    /// Install the tap on the input node's current format, prepare and start
    /// the engine. On failure the tap is removed so a retry starts clean.
    private func run(_ input: AVAudioInputNode) throws -> AVAudioFormat {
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
            engine.stop()
            throw error
        }
        return format
    }

    /// User-initiated stop. Also forgets a recent voice-processing failure, so
    /// the next `start()` tries echo cancellation again.
    func stop() {
        guard isRunning else { return }
        teardown()
        voiceProcessingFailedAt = nil
        log("mic: stopped")
    }

    private func teardown() {
        if let observer {
            NotificationCenter.default.removeObserver(observer)
            self.observer = nil
        }
        engine.inputNode.removeTap(onBus: 0)
        engine.stop()
        isRunning = false
        voiceProcessing = false
        resampler.flush()
    }

    /// Configuration change (device switch): tear down and go through `start`
    /// again, which tries voice processing first unless it failed recently.
    private func restart() {
        guard isRunning else { return }
        log("mic: configuration changed, restarting")
        teardown()
        do {
            try start()
        } catch {
            Output.shared.error(error, source: "mic")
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
            // No timeout: this blocks the command queue for as long as the TCC
            // dialog is up, so a `stop`/`stopAll` queues behind it; only the
            // 2 s `_exit` deadline in main.swift ends a quit meanwhile.
            semaphore.wait()
            if !granted { throw CaptureError.permissionDenied("microphone") }
        default:
            throw CaptureError.permissionDenied("microphone")
        }
    }
}
