import Foundation
import Security

// This source is for a throwaway iOS simulator app target. It has no network,
// never opens another app's items, and sends no query, bytes or exception text
// to the console or to the receipt. Do not add it to the production app.
private struct ProbeReceipt: Encodable {
    let add: OSStatus
    let read: OSStatus?
    let valueMatched: Bool?
    let delete: OSStatus?
}

private func probe() -> ProbeReceipt {
    let query: [String: Any] = [
        kSecClass as String: kSecClassGenericPassword,
        kSecAttrService as String: "invalid.example.composer-keychain-proof",
        kSecAttrAccount as String: UUID().uuidString,
    ]
    let expected = Data([0x50, 0x52, 0x4f, 0x42, 0x45])
    var write = query
    write[kSecValueData as String] = expected
    write[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
    let add = SecItemAdd(write as CFDictionary, nil)
    guard add == errSecSuccess else {
        // No read/delete on a failed add (in particular, never delete a collision).
        return ProbeReceipt(add: add, read: nil, valueMatched: nil, delete: nil)
    }
    var read = query
    read[kSecReturnData as String] = true
    read[kSecMatchLimit as String] = kSecMatchLimitOne
    var returned: CFTypeRef?
    let readStatus = SecItemCopyMatching(read as CFDictionary, &returned)
    let matched = readStatus == errSecSuccess && (returned as? Data) == expected
    let delete = SecItemDelete(query as CFDictionary)
    return ProbeReceipt(add: add, read: readStatus, valueMatched: matched, delete: delete)
}

#if targetEnvironment(simulator) && canImport(UIKit)
import Darwin
import UIKit

@main
final class ComposerKeychainProbeApp: UIResponder, UIApplicationDelegate {
    var window: UIWindow?

    func application(
        _ application: UIApplication,
        didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
    ) -> Bool {
        let window = UIWindow(frame: UIScreen.main.bounds)
        window.rootViewController = UIViewController()
        window.makeKeyAndVisible()
        self.window = window
        return true
    }

    private var started = false

    func applicationDidBecomeActive(_ application: UIApplication) {
        guard !started else { return }
        started = true
        // --console waits for this disposable app to exit. Return one receipt,
        // with no sleeps or dependence on console logging from securityd.
        DispatchQueue.global().async {
            let receipt = probe()
            guard let directory = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first,
                  let data = try? JSONEncoder().encode(receipt) else { exit(1) }
            do {
                try data.write(to: directory.appendingPathComponent("composer-keychain-receipt.json"), options: .atomic)
                exit(0)
            } catch {
                exit(1)
            }
        }
    }
}
#endif
