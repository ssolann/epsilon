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
    /// Called on `commandQueue` after a restart fails and the mic is gone, so
    /// the supervisor's state stays truthful.
    var stateChanged: (() -> Void)?

    func start() throws {
        if isRunning { return }
        try MicSource.ensurePermission()

        let input = engine.inputNode
        var vpio = false
        do {
            try input.setVoiceProcessingEnabled(true)
            vpio = true
        } catch {
            log("mic: voice processing unavailable (\(error)); continuing without it")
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

    func stop() {
        guard isRunning else { return }
        if let observer {
            NotificationCenter.default.removeObserver(observer)
            self.observer = nil
        }
        engine.inputNode.removeTap(onBus: 0)
        engine.stop()
        isRunning = false
        voiceProcessing = false
        resampler.flush()
        log("mic: stopped")
    }

    /// Configuration change (device switch): tear down and go through `start`
    /// again, so voice processing is attempted first on the new device.
    private func restart() {
        guard isRunning else { return }
        log("mic: configuration changed, restarting")
        stop()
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
            semaphore.wait()
            if !granted { throw CaptureError.permissionDenied("microphone") }
        default:
            throw CaptureError.permissionDenied("microphone")
        }
    }
}
