import Foundation

// JS release, UIKit expiration and Expo destruction can run on different threads.
// Only the caller that removes a token owns its cleanup. Never call UIKit under
// the lock: expiration may race even the return from beginBackgroundTask.
final class SendBackgroundTasks<ID>: @unchecked Sendable {
  private let lock = NSLock()
  private var active: [String: () -> Void] = [:]
  private var destroyed = false

  func begin(_ acquire: (@escaping @Sendable () -> Void) -> ID?, end: @escaping (ID) -> Void) -> String? {
    // A late JS release must not end a newer task if UIKit reuses its ID.
    let token = UUID().uuidString
    let reserved = lock.withLock {
      guard !destroyed else { return false }
      active[token] = {}
      return true
    }
    guard reserved else { return nil }
    guard let id = acquire({ [weak self] in self?.end(token) }) else {
      self.end(token)
      return nil
    }
    let retained = lock.withLock {
      guard active[token] != nil else { return false }
      active[token] = { end(id) }
      return true
    }
    guard retained else {
      end(id)
      return nil
    }
    return token
  }

  func end(_ token: String) {
    let release = lock.withLock { active.removeValue(forKey: token) }
    release?()
  }

  func destroy() {
    let releases = lock.withLock {
      destroyed = true
      let pending = active.values
      active.removeAll()
      return pending
    }
    for release in releases { release() }
  }
}
