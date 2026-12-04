"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { chromium, webkit } = require("playwright");

const dist = path.resolve(process.argv[2] || "dist");
const shots = process.env.BECHAT_SHOTS;
const survey = process.env.BECHAT_UX_SURVEY === "1";
const channel = process.env.BECHAT_BROWSER || "chrome";
const desktop = [[1024, 768], [1280, 720], [1366, 768], [1440, 900],
  [1536, 864], [1920, 1080], [2560, 1440], [3840, 2160]];
const mobile = [[320, 568], [360, 800], [375, 667], [390, 844], [393, 852],
  [412, 915], [430, 932], [768, 1024], [844, 390], [915, 412]];
const themes = ["dark", "cosmos", "cozy", "pink", "summer", "neon", "moscow", "peach",
  "simple", "jade", "iris", "berry", "lime", "ocean", "amber", "graphite", "teal", "coral"];
const at = "2026-12-03T09:00:00Z";
const longName = "Александра Константинопольская, отдел коммерческих поставок и проектирования";
const longMessage = "Комплект № 28. Мы приняли обновлённую спецификацию. ".repeat(7);
const text = ["Добрый день! Вы получили новую спецификацию?", longMessage, "Да", "👍", "Ж".repeat(220),
  "Принято.\nПожалуйста, пришлите документ итоговой версии.", "Проверка ссылки https://example.test/long"];

async function fixture(browser, touch, theme = "dark", signedIn = true) {
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
    isMobile: touch,
    hasTouch: touch,
    deviceScaleFactor: touch ? 2 : 1,
    reducedMotion: "no-preference",
    locale: "ru-RU",
    timezoneId: "Europe/Moscow",
  });
  page.setDefaultTimeout(4500);
  await page.clock.setFixedTime(new Date("2026-12-03T10:00:00Z"));
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  const controls = { galleryFails: false, accountsFail: false, emptyAccounts: false };
  const chats = Array.from({ length: 44 }, (_, index) => ({
    id: String(index),
    name: index === 0 ? longName : index === 1 ? "Ян" : "Тестовый контакт " + index,
    channel: ["Telegram", "MAX", "SMS", "ВКонтакте", "WhatsApp"][index % 5],
    archived: index === 43,
    unanswered: index === 1 ? 128 : 0,
    messages: (index === 0 ? text : ["Сообщение " + index]).map((value, i) => ({
      id: index + "-" + i, text: value, side: i % 2 ? "out" : "in", status: "read", at,
    })),
  }));
  await page.addInitScript(({ theme, signedIn }) => {
    localStorage.setItem("bechat-theme", theme);
    if (signedIn) sessionStorage.setItem("bechat-session-v2", "t".repeat(43));
  }, { theme, signedIn });
  await page.route("**/*", route => {
    const url = new URL(route.request().url());
    const routePath = url.pathname;
    if (url.host !== "bechat.test") return route.abort();
    if (routePath === "/api/state") return route.fulfill({
      json: {
        selected: url.searchParams.get("active") || "0", revision: "ux-fixture",
        profile: { name: "Тестовый менеджер", role: "Менеджер", crmUserId: "1" },
        options: [], templates: [], channels: [], chats,
      },
    });
    if (routePath === "/api/changes") return;
    if (routePath === "/api/accounts") {
      if (controls.accountsResponse) return controls.accountsResponse(route);
      if (controls.accountsFail) return route.fulfill({ status: 503, json: { error: "Нет связи с сервисом" } });
      const names = controls.emptyAccounts ? [] : ["Telegram", "MAX", "WhatsApp", "ВКонтакте"];
      return route.fulfill({ json: names.map(name => ({ channel: name, ready: name === "Telegram" })) });
    }
    if (routePath.endsWith("/media")) {
      if (controls.galleryFails) return route.fulfill({ status: 503, json: { error: "Не удалось загрузить вложения" } });
      return route.fulfill({ json: { items: [], more: false } });
    }
    if (routePath.startsWith("/api/")) return route.fulfill({ json: { items: [] } });
    const asset = path.join(dist, routePath.slice(1) || "index.html");
    if (fs.existsSync(asset)) return route.fulfill({ path: asset });
    return route.fulfill({ status: 404, body: "" });
  });
  return { page, errors, controls };
}

async function shot(page, name) {
  if (!shots) return;
  await fs.promises.mkdir(shots, { recursive: true });
  await page.screenshot({ path: path.join(shots, name + ".png"), animations: "disabled" });
}

async function loaded(page) {
  await page.goto("https://bechat.test/");
  await page.locator("#bechat-loading").waitFor({ state: "detached" });
  await page.locator(".chatrow").first().waitFor();
}

function act(page, name) {
  return page.locator('[data-act="' + name + '"]').first();
}

async function inside(locator) {
  return locator.evaluate(element => {
    const rect = element.getBoundingClientRect();
    const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
    return rect.left >= 0 && rect.top >= 0 && rect.right <= innerWidth + 1 &&
      rect.bottom <= innerHeight + 1 && element.contains(hit);
  });
}

async function use(locator, touch) {
  if (touch) await locator.tap();
  else await locator.click();
}

async function viewports(browser, touch) {
  const { page, errors } = await fixture(browser, touch);
  try {
    await loaded(page);
    for (const [width, height] of touch ? mobile : desktop) {
      await page.setViewportSize({ width, height });
      const label = width + "x" + height;
      if (await act(page, "back").isVisible()) await use(act(page, "back"), touch);
      assert.ok(await inside(act(page, "channels")), label + " channels");
      assert.ok(await inside(act(page, "settings")), label + " settings");
      await use(act(page, "archive"), touch);
      assert.equal(await page.locator(".chatrow").count(), 1);
      await use(act(page, "inbox"), touch);
      await page.locator("#query").fill(longName.slice(0, 11));
      assert.equal(await page.locator(".chatrow").count(), 1);
      await use(page.locator(".chatrow").first(), touch);
      await page.locator("#thread .bubble").last().waitFor();
      if (!survey) assert.equal(await page.locator("#chat-presence").isVisible(), false, "Missing presence must stay unknown");
      if (!survey) assert.ok(await page.locator("#thread").evaluate(el =>
        el.scrollHeight - el.clientHeight - el.scrollTop < 3), label + " latest messages are visible");
      await page.locator("#draft").fill("Проверка черновика");
      assert.ok(await inside(page.locator("#draft")), label + " composer");
      const overflow = await page.locator("#thread").evaluate(el => el.scrollWidth > el.clientWidth + 1);
      assert.equal(overflow, false, label + " thread overflows horizontally");
      await page.locator("#draft").fill("");
      if (shots) await shot(page, (touch ? "mobile-" : "desktop-") + label);
      if (await act(page, "back").isVisible()) await use(act(page, "back"), touch);
      await page.locator("#query").fill("");
      console.log("viewport", touch ? "touch" : "mouse", label, "archive/search/open/draft OK");
    }
    assert.deepEqual(errors, []);
  } finally { await page.close(); }
}

async function coverageOfThemes(browser) {
  const { page, errors } = await fixture(browser, false);
  try {
    await loaded(page);
    for (const theme of themes) {
      await page.evaluate(id => setBeChatTheme(id), theme);
      assert.equal(await page.locator("html").getAttribute("data-chat-theme"), theme);
      const surfaces = await page.evaluate(() => {
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = 1;
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        function luminance(color) {
          ctx.clearRect(0, 0, 1, 1);
          ctx.fillStyle = color;
          ctx.fillRect(0, 0, 1, 1);
          const rgb = [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3)
            .map(v => (v /= 255) <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4);
          return rgb[0] * .2126 + rgb[1] * .7152 + rgb[2] * .0722;
        }
        return [".msg.in .bubble", ".msg.out .bubble", ".top", ".composebox"].map(selector => {
          const style = getComputedStyle(document.querySelector(selector));
          const values = [luminance(style.color), luminance(style.backgroundColor)].sort((a, b) => a - b);
          return [selector, (values[1] + .05) / (values[0] + .05)];
        });
      });
      if (!survey) for (const [selector, ratio] of surfaces) {
        assert.ok(ratio >= 4.5, theme + " " + selector + " contrast " + ratio);
      }
      await shot(page, "theme-" + theme);
      await act(page, "settings").click();
      await page.locator(".provider-row").first().waitFor();
      assert.ok(await inside(page.locator(".provider-row").first()));
      await shot(page, "settings-" + theme);
      await page.keyboard.press("Escape");
      await page.locator("#modal").waitFor({ state: "hidden" });
      console.log("theme", theme, surfaces.map(([selector, ratio]) => selector + "=" + ratio.toFixed(2)).join(" "));
    }
    assert.deepEqual(errors, []);
  } finally { await page.close(); }
}

async function recoveryAndFocus(browser) {
  const { page, errors, controls } = await fixture(browser, true);
  try {
    await page.setViewportSize({ width: 320, height: 568 });
    await loaded(page);
    controls.accountsFail = true;
    await act(page, "settings").tap();
    await page.getByRole("alert").filter({ hasText: "Нет связи с сервисом" }).waitFor();
    controls.accountsFail = false;
    await page.getByRole("button", { name: "Повторить загрузку" }).press("Enter");
    await page.locator(".provider-row").first().waitFor();
    assert.ok(await page.locator(".provider-row").first().evaluate(el => el === document.activeElement));
    await page.getByRole("heading", { name: "Личные мессенджеры", exact: true }).waitFor();
    assert.equal(await page.locator('.provider-status[data-connected="true"]').count(), 1);
    assert.equal(await page.locator('.provider-status[data-connected="false"]').count(), 3);
    const section = page.getByRole("combobox", { name: "Раздел настроек" });
    for (const item of ["polls", "sms", "setup", "exit", "themes"]) {
      await section.selectOption(item);
      assert.equal(await section.inputValue(), item);
      assert.ok(await inside(section));
    }
    await page.locator(".palette summary").first().tap();
    const theme = page.locator('[data-choose-theme="cosmos"]');
    await theme.press("Enter");
    assert.equal(await theme.getAttribute("aria-pressed"), "true");
    assert.ok(await theme.evaluate(el => el === document.activeElement && el.closest("details").open));
    await page.getByRole("button", { name: "Вернуть предыдущую тему" }).press("Enter");
    assert.equal(await page.locator("html").getAttribute("data-chat-theme"), "dark");
    await section.selectOption("accounts");
    await page.locator(".provider-row").first().waitFor();
    const accountPath = item => new URL(item.url()).pathname === "/api/accounts";
    const respond = Promise.withResolvers();
    controls.accountsResponse = async route => route.fulfill({ json: await respond.promise });
    const requested = page.waitForRequest(accountPath);
    const profiles = page.locator('[data-setting="profiles"]');
    await profiles.tap();
    await requested;
    await page.locator("#modal [data-act='close']").tap();
    const response = page.waitForResponse(accountPath);
    respond.resolve([]);
    await (await response).finished();
    // Read the state after the browser has handled the delayed response.
    await page.waitForFunction(() => busy === 0);
    assert.equal(await page.locator("#modal").isVisible(), false);
    delete controls.accountsResponse;
    await act(page, "settings").tap();
    await page.locator(".provider-row").first().waitFor();
    controls.emptyAccounts = true;
    await profiles.tap();
    await page.getByText("Доступных аккаунтов пока нет.").waitFor();
    controls.emptyAccounts = false;
    await page.locator("#modal [data-act='close']").tap();
    await page.locator(".chatrow").first().tap();
    await act(page, "info").tap();
    controls.galleryFails = true;
    await act(page, "media").tap();
    await page.getByRole("alert").filter({ hasText: "Не удалось загрузить вложения" }).waitFor();
    controls.galleryFails = false;
    await page.getByRole("button", { name: "Повторить загрузку" }).press("Enter");
    await page.getByText("Здесь пока нет вложений.").waitFor();
    const docs = page.getByRole("button", { name: "Документы", exact: true });
    await docs.press("Enter");
    await page.getByText("Здесь пока нет вложений.").waitFor();
    assert.ok(await docs.evaluate(el => el === document.activeElement && el.getAttribute("aria-pressed") === "true"));
    await page.keyboard.press("Escape");
    await page.locator("#modal").waitFor({ state: "hidden" });
    await page.waitForFunction(() => document.activeElement?.dataset.act === "media");
    assert.deepEqual(errors, []);
    console.log("accounts and gallery recovery, theme selection and focus OK");
  } finally { await page.close(); }
}

async function entry(browser) {
  const elapsed = [];
  for (let i = 0; i < (survey ? 7 : 2); i++) {
    const { page, errors } = await fixture(browser, false, "dark", i % 2 === 0);
    try {
      const start = performance.now();
      await page.goto("https://bechat.test/");
      await page.locator(i % 2 === 0 ? '#draft' : "#amo-signin").waitFor();
      if (!survey) assert.equal(await page.locator("#bechat-loading").count(), 0);
      else {
        await page.locator("#bechat-loading").waitFor({ state: "detached" });
        elapsed.push([i % 2 ? "sign-in" : "session", Math.round(performance.now() - start)]);
      }
    } catch (error) {
      if (errors.length) throw Error(errors.join("\n"), { cause: error });
      throw error;
    } finally { await page.close(); }
  }
  console.log("entry", survey ? JSON.stringify(elapsed) : "ready without an animation gate");
}

(async () => {
  const browser = channel === "webkit" ? await webkit.launch() : await chromium.launch({ channel });
  try {
    console.log("browser", channel, browser.version());
    await entry(browser);
    if (!survey) await recoveryAndFocus(browser);
    await viewports(browser, false);
    await viewports(browser, true);
    await coverageOfThemes(browser);
  } finally { await browser.close(); }
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
