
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
        app.launchArguments = ["-workspace", "https://localhost:10443", "-openedWorkspace", "YES"]
        app.launch()

        let device = XCUIDevice.shared
        device.orientation = .landscapeLeft
        defer { device.orientation = .portrait }
        let web = app.webViews.firstMatch
        XCTAssertTrue(web.waitForExistence(timeout: 25))
        let landscape = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            web.frame.width > web.frame.height
        }, object: nil)
        wait(for: [landscape], timeout: 20)

        let signIn = web.buttons["Войти через amoCRM"].firstMatch
        XCTAssertTrue(signIn.waitForExistence(timeout: 25))
        signIn.tap()
        let consentLabel = NSPredicate(format: "label IN %@", ["Continue", "Продолжить"])
        let browserConsent = app.buttons.matching(consentLabel).firstMatch
        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        let systemConsent = springboard.buttons.matching(consentLabel).firstMatch
        if browserConsent.waitForExistence(timeout: 6) { browserConsent.tap() }
        else if systemConsent.exists { systemConsent.tap() }

        let chat = web.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Анна Смирнова")).firstMatch
        let witness = web.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@", "Фикстура действия")).firstMatch
        if !witness.isHittable && chat.waitForExistence(timeout: 12) && chat.isHittable {
            chat.tap()
        }
        XCTAssertTrue(witness.waitForExistence(timeout: 25))
        XCTAssertTrue(witness.isHittable)
        let clearReply = web.buttons["Убрать"]
        XCTAssertFalse(clearReply.exists)
        witness.press(forDuration: 0.9)

        let reply = web.buttons["Ответить"].firstMatch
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
