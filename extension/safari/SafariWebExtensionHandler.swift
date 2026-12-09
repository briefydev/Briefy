// Briefy's native host inside Safari (2026-09-24, "any browser"). Safari hands the extension's
// `runtime.sendNativeMessage` to this handler in the app's extension, never to a host program: it answers
// the key the daemon keeps in ~/.briefy/browser-key.json — the port and the token the socket wants — and
// nothing else. The extension is sandboxed; its entitlements let it read that one folder.

import Foundation
import SafariServices

class SafariWebExtensionHandler: NSObject, NSExtensionRequestHandling {

    func beginRequest(with context: NSExtensionContext) {
        let response = NSExtensionItem()
        if #available(macOS 11.0, *) {
            response.userInfo = [SFExtensionMessageKey: SafariWebExtensionHandler.key()]
        } else {
            response.userInfo = ["message": SafariWebExtensionHandler.key()]
        }
        context.completeRequest(returningItems: [response], completionHandler: nil)
    }

    /// The person's own home — the sandbox gives the extension a container of its own as its home.
    static func home() -> String {
        if let entry = getpwuid(getuid()), let dir = entry.pointee.pw_dir {
            return String(cString: dir)
        }
        return NSHomeDirectory()
    }

    /// The key as the daemon wrote it, or why there is none.
    static func key() -> [String: Any] {
        let path = home() + "/.briefy/browser-key.json"
        guard let data = FileManager.default.contents(atPath: path),
              let json = try? JSONSerialization.jsonObject(with: data),
              let key = json as? [String: Any],
              key["port"] is NSNumber, key["token"] is String else {
            return ["error": "no key at \(path) — is Briefy running?"]
        }
        return key
    }
}
