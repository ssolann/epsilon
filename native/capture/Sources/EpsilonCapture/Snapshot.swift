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
                let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: false)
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
                let filter = SCContentFilter(display: display, excludingWindows: [])
                let config = SCStreamConfiguration()
                let targetHeight = max(height, 1)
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
                completion(.failure(error))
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
