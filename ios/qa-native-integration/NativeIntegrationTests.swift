import XCTest

final class NativeIntegrationTests: XCTestCase {
    private func record(_ name: String) {
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    func testNativeAuthorizationRestoreAndPreview() {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments = [
            "-workspace", "https://localhost:10443", "-openedWorkspace", "YES",
            "-AppleLanguages", "(en)", "-AppleLocale", "en_US"
        ]
        app.launch()
        let login = app.webViews.buttons["Start synthetic sign-in"]
        XCTAssertTrue(login.waitForExistence(timeout: 25))
        record("01 WKWebView local workspace")
        login.tap()

        let continueLabel = NSPredicate(format: "label IN %@", ["Continue", "Продолжить"])
        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        let consent = app.buttons.matching(continueLabel).firstMatch
        let systemConsent = springboard.buttons.matching(continueLabel).firstMatch
        if consent.waitForExistence(timeout: 6) { consent.tap() }
        else if systemConsent.exists { systemConsent.tap() }

        let active = app.webViews.staticTexts["Synthetic session active"]
        XCTAssertTrue(active.waitForExistence(timeout: 18), "The authentication callback did not supply the synthetic session")
        record("02 Native system callback accepted")

        app.terminate()
        app.launch()
        XCTAssertTrue(active.waitForExistence(timeout: 20), "The restarted app did not restore the synthetic session")
        XCTAssertFalse(login.exists)
        record("03 Session restored after relaunch")

        let preview = app.webViews.buttons["Open test PDF"]
        XCTAssertTrue(preview.exists)
        preview.tap()
        let dismissLabel = NSPredicate(format: "label IN %@", ["Done", "Close", "Готово", "Закрыть"])
        let dismiss = app.buttons.matching(dismissLabel).firstMatch
        XCTAssertTrue(dismiss.waitForExistence(timeout: 15), "Quick Look did not display a dismissible preview")
        record("04 Native PDF Quick Look")
        dismiss.tap()
        XCTAssertTrue(preview.waitForExistence(timeout: 8))
    }
}
