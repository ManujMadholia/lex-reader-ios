import SwiftUI
import Capacitor

@main
struct CapacitorApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) var appDelegate

    var body: some Scene {
        WindowGroup {
            CapacitorView()
                .ignoresSafeArea()
                .onOpenURL { url in
                    // PDFs opened from Files ("Open in Lex Reader") and lexreader:// links go to the LexFiles plugin
                    LexIncoming.shared.receive(url)
                    if !url.isFileURL { SceneDelegateProxy.shared.handle(openURL: url) }
                }
                .onContinueUserActivity(NSUserActivityTypeBrowsingWeb) { activity in
                    SceneDelegateProxy.shared.handle(userActivity: activity)
                }
        }
    }
}
