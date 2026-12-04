import ADENotchHelperCore
import AppKit

// ade-notch-helper: DAEX's notch peeks and the quick prompt's notch frame.
//
// Spoken to over NDJSON: commands on stdin (`NotchCommand`), events on stdout
// (`NotchEvent`). Exits when stdin closes, so it cannot outlive DAEX.
//
//   --simulate-notch   draw a notch on a screen that has none (development)
//   --display=<id>     …on that display, not the main one
//   --demo             play every state with made-up chats; stdin is ignored
//   --loop             with --demo, play it again and again

let arguments = Set(CommandLine.arguments.dropFirst())
let display = arguments.first { $0.hasPrefix("--display=") }.flatMap { CGDirectDisplayID($0.dropFirst("--display=".count)) }
let demo = arguments.contains("--demo")

func send(_ event: NotchEvent) {
    FileHandle.standardOutput.write(Data((event.line + "\n").utf8))
}

final class AppDelegate: NSObject, NSApplicationDelegate {
    private var controller: NotchController?

    func applicationDidFinishLaunching(_ notification: Notification) {
        MainActor.assumeIsolated {
            let controller = NotchController(simulate: arguments.contains("--simulate-notch"), display: display)
            controller.emit = send
            self.controller = controller
            controller.start()
            if demo {
                Demo.play(on: controller, loop: arguments.contains("--loop"))
            } else {
                readCommands(into: controller)
            }
        }
    }

    @MainActor
    private func readCommands(into controller: NotchController) {
        Thread.detachNewThread {
            while let line = readLine(strippingNewline: true) {
                guard let command = NotchCommand.parse(line: line) else { continue }
                DispatchQueue.main.async {
                    MainActor.assumeIsolated { controller.handle(command) }
                }
            }
            DispatchQueue.main.async { NSApp.terminate(nil) }
        }
    }
}

let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let delegate = AppDelegate()
app.delegate = delegate
app.run()
