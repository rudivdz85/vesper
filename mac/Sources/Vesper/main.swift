import AppKit

signal(SIGPIPE, SIG_IGN) // a core that died before its config was written must not kill the app
let delegate = AppDelegate()
NSApplication.shared.delegate = delegate
NSApplication.shared.run()
