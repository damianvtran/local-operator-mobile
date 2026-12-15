import ExpoModulesCore
import UIKit

public final class LopSendBackgroundModule: Module {
  private let tasks = SendBackgroundTasks<UIBackgroundTaskIdentifier>()

  public func definition() -> ModuleDefinition {
    Name("LopSendBackground")

    // UIKit explicitly allows begin/end off-main. Do not dispatch the acquisition
    // asynchronously: the phone can lock before JS gets another turn.
    Function("begin") { [tasks] () -> String? in
      tasks.begin { expire in
        let app = UIApplication.shared
        let id = app.beginBackgroundTask(withName: "New chat send", expirationHandler: expire)
        return id == .invalid ? nil : id
      } end: { id in
        UIApplication.shared.endBackgroundTask(id)
      }
    }

    Function("end") { [tasks] (token: String) in tasks.end(token) }
    OnDestroy { [tasks] in tasks.destroy() }
  }
}
