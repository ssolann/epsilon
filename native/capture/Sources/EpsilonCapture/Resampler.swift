// native/capture/Sources/EpsilonCapture/Resampler.swift
import AVFoundation

/// Converts any PCM buffer to Int16 mono 24 kHz and writes fixed 2400-sample
/// (100 ms, 4800-byte) frames of the given type. One instance per source; the
/// converter is rebuilt when the input format changes (device switch).
///
/// `push` runs on the audio tap thread and `flush` on `commandQueue`, so the
/// pending buffer and converter are guarded by `lock`.
final class Resampler {
    static let outputFormat = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 24000, channels: 1, interleaved: true)!
    static let frameSamples = 2400
    static let frameBytes = frameSamples * 2

    private let type: FrameType
    private var converter: AVAudioConverter?
    private var inputFormat: AVAudioFormat?
    private var pending = Data()
    private let lock = NSLock()

    init(type: FrameType) {
        self.type = type
    }

    func push(_ buffer: AVAudioPCMBuffer) {
        lock.lock()
        defer { lock.unlock() }

        if converter == nil || inputFormat != buffer.format {
            inputFormat = buffer.format
            converter = AVAudioConverter(from: buffer.format, to: Resampler.outputFormat)
            if converter == nil {
                log("resampler: no converter from \(buffer.format)")
                return
            }
            // Stereo: average the channels rather than keep channel 0, so
            // hard-panned stereo (common in system audio) is not half lost.
            // More than two (the voice-processing input node can report an
            // aggregate layout such as 44100 Hz x9): averaging nine discrete
            // channels gives zeros, so keep channel 0, "mic on input 1".
            converter?.downmix = buffer.format.channelCount == 2
            if buffer.format.channelCount > 2 { converter?.channelMap = [0] }
        }
        guard let converter else { return }

        let ratio = Resampler.outputFormat.sampleRate / buffer.format.sampleRate
        let capacity = AVAudioFrameCount(Double(buffer.frameLength) * ratio) + 64
        guard let output = AVAudioPCMBuffer(pcmFormat: Resampler.outputFormat, frameCapacity: capacity) else { return }

        var consumed = false
        var error: NSError?
        let status = converter.convert(to: output, error: &error) { _, outStatus in
            if consumed {
                outStatus.pointee = .noDataNow
                return nil
            }
            consumed = true
            outStatus.pointee = .haveData
            return buffer
        }
        if status == .error {
            log("resampler: \(error?.localizedDescription ?? "convert failed")")
            return
        }
        guard output.frameLength > 0, let channels = output.int16ChannelData else { return }
        pending.append(UnsafeBufferPointer(start: channels[0], count: Int(output.frameLength)))

        while pending.count >= Resampler.frameBytes {
            Output.shared.write(type, pending.prefix(Resampler.frameBytes))
            pending.removeFirst(Resampler.frameBytes)
        }
    }

    /// Emit the partial frame (zero padded) and forget the converter.
    func flush() {
        lock.lock()
        defer { lock.unlock() }
        if !pending.isEmpty {
            pending.append(Data(count: Resampler.frameBytes - pending.count))
            Output.shared.write(type, pending)
        }
        pending.removeAll()
        converter = nil
        inputFormat = nil
    }
}
