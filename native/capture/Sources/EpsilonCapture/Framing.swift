// native/capture/Sources/EpsilonCapture/Framing.swift
// Mirror of src/features/listen/capture/frames.js: type u8, length u32 big-endian, payload.
import Foundation

enum FrameType: UInt8 {
    case systemAudio = 0x01
    case micAudio = 0x02
    case snapshot = 0x03
    case event = 0x10
}

enum CaptureError: Error, CustomStringConvertible {
    case permissionDenied(String)
    case deviceLost(String)
    case sckFailed(String)

    var code: String {
        switch self {
        case .permissionDenied: return "permission_denied"
        case .deviceLost: return "device_lost"
        case .sckFailed: return "sck_failed"
        }
    }

    var description: String {
        switch self {
        case .permissionDenied(let s): return "permission denied: \(s)"
        case .deviceLost(let s): return "device lost: \(s)"
        case .sckFailed(let s): return "ScreenCaptureKit: \(s)"
        }
    }
}

/// Normalises an error from a ScreenCaptureKit call. SCStreamError.userDeclined
/// (-3801) means Screen Recording was refused in TCC and must surface as
/// `permission_denied` from both the system-audio and the snapshot path.
func mapSCKError(_ error: Error) -> CaptureError {
    if let c = error as? CaptureError { return c }
    let ns = error as NSError
    if ns.domain == "com.apple.ScreenCaptureKit.SCStreamErrorDomain" && ns.code == -3801 {
        return .permissionDenied("screen")
    }
    return .sckFailed(ns.localizedDescription)
}

/// Serialises every state change: command dispatch, source start/stop and the
/// mic's configuration-change restart. Defined here (not in main.swift) so it
/// is a lazily, thread-safely initialised global usable from every file.
let commandQueue = DispatchQueue(label: "epsilon.capture.commands")

/// The single stdout writer. Every frame is one write(2) under a lock, so
/// frames from the audio queues and the command queue never interleave.
///
/// Never `print()`: all stdout goes through here. print is buffered stdio and
/// would corrupt the frame stream.
final class Output {
    static let shared = Output()
    private let lock = NSLock()
    private let handle = FileHandle.standardOutput

    func write(_ type: FrameType, _ payload: Data) {
        var frame = Data(capacity: 5 + payload.count)
        frame.append(type.rawValue)
        var length = UInt32(payload.count).bigEndian
        withUnsafeBytes(of: &length) { frame.append(contentsOf: $0) }
        frame.append(payload)
        lock.lock()
        defer { lock.unlock() }
        handle.write(frame)
    }

    func event(_ fields: [String: Any]) {
        guard let data = try? JSONSerialization.data(withJSONObject: fields) else {
            log("event not serializable: \(fields)")
            return
        }
        write(.event, data)
    }

    /// `id` is the request id for an error that answers one command (a snapshot),
    /// so the supervisor can fail that request at once instead of timing it out.
    func error(_ code: String, source: String? = nil, id: UInt32? = nil, message: String) {
        var fields: [String: Any] = ["event": "error", "code": code, "message": message]
        if let source { fields["source"] = source }
        if let id { fields["id"] = id }
        event(fields)
    }

    func error(_ err: Error, source: String?, id: UInt32? = nil) {
        if let c = err as? CaptureError { error(c.code, source: source, id: id, message: c.description) }
        else { error(source == "mic" ? "device_lost" : "sck_failed", source: source, id: id, message: "\(err)") }
    }
}

/// Human log line on stderr; the supervisor echoes these to the app log.
func log(_ message: String) {
    FileHandle.standardError.write((message + "\n").data(using: .utf8)!)
}
