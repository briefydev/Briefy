import SwiftUI
import SwiftyJSON

@main
struct BuildsApp: App {
  var body: some Scene {
    WindowGroup { Text(JSON(["answer": 42])["answer"].stringValue) }
  }
}
