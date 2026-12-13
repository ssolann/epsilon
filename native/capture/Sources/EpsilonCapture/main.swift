// native/capture/Sources/EpsilonCapture/main.swift
import Foundation

struct Command: Decodable {
    let cmd: String
    let sources: [String]?
    let id: UInt32?
    let displayId: UInt32?
    let height: Int?
    let quality: Int?
}

let out = Output.shared
let mic = MicSource()

func stateEvent() {
    out.event(["event": "state", "system": false, "mic": mic.isRunning])
}

func stopAll() {
    mic.stop()
}

func startSource(_ name: String) {
    do {
        switch name {
        case "mic": try mic.start()
        default: out.error("bad_command", message: "unknown source \(name)")
        }
    } catch {
        out.error(error, source: name)
    }
}

func stopSource(_ name: String) {
    switch name {
    case "mic": mic.stop()
    default: out.error("bad_command", message: "unknown source \(name)")
    }
}

func handle(_ c: Command) {
    switch c.cmd {
    case "ping":
        out.event(["event": "pong"])
    case "start":
        (c.sources ?? []).forEach(startSource)
        stateEvent()
    case "stop":
        (c.sources ?? []).forEach(stopSource)
        stateEvent()
    case "snapshot":
        out.error("sck_failed", message: "snapshot not implemented yet")
    default:
        out.error("bad_command", message: "unknown cmd \(c.cmd)")
    }
}

/// Orderly exit with a hard deadline. `stopAll` must run on `commandQueue`,
/// but a `start` may be blocking that queue for seconds behind the microphone
/// permission dialog, and the supervisor never escalates to SIGKILL; the
/// deadline keeps the sidecar from outliving the app.
func shutdown() {
    commandQueue.async { stopAll(); exit(0) }
    DispatchQueue.global().asyncAfter(deadline: .now() + 2) { exit(0) }
}

// SIGTERM from the supervisor: stop sources, then exit.
signal(SIGTERM, SIG_IGN)
let termSource = DispatchSource.makeSignalSource(signal: SIGTERM, queue: DispatchQueue.global())
termSource.setEventHandler { shutdown() }
termSource.resume()

out.event(["event": "ready"])

// stdin EOF means the parent is gone: stop and exit.
Thread.detachNewThread {
    while let line = readLine(strippingNewline: true) {
        if line.isEmpty { continue }
        guard let data = line.data(using: .utf8),
              let command = try? JSONDecoder().decode(Command.self, from: data) else {
            out.error("bad_command", message: "unparseable line")
            continue
        }
        // ping is answered here, on the reader thread, not on commandQueue:
        // `start` may block commandQueue for seconds behind a permission
        // dialog, and the supervisor kills us after 6 s without a pong.
        // Output is lock-protected, so writing from this thread is safe.
        if command.cmd == "ping" {
            out.event(["event": "pong"])
            continue
        }
        commandQueue.async { handle(command) }
    }
    shutdown()
}

dispatchMain()
