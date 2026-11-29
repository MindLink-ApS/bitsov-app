// Headless check of the cover's notice handling: a private notification
// center stands in for UIKit's, the cover and uncover actions are counters.
import Foundation

let center = NotificationCenter()
let resign = Notification.Name("test.willResignActive")
let background = Notification.Name("test.didEnterBackground")
let active = Notification.Name("test.didBecomeActive")
var covered = 0
var uncovered = 0
var coverThreadWasMain = false
let observers = installPrivacyCover(
    center: center, coverOn: [resign, background], uncoverOn: [active],
    cover: { covered += 1; coverThreadWasMain = Thread.isMainThread },
    uncover: { uncovered += 1 }
)
precondition(observers.count == 3)

// On main: the cover is on by the time `post` returns, before any later turn.
center.post(name: resign, object: nil)
precondition(covered == 1, "cover ran inside post")
precondition(coverThreadWasMain)
center.post(name: background, object: nil)
precondition(covered == 2, "the second chance runs inside post too")
center.post(name: active, object: nil)
precondition(uncovered == 1, "uncover ran inside post")

// Off main: handed to main, never run on the posting thread.
let posted = DispatchSemaphore(value: 0)
Thread.detachNewThread {
    center.post(name: resign, object: nil)
    posted.signal()
}
posted.wait()
precondition(covered == 2, "not run on the background thread")
let deadline = Date().addingTimeInterval(5)
while covered < 3 && Date() < deadline { RunLoop.main.run(until: Date().addingTimeInterval(0.01)) }
precondition(covered == 3 && coverThreadWasMain, "run later, on main")

for observer in observers { center.removeObserver(observer) }
center.post(name: resign, object: nil)
precondition(covered == 3)
print("privacy cover: covers inside the notice on main, hands off-main notices to main")
