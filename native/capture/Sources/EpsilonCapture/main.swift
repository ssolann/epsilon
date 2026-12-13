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

let commandQueue = DispatchQueue(label: "epsilon.capture.commands")
let out = Output.shared

func stateEvent() {
    out.event(["event": "state", "system": false, "mic": false])
}

func stopAll() {}

func handle(_ c: Command) {
    switch c.cmd {
    case "start", "stop":
        stateEvent()
    case "snapshot":
        out.error("sck_failed", message: "snapshot not implemented yet")
    default:
        out.error("bad_command", message: "unknown cmd \(c.cmd)")
    }
}

// SIGTERM from the supervisor: stop sources, then exit.
signal(SIGTERM, SIG_IGN)
let termSource = DispatchSource.makeSignalSource(signal: SIGTERM, queue: commandQueue)
termSource.setEventHandler { stopAll(); exit(0) }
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
    commandQueue.async { stopAll(); exit(0) }
}

dispatchMain()
