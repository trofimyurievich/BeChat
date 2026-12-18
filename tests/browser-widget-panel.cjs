const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const service = "https://chat.test";
const crm = "https://crm.test";
const large = { width: 1280, height: 820 };
const compact = [{ width: 844, height: 320 }, { width: 640, height: 410 }];
const fieldsTop = 233;
const historyText = "История тестового диалога";
const draftText = "Тестовое сообщение из виджета";

module.exports = async function checkDealPanel(browser, widgetFolder) {
  const page = await browser.newPage({ viewport: large });
  page.setDefaultTimeout(5000);
  const sent = [];
  let exchanges = 0;
  try {
    await page.route("**/*", route => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin === crm) {
        if (url.pathname !== "/leads/detail/42") return route.fulfill({ json: {} });
        return route.fulfill({ contentType: "text/html", body: `
          <!doctype html><meta charset="utf-8">
          <div class="js-card-fields" style="position:absolute;top:${fieldsTop}px;left:0;width:400px">
            <div id="actions"></div>
          </div>` });
      }
      if (url.origin !== service) return route.abort();
      switch (url.pathname) {
        case "/config.js":
          return route.fulfill({
            contentType: "application/javascript",
            body: `window.BECHAT_CONFIG={crmOrigin:${JSON.stringify(crm)}}`,
          });
        case "/auth/exchange":
          exchanges++;
          return route.fulfill({ json: { token: "a".repeat(43) } });
        case "/api/state":
          return route.fulfill({ json: {
            revision: String(sent.length + 1),
            profile: { name: "Тестовый менеджер", role: "Менеджер", crmUserId: "1" },
            crmOrigin: crm,
            templates: [{ id: "undo", title: "Тест", text: "Sample template." }], channels: [], options: [], selected: "fixture",
            chats: [{
              id: "fixture", name: "Тестовый контакт", channel: "Telegram",
              messages: [{
                id: "history", text: historyText, side: "in", at: "2026-12-01T09:00:00Z",
              }, ...sent],
            }],
          } });
        case "/api/chats/fixture/messages":
          assert.equal(request.method(), "POST");
          assert.equal(request.headers().authorization, "Bearer " + "a".repeat(43));
          const message = { ...request.postDataJSON(), status: "sent" };
          sent.push(message);
          return route.fulfill({ json: message });
        case "/api/changes":
          return; // Hold the long poll on the fixture.
      }
      if (url.pathname.startsWith("/api/")) return route.fulfill({ json: { items: [] } });
      const asset = path.resolve(__dirname, "../dist", url.pathname.slice(1) || "index.html");
      return fs.existsSync(asset) ? route.fulfill({ path: asset }) : route.fulfill({ status: 404 });
    });
    await page.goto(crm + "/leads/detail/42");
    await page.addScriptTag({ path: require.resolve("jquery") });
    await page.evaluate(() => {
      window.AMOCRM = { constant: key => key === "user" ? { id: 1 } : {} };
      window.define = (_, factory) => { window.widget = new (factory(window.jQuery))(); };
    });
    await page.addScriptTag({ path: path.resolve(widgetFolder, "script.js") });
    await page.evaluate(serviceUrl => {
      const widget = window.widget;
      widget.get_settings = () => ({ service_url: serviceUrl, widget_code: "test" });
      widget.render_template = template => document.querySelector("#actions").innerHTML = template.render;
      widget.$authorizedAjax = ({ url, data }) => {
        if (url !== serviceUrl + "/auth/widget" || !/^[\w-]{43}$/.test(JSON.parse(data).challenge)) {
          throw new Error("Unexpected amoCRM authentication request");
        }
        return window.jQuery.Deferred().resolve({ ticket: "fixture" });
      };
      widget.callbacks.render();
      widget.callbacks.init();
      widget.callbacks.bind_actions();
    }, service);

    const opener = page.locator(".bechat-open");
    const panel = page.locator("#bechat-panel");
    const frame = page.frameLocator("#bechat-panel iframe");
    const chat = frame.locator('.chatrow[data-chat="fixture"]');
    const history = frame.locator("#thread .bubble").getByText(historyText, { exact: true });
    const draft = frame.getByRole("textbox", { name: "Текст сообщения", exact: true });
    const open = async () => {
      await opener.press("Enter");
      await chat.press("Enter");
      await frame.locator("body.chat-open").waitFor();
      await history.waitFor();
    };
    const close = async () => {
      await panel.getByRole("button", { name: "Закрыть переписку" }).click();
      await panel.waitFor({ state: "detached" });
      assert.equal(await opener.evaluate(el => el === document.activeElement), true);
    };
    const check = async ({ width, height }, top, capture = false) => {
      await panel.waitFor();
      await frame.locator("html").evaluate(el => new Promise(resolve => {
        const view = el.ownerDocument.defaultView;
        view.requestAnimationFrame(() => view.requestAnimationFrame(resolve));
      }));
      const box = await panel.boundingBox();
      if (capture && process.env.BECHAT_PANEL_SHOTS) {
        await fs.promises.mkdir(process.env.BECHAT_PANEL_SHOTS, { recursive: true });
        await page.screenshot({
          path: path.join(process.env.BECHAT_PANEL_SHOTS, `${path.basename(widgetFolder)}-${width}x${height}.png`),
        });
      }
      assert.equal(Math.round(box.height), height - top, `panel height at ${width}×${height}`);
      assert.equal(Math.round(box.y), top, `panel top at ${width}×${height}`);
      await history.click({ trial: true });
      await draft.click({ trial: true });
    };

    await open();
    await check(large, fieldsTop, true);
    await draft.fill(draftText);
    await frame.locator('[data-act="templates"]').click();
    await frame.locator('[data-template="undo"]').click();
    assert.equal(await draft.textContent(), draftText + "\nSample template.");
    await page.keyboard.press("Control+z");
    assert.equal(await draft.textContent(), draftText);
    assert.ok(await draft.evaluate(el => el === document.activeElement));
    const resizeFailures = [];
    for (const size of compact) {
      await page.setViewportSize(size);
      try {
        await check(size, 0, true);
        assert.equal(await draft.innerText(), draftText, "resize preserves draft");
      } catch (error) {
        resizeFailures.push(error);
      }
    }
    if (resizeFailures.length) throw new AggregateError(resizeFailures, "Compact CRM panel regression");
    await page.setViewportSize(large);
    await check(large, fieldsTop);
    assert.equal(await draft.innerText(), draftText, "restoring size preserves draft");
    await close();

    for (const size of compact) {
      await page.setViewportSize(size);
      await open();
      await check(size, 0);
      await history.click();
      await draft.click();
      const text = `${draftText} ${size.width}`;
      await draft.fill(text);
      await frame.getByRole("button", { name: "Отправить", exact: true }).click();
      await frame.locator("#thread .bubble").getByText(text, { exact: true }).waitFor();
      assert.equal(sent.at(-1)?.text, text);
      await close();
    }
    assert.equal(sent.length, 2, "one mocked send for each compact viewport");
    assert.ok(exchanges > 0, "embedded authentication must complete");
    console.log(widgetFolder, "deal panel history, drafts, send and focus passed at 1280×820, 844×320 and 640×410");
  } finally {
    await page.close();
  }
};
