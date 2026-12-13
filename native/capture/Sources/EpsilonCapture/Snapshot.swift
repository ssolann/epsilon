// native/capture/Sources/EpsilonCapture/Snapshot.swift
import CoreGraphics
import Foundation
import ImageIO
import ScreenCaptureKit
import UniformTypeIdentifiers

/// One screenshot of a display, scaled to `height`, JPEG encoded.
/// `displayId` is a CGDirectDisplayID; Electron's screen.getDisplay*().id is the same number on macOS.
enum Snapshot {
    static func capture(displayId: UInt32?, height: Int, quality: Int,
                        completion: @escaping (Result<Data, Error>) -> Void) {
        Task {
            do {
                // Only `displays` and `applications` are used; skipping the
                // off-screen window list makes the lookup about 3x faster.
                let content = try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: true)
                var wanted: SCDisplay?
                if let displayId {
                    wanted = content.displays.first { $0.displayID == displayId }
                    if wanted == nil {
                        log("snapshot: display \(displayId) not found, using the first display")
                    }
                }
                guard let display = wanted ?? content.displays.first else {
                    throw CaptureError.sckFailed("no display")
                }
                let filter = SCContentFilter(display: display,
                                             excludingApplications: parentApplications(in: content),
                                             exceptingWindows: [])
                let config = SCStreamConfiguration()
                // Clamp before any arithmetic: an absurd height would trap in
                // Int(Double) and upscaling past the display is pointless.
                let maxHeight = max(Int(CGDisplayCopyDisplayMode(display.displayID)?.pixelHeight ?? 4320), 1)
                let targetHeight = min(max(height, 1), maxHeight)
                let scale = Double(targetHeight) / Double(max(display.height, 1))
                config.width = max(Int(Double(display.width) * scale), 1)
                config.height = targetHeight
                config.showsCursor = false
                let image = try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: config)
                guard let jpeg = Snapshot.jpeg(image, quality: quality) else {
                    throw CaptureError.sckFailed("jpeg encode failed")
                }
                completion(.success(jpeg))
            } catch {
                completion(.failure(mapSCKError(error)))
            }
        }
    }

    static func jpeg(_ image: CGImage, quality: Int) -> Data? {
        let data = NSMutableData()
        guard let destination = CGImageDestinationCreateWithData(data, UTType.jpeg.identifier as CFString, 1, nil) else {
            return nil
        }
        let q = min(max(Double(quality), 1), 100) / 100.0
        CGImageDestinationAddImage(destination, image, [kCGImageDestinationLossyCompressionQuality: q] as CFDictionary)
        guard CGImageDestinationFinalize(destination) else { return nil }
        return data as Data
    }
}

/// The parent app's own windows (the Ask overlay, the listen bar) must not
/// land in a snapshot sent to the model, nor its sounds in the system audio;
/// `excludesCurrentProcessAudio` only covers this sidecar. Run from a
/// terminal the parent is the shell and this excludes nothing, which is fine.
func parentApplications(in content: SCShareableContent) -> [SCRunningApplication] {
    let parent = getppid()
    return content.applications.filter { $0.processID == parent }
}
