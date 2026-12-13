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
let system = SystemAudioSource()

func stateEvent() {
    out.event(["event": "state", "system": system.isRunning, "mic": mic.isRunning])
}

// A source that dies on its own (mic restart failed, SCStream stopped with an
// error) reports the new state so the supervisor does not believe it is live.
mic.stateChanged = stateEvent
system.stateChanged = stateEvent

func stopAll() {
    mic.stop()
    system.stop()
}

func startSource(_ name: String) {
    do {
        switch name {
        case "mic": try mic.start()
        case "system": try system.start()
        default: out.error("bad_command", message: "unknown source \(name)")
        }
    } catch {
        out.error(error, source: name)
    }
}

func stopSource(_ name: String) {
    switch name {
    case "mic": mic.stop()
    case "system": system.stop()
    default: out.error("bad_command", message: "unknown source \(name)")
    }
}

func handle(_ c: Command) {
    // "ping" never reaches here: the reader thread answers it directly.
    switch c.cmd {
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
    // _exit, not exit: must not run atexit handlers while stopAll may still
    // be inside CoreAudio/SCK teardown on commandQueue.
    DispatchQueue.global().asyncAfter(deadline: .now() + 2) { _exit(0) }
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
