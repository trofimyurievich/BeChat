
import XCTest

final class NativeIntegrationTests: XCTestCase {
    private func record(_ name: String) {
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    func testLandscapeMessageHoldRequiresSeparateAction() {
        continueAfterFailure = false
        let app = XCUIApplication()
        let device = XCUIDevice.shared
        device.orientation = .portrait
        defer { device.orientation = .portrait }
        app.launchArguments = [
            "-workspace", "https://localhost:10443", "-openedWorkspace", "YES",
            "-AppleLanguages", "(en)", "-AppleLocale", "en_US"
        ]
        app.launch()

        let signIn = app.webViews.buttons["Войти через amoCRM"].firstMatch
        XCTAssertTrue(signIn.waitForExistence(timeout: 65), "The workspace did not show its login button in portrait")
        record("00 Portrait workspace before authentication")
        signIn.tap()
        let consentLabel = NSPredicate(format: "label IN %@", ["Continue", "Продолжить"])
        let browserConsent = app.buttons.matching(consentLabel).firstMatch
        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        let systemConsent = springboard.buttons.matching(consentLabel).firstMatch
        if browserConsent.waitForExistence(timeout: 6) { browserConsent.tap() }
        else if systemConsent.exists { systemConsent.tap() }

        let web = app.webViews.firstMatch
        let chat = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Анна Смирнова")).firstMatch
        XCTAssertTrue(chat.waitForExistence(timeout: 90), "The authenticated chat list did not expose its conversation button")
        XCTAssertTrue(chat.isHittable)
        record("00b Authenticated chat list")
        chat.tap()
        let witness = app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@", "Фикстура действия")).firstMatch
        XCTAssertTrue(witness.waitForExistence(timeout: 30), "The authorized thread did not load in portrait")
        record("00c Authenticated portrait thread")
        device.orientation = .landscapeLeft
        let landscape = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            web.frame.width > web.frame.height && witness.isHittable
        }, object: nil)
        wait(for: [landscape], timeout: 30)
        XCTAssertTrue(witness.isHittable)
        let clearReply = app.webViews.buttons["Убрать"].firstMatch
        XCTAssertFalse(clearReply.exists)
        witness.press(forDuration: 0.9)

        let reply = app.webViews.buttons["Ответить"].firstMatch
        XCTAssertTrue(reply.waitForExistence(timeout: 10), "Releasing the hold closed the actions or triggered a command")
        XCTAssertTrue(reply.isHittable)
        XCTAssertFalse(clearReply.exists)
        record("01 Landscape message actions after hold release")

        reply.tap()
        XCTAssertTrue(clearReply.waitForExistence(timeout: 10))
        XCTAssertTrue(clearReply.isHittable)
        XCTAssertFalse(reply.isHittable)
        record("02 Reply after a separate tap")
    }
}
