"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const { createServer } = require("node:http");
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

const testOrigin = "https://bechat.test";
async function fixture(browser, touch, theme = "dark", signedIn = true, origin = testOrigin, runTimers = false) {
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
  const now = new Date("2026-12-03T10:00:00Z");
  if (runTimers) await page.clock.install({ time: now });
  else await page.clock.setFixedTime(now);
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
      id: index + "-" + i, text: value, side: i % 2 || index === 3 || index === 4 ? "out" : "in",
      status: index === 3 ? "delivered" : "read", at,
    })),
  }));
  await page.addInitScript(({ theme, signedIn }) => {
    localStorage.setItem("bechat-theme", theme);
    if (signedIn) sessionStorage.setItem("bechat-session-v2", "t".repeat(43));
  }, { theme, signedIn });
  await page.route("**/*", async route => {
    const url = new URL(route.request().url());
    if (url.protocol === "blob:") return route.continue();
    const routePath = url.pathname;
    if (url.origin !== origin) return route.abort();
    if (["/test-workbook", "/api/files/test-workbook"].includes(routePath) || routePath.startsWith("/test-media/")) return route.continue();
    if (routePath === "/api/state" && controls.history) {
      const result = await controls.history(url);
      if (result) return route.fulfill(result);
    }
    if (routePath === "/api/state") return route.fulfill({
      json: {
        selected: url.searchParams.get("active") || "0", revision: "ux-fixture",
        profile: { name: "Тестовый менеджер", role: "Менеджер", crmUserId: "1", ...controls.profile },
        options: [], templates: controls.templates || [], channels: [], chats,
      },
    });
    if (routePath === "/api/changes") return;
    if (controls.composeMediaResponse && (routePath === "/api/library" || routePath === "/api/library/file" ||
        routePath === "/api/files" || (routePath.endsWith("/messages") && route.request().method() === "POST"))) {
      return controls.composeMediaResponse(route, url);
    }
    if (routePath.startsWith("/api/files/") && controls.attachmentResponse) {
      return controls.attachmentResponse(route, url);
    }
    if (routePath === "/api/workbook/test-workbook") return route.fulfill({
      path: path.join(__dirname, "fixtures/workbook-preview.pdf"),
      headers: {
        "Content-Type": "application/pdf",
        "X-Workbook-Sheets": Buffer.from(JSON.stringify(["Сводная таблица по клиентам и договорам", "Поступления"])).toString("base64url"),
      },
    });
    if (routePath === "/api/my-polls" && controls.pollResponse) return controls.pollResponse(route);
    if (routePath === "/api/accounts") {
      if (controls.accountsResponse) return controls.accountsResponse(route);
      if (controls.accountsFail) return route.fulfill({ status: 503, json: { error: "Нет связи с сервисом" } });
      const names = controls.emptyAccounts ? [] : ["Telegram", "MAX", "WhatsApp", "ВКонтакте"];
      return route.fulfill({ json: names.map(name => ({ channel: name, ready: name === "Telegram" })) });
    }
    if (routePath.endsWith("/media")) {
      if (controls.galleryFails) return route.fulfill({ status: 503, json: { error: "Не удалось загрузить вложения" } });
      return route.fulfill({ json: { items: controls.galleryItems ?? [], more: false } });
    }
    if (routePath.startsWith("/api/")) return route.fulfill({ json: { items: [] } });
    const asset = path.join(dist, routePath.slice(1) || "index.html");
    if (fs.existsSync(asset)) return route.fulfill({ path: asset });
    return route.fulfill({ status: 404, body: "" });
  });
  return { page, errors, controls, chats };
}

async function shot(page, name) {
  if (!shots) return;
  await fs.promises.mkdir(shots, { recursive: true });
  await page.screenshot({ path: path.join(shots, name + ".png"), animations: "disabled" });
}

async function loaded(page, origin = testOrigin) {
  await page.goto(origin + "/");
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

async function stableChatSelection(browser, touch) {
  const { page, errors } = await fixture(browser, touch);
  const row = id => page.locator(`#chatlist [data-chat="${id}"]`);
  const selected = page.locator('#chatlist [aria-current="true"]');
  try {
    if (touch) await page.setViewportSize({ width: 393, height: 852 });
    await loaded(page);
    assert.equal(await page.getByRole("region", { name: "Список диалогов" }).count(), 1);
    const unchangedRow = await row(2).elementHandle();
    if (touch) await row(1).tap();
    else {
      await row(1).focus();
      await page.keyboard.press("Enter");
      assert.equal(await row(1).evaluate(element => document.activeElement === element), true);
    }
    assert.equal(await selected.getAttribute("data-chat"), "1");
    assert.equal(await unchangedRow.evaluate(element => element.isConnected), true, "Choosing a chat keeps other rows mounted");
    if (touch) await act(page, "back").tap();
    assert.equal(await row(1).evaluate(element => document.activeElement === element), true);
    await page.locator("#query").fill(longName.slice(0, 11));
    assert.equal(await row(1).count(), 0);
    assert.equal(await selected.count(), 0);
    await page.locator("#query").fill("");
    assert.equal(await selected.count(), 1);
    assert.equal(await selected.getAttribute("data-chat"), "1");
    assert.deepEqual(errors, []);
    console.log("Chat selection preserves other rows, focus and selection after search", touch ? "touch" : "keyboard", "OK");
  } finally { await page.close(); }
}

async function deliveryReceipts(browser, touch) {
  const { page, errors } = await fixture(browser, touch);
  try {
    if (touch) await page.setViewportSize({ width: 393, height: 852 });
    await loaded(page);
    await page.emulateMedia({ forcedColors: "active" });
    const read = page.locator("#chatlist").getByRole("img", { name: "Прочитано" });
    const delivered = page.locator("#chatlist").getByRole("img", { name: "Доставлено" });
    assert.ok(await inside(read));
    assert.ok(await inside(delivered));
    const symbol = item => item.locator("use").getAttribute("href");
    assert.notEqual(await symbol(read), await symbol(delivered), "Delivery and reading have distinct shapes without color");
    await use(page.locator('#chatlist [data-chat="4"]'), touch);
    const bubble = page.locator("#thread .bubble").first();
    assert.ok(await bubble.getByText("Прочитано").isVisible());
    assert.equal(await bubble.getByRole("img", { name: "Прочитано" }).count(), 0);
    await bubble.press("Shift+F10");
    assert.ok(await page.locator("#message-menu").getByRole("img", { name: "Прочитано" }).isVisible());
    assert.deepEqual(errors, []);
    console.log("Read and delivered use distinct shapes in forced colors", touch ? "touch layout" : "desktop");
  } finally { await page.close(); }
}

async function messageActionsKeyboard(browser) {
  const { page, errors } = await fixture(browser, false);
  const bubble = page.locator("#thread .bubble").first();
  const panel = page.getByRole("dialog", { name: "Действия с сообщением" });
  const more = panel.getByRole("button", { name: "Ещё реакции" });
  const focusIn = locator => locator.evaluate(element => element === document.activeElement);
  try {
    await loaded(page);
    await bubble.press("Enter");
    assert.ok(await panel.isVisible(), "Enter on a focused message opens its actions");
    assert.ok(await focusIn(panel.getByRole("button", { name: "Ответить" })));
    await page.keyboard.press("Tab");
    assert.ok(await focusIn(panel.getByRole("button", { name: "Изменить" })));
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Shift+Tab");
    assert.ok(await focusIn(more));
    await page.keyboard.press("Enter");
    assert.ok(await focusIn(more));
    await page.keyboard.press("Tab");
    assert.ok(await focusIn(panel.getByRole("button", { name: "Реакция 👍" })));
    await page.keyboard.press("Escape");
    assert.equal(await panel.isVisible(), false);
    assert.ok(await focusIn(bubble));

    await bubble.press("Shift+F10");
    await panel.getByRole("button", { name: "Выделить", exact: true }).focus();
    await page.keyboard.press("Tab");
    assert.equal(await panel.isVisible(), false);
    assert.ok(await focusIn(page.locator("#thread .bubble").nth(1)));
    assert.deepEqual(errors, []);
    console.log("Message actions support Enter, Tab, reactions, Escape and continued thread navigation");
  } finally { await page.close(); }
}

async function messageActionsTouch(browser, mobileInput) {
  const { page, errors } = await fixture(browser, mobileInput);
  try {
    await page.setViewportSize({ width: 844, height: 390 });
    await loaded(page);
    if (await act(page, "back").isVisible()) await use(act(page, "back"), mobileInput);
    await use(page.locator('#chatlist [data-chat="0"]'), mobileInput);
    const bubble = page.locator("#thread .bubble").last();
    await bubble.scrollIntoViewIfNeeded();
    const bounds = await bubble.boundingBox();
    const point = { x: Math.round(bounds.x + bounds.width / 2), y: Math.round(bounds.y + 14) };
    const cdp = await page.context().newCDPSession(page);
    const panel = page.getByRole("dialog", { name: "Действия с сообщением" });
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point] });
    try { await panel.waitFor(); }
    finally { await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] }); }
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(resolve)));
    assert.ok(await panel.isVisible(), "Releasing a long press must leave message actions open");
    assert.equal(await page.locator("#composer .attached").count(), 0);
    const reply = panel.getByRole("button", { name: "Ответить", exact: true });
    assert.ok(await reply.evaluate(button => button === document.activeElement), "Touch release must preserve the initial menu focus");
    const forward = panel.getByRole("button", { name: "Переслать", exact: true });
    assert.equal(await panel.locator("button:hover:not(:focus-visible)").evaluateAll(buttons => buttons.some(button => getComputedStyle(button).backgroundColor !== "rgba(0, 0, 0, 0)")), false, "Touch release leaves no command highlighted");
    const forwardBackground = () => forward.evaluate(async button => {
      await Promise.allSettled(button.getAnimations().map(animation => animation.finished));
      return getComputedStyle(button).backgroundColor;
    });
    assert.equal(await forwardBackground(), "rgba(0, 0, 0, 0)", "A released finger must not leave the command underneath highlighted");
    if (!mobileInput) {
      await forward.hover();
      assert.notEqual(await forwardBackground(), "rgba(0, 0, 0, 0)", "Moving a mouse must restore hover on a hybrid device");
    }
    await use(reply, mobileInput);
    await panel.waitFor({ state: "hidden" });
    await page.locator("#composer .attached").waitFor();
    assert.deepEqual(errors, []);
    console.log("Touch release keeps the menu neutral until a separate action", mobileInput ? "mobile" : "hybrid");
  } finally { await page.close(); }
}

async function readOnlyMessageActions(browser, observer) {
  const { page, controls, chats, errors } = await fixture(browser, false);
  try {
    if (observer) controls.profile = { role: "Наблюдатель" };
    else chats[0].readOnly = true;
    await loaded(page);
    await page.locator("#thread .bubble").first().press("Enter");
    const panel = page.getByRole("dialog", { name: "Действия с сообщением" });
    assert.ok(await panel.isVisible());
    assert.equal(await panel.getByRole("button", { name: "Ещё реакции" }).count(), 0);
    assert.ok(await panel.getByRole("button", { name: "Копировать текст" }).isEnabled());
    assert.ok(await panel.getByRole("button", { name: "Выделить", exact: true }).isEnabled());
    assert.deepEqual(errors, []);
    console.log("Read-only message actions retain copying and selection", observer ? "observer" : "read-only thread");
  } finally { await page.close(); }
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
      await page.evaluate(async id => {
        setBeChatTheme(id);
        const transitions = document.getAnimations().filter(animation =>
          animation instanceof CSSTransition && Number.isFinite(animation.effect?.getComputedTiming().endTime));
        await Promise.allSettled(transitions.map(animation => animation.finished));
      }, theme);
      assert.equal(await page.locator("html").getAttribute("data-chat-theme"), theme);
      const surfaces = await page.evaluate(() => {
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = 1;
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        function luminance(background, foreground, opacity) {
          ctx.clearRect(0, 0, 1, 1);
          ctx.fillStyle = background;
          ctx.fillRect(0, 0, 1, 1);
          if (foreground) {
            ctx.globalAlpha = opacity;
            ctx.fillStyle = foreground;
            ctx.fillRect(0, 0, 1, 1);
            ctx.globalAlpha = 1;
          }
          const rgb = [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3)
            .map(v => (v /= 255) <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4);
          return rgb[0] * .2126 + rgb[1] * .7152 + rgb[2] * .0722;
        }
        return [".msg.in .bubble", ".msg.out .bubble", ".top", ".composebox", ".day",
          ".msg.in .meta", ".msg.out .meta", ".msg.out .delivery-state"].map(selector => {
          const element = document.querySelector(selector);
          const style = getComputedStyle(element);
          const metadata = element.closest(".meta");
          const background = getComputedStyle(metadata ? element.closest(".bubble") : element).backgroundColor;
          const opacity = Number(getComputedStyle(metadata || element).opacity);
          const values = [luminance(background, style.color, opacity), luminance(background)].sort((a, b) => a - b);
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

async function profileSettings(browser, width, height, touch) {
  const { page, errors, controls } = await fixture(browser, touch);
  const size = width + "x" + height;
  const settings = page.getByRole("dialog", { name: "Настройки", exact: true });
  const profile = page.getByRole("dialog", { name: "Мой профиль", exact: true });
  const openProfiles = settings.getByRole("button", { name: /Мои профили/ });
  const back = profile.getByRole("button", { name: "Назад", exact: true });
  const retry = profile.getByRole("button", { name: "Повторить загрузку", exact: true });
  const telegram = profile.getByRole("button", { name: "Telegram", exact: true });
  const max = profile.getByRole("button", { name: "MAX", exact: true });
  const focusIs = locator => locator.evaluate(element => element === document.activeElement);
  const requestFor = channel => response => {
    const url = new URL(response.url());
    return url.pathname === "/api/account-profile" && url.searchParams.get("channel") === channel;
  };
  const failed = { status: 503, json: { error: "Нет связи с сервисом" } };
  const success = { json: { name: "QA Operator" } };
  await page.route("**/api/account-profile?*", route => route.fulfill(success));
  try {
    await page.setViewportSize({ width, height });
    await loaded(page);
    if (await act(page, "back").isVisible()) await use(act(page, "back"), touch);
    await act(page, "settings").press("Enter");
    await settings.locator(".provider-row").first().waitFor();
    const details = Promise.withResolvers();
    await page.route("**/api/account-profile?*", async route => route.fulfill(await details.promise), { times: 1 });
    await openProfiles.press("Enter");
    await telegram.focus();
    await profile.getByRole("status").filter({ hasText: "Загружаем профиль…" }).waitFor();
    details.resolve(success);
    await profile.getByRole("heading", { name: "QA Operator" }).waitFor();
    await shot(page, "matrix-profile-focus-" + size);
    assert.ok(await focusIs(telegram), "a profile response preserves channel focus at " + size);
    await back.press("Enter");
    await settings.locator(".provider-row").first().waitFor();
    assert.ok(await focusIs(openProfiles), "Back restores the profile opener at " + size);

    controls.accountsFail = true;
    await openProfiles.press("Enter");
    await page.getByText("Нет связи с сервисом", { exact: true }).waitFor();
    await shot(page, "matrix-profile-error-" + size);
    assert.ok(await profile.getByRole("alert").isVisible(), "account list errors belong to the profile screen");
    assert.ok(await focusIs(retry), "the list error puts keyboard focus on retry");
    controls.accountsFail = false;
    await retry.press("Enter");
    await profile.getByRole("heading", { name: "QA Operator" }).waitFor();

    const lateMax = Promise.withResolvers();
    let maxResponse = failed;
    await page.route("**/api/account-profile?*", async route => {
      if (!requestFor("MAX")(route.request())) return route.fallback();
      await route.fulfill(await maxResponse);
    });
    controls.accountsResponse = route => route.fulfill({ json: [
      { channel: "Telegram", ready: true }, { channel: "MAX", ready: true },
    ] });
    await back.press("Enter");
    await openProfiles.press("Enter");
    await profile.getByRole("heading", { name: "QA Operator" }).waitFor();
    await max.press("Enter");
    await profile.getByRole("alert").getByText("Нет связи с сервисом", { exact: true }).waitFor();
    assert.ok(await focusIs(max), "a profile detail error preserves channel focus");
    maxResponse = { json: { name: "QA Operator MAX" } };
    await retry.press("Enter");
    await profile.getByRole("heading", { name: "QA Operator MAX" }).waitFor();
    maxResponse = lateMax.promise;
    const lateRequest = page.waitForRequest(requestFor("MAX"));
    await max.press("Enter");
    await lateRequest;
    await back.press("Enter");
    await settings.locator(".provider-row").first().waitFor();
    const lateReply = page.waitForResponse(requestFor("MAX"));
    lateMax.resolve({ json: { name: "Запоздалый профиль MAX" } });
    await (await lateReply).finished();
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.ok(await settings.isVisible());
    assert.ok(await focusIs(openProfiles), "a late response does not take focus after Back");
    assert.equal(await page.getByText("Запоздалый профиль MAX").count(), 0);
    const section = settings.getByRole("combobox", { name: "Раздел настроек" });
    if (await section.isVisible()) await section.selectOption("themes");
    else await settings.getByRole("button", { name: "Оформление", exact: true }).press("Enter");
    await settings.getByRole("heading", { name: "Оформление", exact: true }).waitFor();
    await openProfiles.press("Enter");
    await profile.getByRole("heading", { name: "QA Operator" }).waitFor();
    await back.press("Enter");
    await settings.getByRole("heading", { name: "Оформление", exact: true }).waitFor();
    assert.ok(await focusIs(openProfiles));
    assert.deepEqual(errors, []);
    console.log("Profile loading focus, retry, late response and Back passed", size);
  } finally { await page.close(); }
}

async function landscapeComposerTargets(browser, width, height, touch) {
  const { page, errors } = await fixture(browser, touch);
  const size = width + "x" + height;
  try {
    await page.setViewportSize({ width, height });
    await loaded(page);
    await use(page.locator(".chatrow").first(), touch);
    const buttons = ["message", "note", "templates"].map(name => act(page, name));
    const sizes = await Promise.all(buttons.map(button => button.boundingBox()));
    const history = await page.locator("#thread").boundingBox();
    await shot(page, "matrix-composer-" + size);
    console.log("Composer targets and history", size, sizes.map(box => Math.round(box.height)), Math.round(history.height));
    if (touch) {
      assert.ok(sizes.every(box => box.height >= 44), "short touch viewport needs 44px targets");
      assert.ok(history.height >= 96, "history must leave room for a message in a short viewport");
      assert.ok(sizes.every((box, i) => i === 0 || sizes[i - 1].x + sizes[i - 1].width <= box.x));
      for (const i of [1, 0, 2]) {
        const { x, y, width: targetWidth } = await buttons[i].boundingBox();
        await page.touchscreen.tap(x + targetWidth / 2, y + 3);
        if (i !== 2) assert.equal(await buttons[i].getAttribute("aria-pressed"), "true");
      }
      await page.getByRole("dialog", { name: "Шаблоны сообщений" }).waitFor();
    } else {
      assert.ok(sizes.every(box => box.height >= 24), "mouse controls meet minimum target height");
    }
    assert.deepEqual(errors, []);
  } finally { await page.close(); }
}

async function profileAndComposer(browser) {
  for (const size of [[1440, 900, false], [320, 568, true], [390, 844, true], [667, 320, true]]) {
    await profileSettings(browser, ...size);
  }
  for (const size of [[1440, 900, false], [390, 844, true], [667, 320, true]]) {
    await landscapeComposerTargets(browser, ...size);
  }
}

async function documentPreview(browser, touch) {
  const file = { id: "test-workbook", name: "Поступления за декабрь и сверка по договорам.xlsx" };
  const original = fs.readFileSync(path.join(__dirname, "fixtures/workbook-qa.xlsx"));
  // WebKitGTK also reports filenames with spaces normalized to underscores.
  const downloadNames = [file.name];
  if (channel === "webkit" && process.platform === "linux") {
    downloadNames.push(file.name.replaceAll(" ", "_"));
  }
  const server = createServer((request, response) => {
    const route = request.url.split("?")[0];
    if (route === "/api/files/test-workbook") {
      if (request.headers.authorization !== "Bearer " + "t".repeat(43)) {
        return response.writeHead(401).end();
      }
    } else if (route !== "/test-workbook") return response.writeHead(404).end();
    response.writeHead(200, {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": "attachment; filename*=UTF-8''" + encodeURIComponent(file.name),
      "Content-Length": original.length,
    }).end(original);
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const origin = "http://127.0.0.1:" + server.address().port;
  const { page, errors, chats } = await fixture(browser, touch, touch ? "ocean" : "dark", true, origin);
  try {
    if (touch) await page.setViewportSize({ width: 320, height: 568 });
    const other = { id: "other-workbook", name: "Другая книга.xlsx" };
    chats[0].messages.at(-1).files = [file, other];
    let attempts = 0;
    let delayPreview = false;
    let release, complete;
    const finished = new Promise(resolve => { complete = resolve; });
    const resume = new Promise(resolve => { release = resolve; });
    await page.route("**/api/workbook/test-workbook*", async route => {
      attempts++;
      if (attempts === 1) return route.fulfill({ status: 503, json: { error: "Предпросмотр занят" } });
      if (attempts === 2) return route.fulfill({ status: 503, contentType: "text/html", body: "<html>Unavailable</html>" });
      if (delayPreview) {
        await resume;
        await route.fulfill({ status: 503, json: { error: "Запоздалый ответ" } }).catch(() => {});
        complete();
        return;
      }
      return route.fallback();
    });
    await page.route("**/api/workbook/other-workbook*", route => route.fulfill({
        path: path.join(__dirname, "fixtures/workbook-preview.pdf"),
        headers: {
          "Content-Type": "application/pdf",
          "X-Workbook-Sheets": Buffer.from(JSON.stringify(["Другой первый лист", "Другой второй лист"])).toString("base64url"),
        },
    }));
    await loaded(page, origin);
    if (touch) await page.locator(".chatrow").first().tap();
    const attachment = page.locator('[data-file="test-workbook"]');
    if (touch) await attachment.tap();
    else await attachment.press("Enter");
    assert.equal(await page.getByRole("dialog", { name: "Действия с сообщением" }).isVisible(), false);
    const header = page.locator("#file-preview header");
    const viewer = page.getByRole("dialog", { name: /Поступления за декабрь/ });
    const retry = viewer.getByRole("button", { name: "Повторить загрузку" });
    const downloadAction = header.getByRole("button", { name: "Скачать файл" });
    for (const attempt of [1, 2]) {
      await retry.waitFor();
      assert.equal(attempts, attempt);
      assert.equal(await viewer.getByText("Предпросмотр таблицы временно недоступен.").isVisible(), true);
      assert.equal(await downloadAction.isVisible(), true);
      assert.equal(await downloadAction.isEnabled(), true);
      if (attempt === 2) {
        await shot(page, touch ? "workbook-retry-mobile" : "workbook-retry-desktop");
        if (!touch) {
          const [originalDownload] = await Promise.all([page.waitForEvent("download"), downloadAction.click()]);
          assert.deepEqual(fs.readFileSync(await originalDownload.path()), original);
          assert.equal(await retry.isVisible(), true);
        }
      }
      await use(retry, touch);
    }
    const picker = viewer.getByRole("combobox", { name: "Лист книги" });
    const query = viewer.getByRole("searchbox", { name: "Поиск по листу" });
    const search = viewer.getByRole("button", { name: "Найти" });
    const result = viewer.locator("output");
    const canvas = viewer.locator(".workbook-page canvas");
    const readable = viewer.getByRole("region", { name: "Листы таблицы" }).locator(".viewer-readable-text");
    await readable.filter({ hasText: "Invoice 100" }).waitFor({ state: "attached" });
    assert.equal(attempts, 3, "Retry requests the same workbook");
    await canvas.waitFor();
    await page.waitForFunction(() => document.querySelector("#viewer-total").textContent === "/ 2");
    await query.fill("Invoice");
    await use(search, touch);
    await result.getByText("1 из 2").waitFor();
    await shot(page, touch ? "workbook-search-320x568" : "workbook-search-1440x900");
    if (touch) {
      const room = await query.evaluate(input => {
        const styles = getComputedStyle(input);
        const context = document.createElement("canvas").getContext("2d");
        context.font = styles.font;
        const available = input.clientWidth - parseFloat(styles.paddingLeft) - parseFloat(styles.paddingRight);
        return { available, needed: Math.ceil(context.measureText(input.placeholder).width) };
      });
      console.log("Workbook search width", room);
      assert.ok(room.available >= room.needed, "The search prompt is clipped at 320 CSS pixels");
      for (const control of [picker, query, search, viewer.getByRole("button", { name: "По ширине" })]) {
        assert.ok(await inside(control));
      }
      await use(search, touch);
      await result.getByText("2 из 2").waitFor();
      await picker.selectOption("2");
      await page.waitForFunction(() => document.querySelector("#viewer-page").value === "2");
      await readable.filter({ hasText: "Receipt 200" }).waitFor({ state: "attached" });
      assert.equal(await readable.filter({ hasText: "Invoice 100" }).count(), 0);
      await query.fill("Invoice");
      await use(search, touch);
      await result.getByText("Совпадений нет").waitFor();
      await query.fill("Receipt");
      await use(search, touch);
      await result.getByText("1 из 1").waitFor();
      const portraitZoom = await viewer.locator("#viewer-scale").textContent();
      await page.setViewportSize({ width: 844, height: 390 });
      await page.waitForFunction(
        zoom => parseInt(document.querySelector("#viewer-scale").textContent) > parseInt(zoom),
        portraitZoom,
      );
      await result.getByText("1 из 1").waitFor();
      assert.equal(await picker.inputValue(), "2");
      console.log("Workbook fit after rotation:", portraitZoom, "to", await viewer.locator("#viewer-scale").textContent());
      const cdp = channel === "webkit" ? null : await page.context().newCDPSession(page);
      if (cdp) {
        await cdp.send("Emulation.setSafeAreaInsetsOverride", { insets: { left: 44, right: 44, bottom: 21, top: 8 } });
        const close = header.getByRole("button", { name: "Закрыть предпросмотр" });
        const rect = await close.boundingBox();
        assert.ok(rect.x + rect.width <= 844 - 44 && rect.y >= 8);
        const fit = await viewer.getByRole("button", { name: "По ширине" }).boundingBox();
        assert.ok(fit.y + fit.height <= 390 - 21);
      }
      await shot(page, "workbook-landscape-844x390");
      await use(header.getByRole("button", { name: "Закрыть предпросмотр" }), touch);
    } else {
      await picker.selectOption("2");
      await readable.filter({ hasText: "Receipt 200" }).waitFor({ state: "attached" });
      await viewer.evaluate(dialog => {
        dialog.addEventListener("keydown", event => {
          dialog.dataset.viewerKeyConsumed = String(event.defaultPrevented);
        }, { once: true });
      });
      await picker.press("0");
      assert.equal(await viewer.getAttribute("data-viewer-key-consumed"), "false",
        "Preview shortcuts must leave the native sheet selector keyboard input intact");
      await page.keyboard.press("Escape");
      await viewer.waitFor({ state: "hidden" });
      await page.waitForFunction(() => document.activeElement?.dataset.file === "test-workbook");
      await page.keyboard.press("Enter");
      await viewer.waitFor();
      const close = header.getByRole("button", { name: "Закрыть предпросмотр" });
      assert.ok(await close.evaluate(el => el === document.activeElement));
      await page.keyboard.press("Shift+Tab");
      const action = await page.evaluate(() => document.activeElement?.getAttribute("aria-label"));
      console.log("Workbook first backward tab:", action);
      assert.equal(action, "Скачать файл", "Download action is missing from keyboard navigation");
      const [download] = await Promise.all([page.waitForEvent("download", { timeout: 10000 }), page.keyboard.press("Enter")]);
      assert.ok(downloadNames.includes(download.suggestedFilename()), download.suggestedFilename());
      assert.deepEqual(fs.readFileSync(await download.path()), original);
      await page.keyboard.press("Escape");
      await viewer.waitFor({ state: "hidden" });
      file.download = "/test-workbook";
      await loaded(page, origin);
      await attachment.click();
      const [direct] = await Promise.all([
        page.waitForEvent("download", { timeout: 10000 }),
        header.getByRole("button", { name: "Скачать файл" }).click(),
      ]);
      assert.equal(direct.url(), origin + file.download);
      assert.ok(downloadNames.includes(direct.suggestedFilename()), direct.suggestedFilename());
      assert.deepEqual(fs.readFileSync(await direct.path()), original);
      await page.keyboard.press("Escape");
    }
    await viewer.waitFor({ state: "hidden" });
    delayPreview = true;
    const pending = page.waitForRequest(request => new URL(request.url()).pathname === "/api/workbook/test-workbook");
    await use(attachment, touch);
    await pending;
    await use(header.getByRole("button", { name: "Закрыть предпросмотр" }), touch);
    await use(page.locator('[data-file="other-workbook"]'), touch);
    const nextViewer = page.getByRole("dialog", { name: other.name });
    await nextViewer.getByRole("option", { name: "Другой второй лист" }).waitFor({ state: "attached" });
    release();
    await finished;
    assert.equal(await nextViewer.getByRole("button", { name: "Повторить загрузку" }).isVisible(), false);
    await nextViewer.getByRole("combobox", { name: "Лист книги" }).selectOption("2");
    await nextViewer.locator(".viewer-readable-text").filter({ hasText: "Receipt 200" }).waitFor({ state: "attached" });
    await use(header.getByRole("button", { name: "Закрыть предпросмотр" }), touch);
    assert.deepEqual(errors, []);
    console.log("workbook", touch ? "touch layout, search and sheet selection" : "keyboard focus and download", "OK");
  } finally {
    try { await page.close(); } finally { await new Promise(resolve => server.close(resolve)); }
  }
}

function testAudio() {
  const size = 16000, bytes = Buffer.alloc(44 + size);
  bytes.write("RIFF");
  bytes.writeUInt32LE(36 + size, 4);
  bytes.write("WAVEfmt ", 8);
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(8000, 24);
  bytes.writeUInt32LE(16000, 28);
  bytes.writeUInt16LE(2, 32);
  bytes.writeUInt16LE(16, 34);
  bytes.write("data", 36);
  bytes.writeUInt32LE(size, 40);
  return bytes;
}

async function photoCaptions(browser, mode) {
  const touch = mode === "mobile";
  const { page, errors, controls, chats } = await fixture(browser, touch);
  const pictures = [
    { id: "wide", width: 900, height: 300, text: "Широкое фото", side: "in" },
    { id: "portrait", width: 600, height: 800, text: "Первая строка\n" + "Длинная подпись без расширения фото. ".repeat(5), side: "out", quote: "Предыдущая реплика" },
    { id: "square", width: 600, height: 600, text: "Квадратное фото", side: "in" },
    { id: "narrow", width: 450, height: 800, text: "ДлиннаяСтрока".repeat(12), side: "out" },
    { id: "portrait-short", asset: "portrait", width: 600, height: 800, text: "Короткая подпись", side: "out" },
    { id: "bare", width: 600, height: 800, text: "", side: "in" },
  ];
  try {
    if (touch) await page.setViewportSize({ width: 390, height: 844 });
    const data = await page.evaluate(items => Object.fromEntries(items.filter(item => !item.asset).map(item => {
      const canvas = document.createElement("canvas");
      canvas.width = item.width;
      canvas.height = item.height;
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "#1b9a91";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.strokeStyle = "#ffca62";
      ctx.lineWidth = 28;
      ctx.strokeRect(14, 14, canvas.width - 28, canvas.height - 28);
      ctx.fillStyle = "#152e49";
      ctx.beginPath();
      ctx.arc(canvas.width / 2, canvas.height / 2, Math.min(canvas.width, canvas.height) / 4, 0, Math.PI * 2);
      ctx.fill();
      return [item.id, canvas.toDataURL("image/png").split(",")[1]];
    })), pictures);
    const bytes = Object.fromEntries(Object.entries(data).map(([id, value]) => [id, Buffer.from(value, "base64")]));
    controls.attachmentResponse = (route, url) => route.fulfill({
      contentType: "image/png", body: bytes[url.pathname.split("/").at(-1)],
    });
    chats[0].messages = pictures.map(({ id, asset, text, side, quote }) => ({
      id, text, side, at, quote, quoteAuthor: quote ? "Тестовый контакт" : "", status: "read",
      files: [{ id: asset || id, name: (asset || id) + ".png", mime: "image/png", kind: "photo" }],
    }));
    let scope = page;
    if (mode === "widget") {
      await page.route("https://crm.test/**", route => route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><iframe style="width:384px;height:680px;border:0"
          src="${testOrigin}/?embed=1&entity=leads&entityId=42&crmUser=1"></iframe>
          <script>onmessage=e=>{if(e.data.type==="bechat:sso:ready")e.source.postMessage({
            type:"bechat:sso:result",ticket:"fixture",nonce:e.data.nonce},e.origin)};</script>`,
      }));
      await page.route(testOrigin + "/config.js", route => route.fulfill({
        contentType: "application/javascript", body: 'window.BECHAT_CONFIG={crmOrigin:"https://crm.test"}',
      }));
      await page.route(testOrigin + "/auth/exchange", route => route.fulfill({ json: { token: "t".repeat(43) } }));
      await page.goto("https://crm.test/");
      scope = page.frameLocator("iframe");
      await scope.locator(".chatrow").first().press("Enter");
    } else {
      await loaded(page);
      await use(page.locator(".chatrow").first(), touch);
    }

    const metrics = new Map();
    const row = id => scope.locator('#thread [data-mid="' + id + '"]');
    for (const { id } of pictures) {
      const bubble = row(id).locator(".bubble");
      const image = bubble.locator(".picture-open");
      await image.scrollIntoViewIfNeeded();
      const loadedImage = bubble.locator(".picture-open img[src]");
      await loadedImage.evaluate(el => {
        if (el.naturalWidth) return;
        return new Promise((resolve, reject) => {
          if (el.complete) return reject(new Error("Preview already failed: " + el.alt));
          el.addEventListener("load", resolve, { once: true });
          el.addEventListener("error", () => reject(new Error("Preview failed: " + el.alt)), { once: true });
        });
      }, undefined, { timeout: 5000 });
      // Decoding may complete before WebKit lays out the newly loaded thumbnail.
      await loadedImage.waitFor({state:"visible"});
      const rect = await bubble.evaluate(el => {
        const get = name => el.querySelector(name)?.getBoundingClientRect()?.toJSON();
        const photo = el.querySelector(".picture-open img");
        const box = get(".picture-open img");
        const scale = Math.min(box.width / photo.naturalWidth, box.height / photo.naturalHeight);
        const style = getComputedStyle(el);
        return {
          bubble: el.getBoundingClientRect().toJSON(),
          frame: get(".picture-open"), viewportHeight: innerHeight,
          image: { width: photo.naturalWidth * scale, height: photo.naturalHeight * scale, fit: getComputedStyle(photo).objectFit },
          caption: get(".message-caption"),
          meta: get(".meta"),
          inset: parseFloat(style.borderLeftWidth) + parseFloat(style.paddingLeft) +
            parseFloat(style.borderRightWidth) + parseFloat(style.paddingRight),
        };
      });
      metrics.set(id, rect);
      if (shots && ["wide", "portrait", "square", "narrow"].includes(id)) {
        await fs.promises.mkdir(shots, { recursive: true });
        await bubble.screenshot({path: path.join(shots, "photo-" + mode + "-" + id + ".png"), animations:"disabled"});
      }
    }
    const near = (a, b) => Math.abs(a-b) < 1;
    console.log("Photo bounds", mode, JSON.stringify([...metrics].map(([id, r]) => [
      id, r.bubble.width, r.image.width, r.image.height, r.caption?.width,
    ])));
    for (const picture of pictures) {
      const rect = metrics.get(picture.id);
      assert.equal(rect.image.fit, "contain");
      assert.ok(Math.abs(rect.image.width / rect.image.height - picture.width / picture.height) < .02,
        picture.id + ": displayed photo keeps its original ratio");
      assert.ok(near(rect.frame.width, rect.bubble.width - rect.inset),
        picture.id + ": photo frame fills the inner bubble");
      assert.ok(rect.image.width <= rect.frame.width + 1 && rect.image.height <= rect.frame.height + 1,
        picture.id + ": displayed photo fits without crop");
      if (rect.caption) {
        const heightLimit = Math.min(430, rect.viewportHeight * .54);
        const scale = Math.min(rect.frame.width / picture.width, heightLimit / picture.height);
        assert.ok(near(rect.image.width, picture.width * scale) && near(rect.image.height, picture.height * scale),
          picture.id + ": captioned photo uses the available width up to the preview height cap");
        assert.ok(near(rect.caption.x, rect.frame.x) && near(rect.caption.width, rect.frame.width), picture.id + ": caption shares frame width");
        assert.ok(near(rect.caption.top, rect.frame.bottom), picture.id + ": caption follows photo");
        assert.ok(rect.meta.top >= rect.caption.bottom, picture.id + ": metadata follows caption");
      } else {
        assert.ok(near(rect.image.width, rect.frame.width) && near(rect.image.height, rect.frame.height),
          picture.id + ": uncaptioned photo has no letterbox");
      }
      assert.ok(rect.meta.right <= rect.bubble.right && rect.meta.bottom <= rect.bubble.bottom);
    }
    assert.ok(near(metrics.get("portrait").bubble.width, metrics.get("portrait-short").bubble.width), "caption length cannot size the bubble");
    assert.ok(metrics.get("wide").image.width > metrics.get("narrow").image.width);

    const portrait = row("portrait");
    await portrait.locator(".message-caption").dblclick();
    const quote = scope.locator("#composer .attached img[src]");
    await quote.waitFor();
    const quoteBox = await quote.boundingBox();
    assert.ok(near(quoteBox.width, 36) && near(quoteBox.height, 36), "reply keeps its compact thumbnail");
    assert.equal(await quote.evaluate(el => el.decode().then(() => el.naturalWidth)), 600);
    if (shots) await scope.locator("#composer .attached").screenshot({
      path: path.join(shots, "photo-" + mode + "-reply.png"), animations: "disabled",
    });

    const open = portrait.getByRole("button", { name: "Открыть фото" });
    await use(open, touch);
    const viewer = scope.getByRole("dialog", { name: "portrait.png" });
    await viewer.locator("img").waitFor();
    assert.equal(await viewer.locator("img").evaluate(el => el.naturalWidth), 600);
    const download = page.waitForEvent("download");
    await use(viewer.getByRole("link", { name: "Скачать фото", exact: true }), touch);
    assert.deepEqual(await fs.promises.readFile(await (await download).path()), bytes.portrait);
    await viewer.getByRole("button", { name: "Закрыть фото", exact: true }).press("Enter");
    await viewer.waitFor({state:"hidden"});
    assert.deepEqual(errors, []);
  } finally { await page.close(); }
}

async function photoCaptionMatrix(browser) {
  const results = [];
  for (const mode of ["desktop", "mobile", "widget"]) {
    try { await photoCaptions(browser, mode); }
    catch (error) { results.push(error); }
  }
  if (results.length) throw new AggregateError(results, "Photo caption scenarios");
}

async function mediaPreview(browser, touch) {
  let musicOnline = false, mediaRequests = 0;
  const bytes = testAudio();
  const server = createServer((request, response) => {
    const url = new URL(request.url, "http://localhost");
    if (url.pathname !== "/test-media/test-music" || !musicOnline || url.searchParams.get("inline") !== "1") {
      return response.writeHead(503).end();
    }
    mediaRequests++;
    const [, first, last] = (request.headers.range || "").match(/^bytes=(\d+)-(\d*)$/) || [];
    const start = first ? Number(first) : 0;
    const end = last ? Math.min(Number(last), bytes.length - 1) : bytes.length - 1;
    response.writeHead(first ? 206 : 200, {
      "Content-Type": "audio/wav",
      "Content-Length": end - start + 1,
      "Accept-Ranges": "bytes",
      ...(first ? { "Content-Range": `bytes ${start}-${end}/${bytes.length}` } : {}),
    }).end(bytes.subarray(start, end + 1));
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const origin = "http://127.0.0.1:" + server.address().port;
  const { page, errors, controls, chats } = await fixture(browser, touch, touch ? "ocean" : "dark", true, origin);
  try {
    if (touch) await page.setViewportSize({ width: 320, height: 568 });
    const music = { id: "test-music", name: "Пробное аудио.wav", kind: "music", mime: "audio/wav" };
    const video = { id: "test-video", name: "Пробное видео.mp4", kind: "video", mime: "video/mp4" };
    const message = chats[0].messages.at(-1);
    const broken = {
      ...video, id: "test-broken-video", name: "Видео с недоступной ссылкой.mp4",
      download: "/test-media/expired?download=fixture",
    };
    message.files = [music, video, broken];
    controls.galleryItems = [{ ...music, message: message.id, at, download: "/test-media/test-music?download=fixture" }];
    await loaded(page, origin);
    if (touch) await page.locator('[data-chat="0"]').tap();
    const card = page.locator('[data-file="test-music"]');
    const musicPath = request => new URL(request.url()).pathname === "/api/files/test-music";
    const pending = Promise.withResolvers();
    controls.attachmentResponse = async (route, url) => {
      if (url.pathname !== "/api/files/test-music") return route.abort();
      await pending.promise;
      await route.fulfill({ contentType: "audio/wav", body: bytes }).catch(() => {});
    };
    const requested = page.waitForRequest(musicPath);
    await use(card, touch);
    await requested;
    const player = page.getByRole("dialog", { name: music.name });
    await player.getByText("Загружаем аудио…", { exact: true }).waitFor();
    assert.equal(await player.locator("footer").isVisible(), false);
    if (touch) assert.ok((await player.boundingBox()).height < 568 / 2);
    await shot(page, touch ? "audio-loading-320" : "audio-loading-desktop");
    const cancelled = page.waitForEvent("requestfailed", musicPath);
    await page.keyboard.press("Escape");
    await player.waitFor({ state: "hidden" });
    await cancelled;
    pending.resolve();
    if (touch) await use(act(page, "back"), true);
    await use(page.locator('[data-chat="1"]'), touch);
    await page.locator("#thread").getByText("Сообщение 1", { exact: true }).waitFor();
    assert.equal(await player.isVisible(), false);
    if (touch) await use(act(page, "back"), true);
    await use(page.locator('[data-chat="0"]'), touch);
    await use(act(page, "info"), touch);
    await use(act(page, "media"), touch);
    const gallery = page.getByRole("dialog", { name: "Файлы и медиа" });
    const audio = gallery.getByRole("button", { name: "Аудио", exact: true });
    await use(audio, touch);
    let attempts = 0;
    controls.attachmentResponse = async (route, url) => {
      if (url.pathname === "/api/files/test-video") return route.fulfill({
        path: path.join(__dirname, "fixtures/video-preview.mp4"),
        contentType: "video/mp4",
      });
      attempts++;
      return route.fulfill({ status: 503, json: { error: "Не удалось получить аудио" } });
    };
    const galleryCard = gallery.locator('[data-file="test-music"]');
    await use(galleryCard, touch);
    const retry = player.getByRole("button", { name: "Повторить загрузку" });
    await player.getByText("Не удалось получить аудио", { exact: true }).waitFor();
    assert.ok(await inside(retry));
    await shot(page, touch ? "audio-retry-320" : "audio-retry-desktop");
    musicOnline = true;
    await use(retry, touch);
    const track = player.locator("audio");
    await track.waitFor();
    await page.waitForFunction(() => document.querySelector("#file-preview audio")?.readyState >= 1);
    assert.equal(await track.evaluate(el => el.duration), 1);
    if (touch) assert.ok((await player.boundingBox()).height < 568 / 2);
    assert.equal(attempts, 1);
    assert.ok(mediaRequests > 0);
    await shot(page, touch ? "audio-ready-320" : "audio-ready-desktop");
    await page.keyboard.press("Escape");
    await player.waitFor({ state: "hidden" });
    await page.locator("#file-preview audio").waitFor({ state: "detached" });
    assert.equal(await gallery.isVisible(), true);
    assert.equal(await audio.getAttribute("aria-pressed"), "true");
    await page.waitForFunction(() => document.activeElement?.dataset.file === "test-music" &&
      document.activeElement.closest("#gallery-content") !== null);
    await page.keyboard.press("Escape");
    await gallery.waitFor({ state: "hidden" });
    await use(act(page, "detailsclose"), touch);
    await page.locator('[data-file="test-broken-video"]').waitFor({ state: "visible" });
    await page.locator('video[aria-label="Видео с недоступной ссылкой.mp4"]').waitFor({ state: "hidden" });

    const videoButton = page.locator('[data-file="test-video"]');
    await use(videoButton, touch);
    const videoDialog = page.getByRole("dialog", { name: video.name });
    const videoPlayer = page.locator("#file-preview video[playsinline]");
    await videoPlayer.waitFor({ state: "attached" });
    await page.waitForFunction(allowError => {
      const current = document.querySelector("#file-preview video");
      return (current?.readyState >= 1 && current.videoWidth > 0) || (allowError && current?.error);
    }, channel === "webkit");
    if (await videoPlayer.evaluate(element => Boolean(element.error))) {
      await videoDialog.getByText("Не удалось воспроизвести файл. Его можно скачать.").waitFor();
      assert.equal(await videoDialog.getByRole("button", { name: "Скачать файл" }).isEnabled(), true);
    }
    await shot(page, touch ? "video-ready-320" : "video-ready-desktop");
    await page.keyboard.press("Escape");
    await videoDialog.waitFor({ state: "hidden" });
    await videoPlayer.waitFor({ state: "detached" });
    assert.deepEqual(errors, []);
    console.log("media preview", touch ? "touch" : "mouse", "cancel, retry, gallery return and video fallback OK");
  } finally {
    try { await page.close(); } finally { await new Promise(resolve => server.close(resolve)); }
  }
}

async function voiceKeyboard(browser) {
  const { page, errors } = await fixture(browser, false);
  try {
    await loaded(page);
    const mic = page.getByRole("button", { name: "Записать голосовое сообщение" });
    await mic.press("Enter");
    await page.getByText("Запись закреплена", { exact: true }).waitFor();
    await page.clock.setFixedTime(new Date("2026-12-03T10:00:01Z"));
    await page.locator(".voice-strip time").getByText("0:01", { exact: true }).waitFor();
    await page.getByRole("button", { name: "Остановить и прослушать" }).press("Enter");
    const preview = page.locator(".voice-strip audio");
    await preview.waitFor();
    await page.waitForFunction(() => document.activeElement?.matches(".voice-strip audio"));
    const size = await preview.evaluate(async element => (await (await fetch(element.src)).blob()).size);
    assert.ok(size > 0);
    await page.getByRole("button", { name: "Отменить запись" }).press("Enter");
    await page.locator(".voice-strip").waitFor({ state: "detached" });
    assert.ok(await mic.evaluate(element => element === document.activeElement));
    assert.deepEqual(errors, []);
    console.log("Voice recording keyboard focus returns to preview and microphone");
  } finally { await page.close(); }
}

async function maxCode(browser, width, height, touch) {
  const { page, errors, controls } = await fixture(browser, touch, "dark", true, testOrigin, true);
  let state = {status:"new"};
  const answers = [];
  controls.accountsResponse = route => {
    if (route.request().method() === "POST") {
      const data = route.request().postDataJSON();
      assert.equal(data.channel,"MAX");
      if (data.op === "connect") {
        assert.equal(data.method,"phone");
        state = {status:"code", digits:6};
      } else {
        answers.push(data.answer);
        state = answers.length === 1 ? {status:"code",digits:6,codeRejected:true}
          : answers.length === 2 ? {status:"password"} : {ready:true,label:"QA MAX"};
      }
      return route.fulfill({ json:{ok:true} });
    }
    return route.fulfill({ json:[{channel:"MAX",...state}] });
  };
  try {
    await page.setViewportSize({width,height});
    await loaded(page);
    await use(act(page,"settings"),touch);
    await use(page.locator('[data-setting="account:MAX"]'),touch);
    const modal = page.locator("#modalbody");
    const submit = () => use(modal.locator('button[type="submit"]'),touch);
    await modal.locator('select[name="method"]').selectOption("phone");
    await modal.locator('input[name="phone"]').fill("+70000000000");
    await submit();
    const input = modal.locator("#pair-answer");
    await input.fill("111111");
    await submit();
    const warning = modal.getByRole("alert");
    await warning.waitFor();
    await shot(page, "max-code-" + width);
    assert.equal(await warning.innerText(), "MAX не принял код. Проверьте последний полученный код и введите его ещё раз.");
    await input.fill("222222");
    await page.waitForResponse(r=>r.url().endsWith("/api/accounts") && r.request().method()==="GET");
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    assert.equal(await input.inputValue(),"222222");
    await submit();
    await modal.locator('input[type=password]').fill("synthetic");
    await submit();
    await modal.getByText("Подключён",{exact:true}).waitFor();
    assert.deepEqual(answers,["111111","222222","synthetic"]);
    assert.deepEqual(errors,[]);
    console.log("MAX code retry",width);
  } finally {await page.close();}
}

async function templateDraft(browser, width, height, touch) {
  const { page, errors, controls } = await fixture(browser, touch);
  controls.templates = [{ id: "hello", title: "Статус договора", text: "{имя}, договор готов." }];
  const sent = [];
  page.on("request", r => {
    if (r.method() === "POST" && new URL(r.url()).pathname.endsWith("/messages")) sent.push(r.url());
  });
  try {
    await page.setViewportSize({width, height});
    await loaded(page);
    await use(page.locator('[data-chat="0"]'), touch);
    const editor = page.locator("#draft");
    const open = () => use(act(page, "templates"), touch);
    const choose = () => use(page.locator('[data-template="hello"]'), touch);
    const expanded = "Александра, договор готов.";
    const undo = async expected => {
      await page.keyboard.press("Control+z");
      assert.equal(await editor.textContent(), expected);
      assert.ok(await editor.evaluate(el => el === document.activeElement));
    };
    const original = "Добрый день!";
    await editor.focus();
    await page.keyboard.insertText(original);
    await open();
    await page.keyboard.press("Escape");
    assert.equal(await editor.textContent(), original);
    await editor.press("Control+a");
    await open();
    await choose();
    await page.locator("#modal").waitFor({state:"hidden"});
    await shot(page, "template-" + channel + "-" + width);
    assert.equal(await editor.textContent(), original + "\n" + expanded);
    assert.ok(await editor.evaluate(el => el === document.activeElement));
    await undo(original);
    await open();
    await choose();
    await open();
    await choose();
    assert.equal(await editor.textContent(), original + "\n" + expanded + "\n" + expanded);
    await undo(original + "\n" + expanded);
    await page.keyboard.insertText(" 🙂");
    assert.equal(await editor.textContent(), original + "\n" + expanded + " 🙂");
    await use(act(page, "note"), touch);
    assert.equal(await editor.textContent(), "");
    await use(act(page, "message"), touch);
    assert.equal(await editor.textContent(), original + "\n" + expanded + " 🙂");
    await editor.fill("");
    await open();
    await choose();
    assert.equal(await editor.textContent(), expanded);
    await undo("");
    await page.keyboard.type("prior");
    await undo("");
    await page.keyboard.insertText("   ");
    await open();
    await choose();
    assert.equal(await editor.textContent(), "   \n" + expanded);
    await undo("   ");
    const limit = "Д".repeat(4000 - expanded.length - 1);
    await editor.fill(limit);
    await open();
    await choose();
    assert.equal(await editor.textContent(), limit + "\n" + expanded);
    await open();
    await choose();
    await page.locator("#modal-status").getByText(/не помещается/).waitFor();
    await page.keyboard.press("Escape");
    assert.equal(await editor.textContent(), limit + "\n" + expanded);
    assert.deepEqual(sent, []);
    assert.deepEqual(errors, []);
  } finally { await page.close(); }
}

async function pollSettings(browser, touch) {
  const { page, errors, controls } = await fixture(browser, touch, "dark", true, testOrigin, true);
  let releaseFirst;
  const firstResult = new Promise(resolve => { releaseFirst = resolve; });
  let requests = 0;
  controls.pollResponse = async route => {
    if (++requests === 1) {
      await firstResult;
      return route.fulfill({ status: 503, json: { error: "Нет связи с сервисом" } });
    }
    if (requests === 3) {
      return route.fulfill({ status: 503, json: { error: "Нет связи с сервисом" } });
    }
    return route.fulfill({ json: { polls: [{
      title: "Тестовый опрос", until: Date.parse("2026-12-05T10:00:00Z"), total: 3,
      items: [{ label: "Первый ответ", count: 2 }],
    }] } });
  };
  try {
    await page.setViewportSize(touch ? { width: 320, height: 568 } : { width: 1440, height: 900 });
    await loaded(page);
    await use(act(page, "settings"), touch);
    if (touch) await page.getByRole("combobox", { name: "Раздел настроек" }).selectOption("polls");
    else {
      const polls = page.getByRole("button", { name: "Мои опросы" });
      await polls.focus();
      await polls.press("Enter");
    }
    const panel = page.locator("#settings-content");
    await panel.getByRole("status").getByText("Загружаем результаты опросов…").waitFor();
    await shot(page, `polls-loading-${touch ? "320" : "desktop"}`);
    releaseFirst();
    await panel.getByRole("alert").getByText("Не удалось загрузить результаты опросов.").waitFor();
    const retry = panel.getByRole("button", { name: "Повторить загрузку" });
    assert.ok(await inside(retry));
    await shot(page, `polls-error-${touch ? "320" : "desktop"}`);
    if (touch) await retry.tap();
    else {
      await retry.focus();
      await retry.press("Enter");
    }
    await panel.getByText("Тестовый опрос", { exact: true }).waitFor();
    const progress = panel.getByRole("progressbar", { name: "Доля голосов: Первый ответ" });
    assert.equal(await progress.getAttribute("value"), "67");
    assert.equal(await panel.getByRole("alert").count(), 0);
    if (!touch) assert.ok(await panel.evaluate(el => el.contains(document.activeElement)));
    assert.equal(requests, 2);
    await shot(page, `polls-ready-${touch ? "320" : "desktop"}`);
    await page.clock.fastForward(15000);
    await panel.getByRole("alert").getByText("Показаны последние полученные данные.", { exact: false }).waitFor();
    assert.equal(await progress.getAttribute("value"), "67");
    await shot(page, `polls-stale-${touch ? "320" : "desktop"}`);
    await page.clock.fastForward(15000);
    await panel.getByRole("alert").waitFor({ state: "detached" });
    assert.equal(requests, 4);
    await use(page.locator('#modal [data-act="close"]'), touch);
    await page.locator("#modal").waitFor({ state: "hidden" });
    await page.clock.fastForward(30000);
    await page.evaluate(() => fetch("/api/test-barrier"));
    assert.equal(requests, 4);
    assert.deepEqual(errors, []);
    console.log("Poll settings loading, failure, manual retry, last known results, recovery and cleanup", touch ? "touch" : "keyboard", "OK");
  } finally {
    releaseFirst();
    await page.close();
  }
}

async function pollEmpty(browser, observer) {
  const { page, controls } = await fixture(browser, false);
  if (observer) controls.profile = { role: "Наблюдатель" };
  controls.pollResponse = route => route.fulfill({ json: { polls: [] } });
  try {
    await loaded(page);
    assert.equal(await page.locator("#draft").isVisible(), !observer);
    await act(page, "settings").click();
    await page.getByRole("button", { name: "Мои опросы" }).click();
    const empty = page.locator("#settings-content").getByText("Пока нет активных опросов.", { exact: false });
    await empty.waitFor();
    assert.equal((await empty.innerText()).includes("Чтобы создать опрос"), !observer);
    console.log("Poll empty state reflects composer access", observer ? "observer" : "manager", "OK");
  } finally { await page.close(); }
}

async function attachmentFocus(browser, touch) {
  const { page, errors } = await fixture(browser, touch);
  try {
    if (touch) await page.setViewportSize({ width: 320, height: 568 });
    await loaded(page);
    if (touch) await page.locator('[data-chat="0"]').tap();
    const clip = act(page, "attach");
    const checkClipFocus = () => clip.evaluate(el => document.activeElement === el);
    await use(clip, touch);
    const poll = page.getByRole("menuitem", { name: "Опрос" });
    if (touch) await poll.tap();
    else {
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("ArrowDown");
      assert.ok(await poll.evaluate(el => document.activeElement === el));
      await page.keyboard.press("Enter");
    }
    await page.getByRole("dialog", { name: "Опрос" }).waitFor();
    assert.ok(await page.getByRole("textbox", { name: "Вопрос" }).evaluate(el => document.activeElement === el));
    await page.keyboard.press("Escape");
    await page.locator("#modal").waitFor({ state: "hidden" });
    assert.ok(await checkClipFocus());
    await use(clip, touch);
    const choosing = page.waitForEvent("filechooser");
    await use(page.getByRole("menuitem", { name: "Документ" }), touch);
    const chooser = await choosing;
    assert.ok(await checkClipFocus());
    await chooser.setFiles({ name: "Test.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF") });
    await page.locator(".attached").getByText("Test.pdf", { exact: false }).waitFor();
    assert.ok(await checkClipFocus());
    assert.deepEqual(errors, []);
    console.log("Attachment menu, card dismissal and file chooser restore focus", touch ? "touch" : "keyboard", "OK");
  } finally { await page.close(); }
}

async function composerLibrary(browser, touch) {
  const { page, errors, controls } = await fixture(browser, touch);
  const offsets = [];
  controls.composeMediaResponse = (route, url) => {
    const offset = Number(url.searchParams.get("offset"));
    offsets.push(offset);
    if (offsets.length % 2 === 1) return route.fulfill({ status: 503, json: { error: "Нет связи" } });
    return route.fulfill({ json: {
      items: [{ id: String(offset + 1), name: offset === 0 ? "Первая GIF" : "Вторая GIF" }],
      next: offset === 0 ? 1 : null,
    } });
  };
  try {
    if (touch) await page.setViewportSize({ width: 320, height: 568 });
    await loaded(page);
    if (touch) await page.locator('[data-chat="0"]').tap();
    const opener = act(page, "emoji");
    await use(opener, touch);
    const library = page.getByRole("region", { name: "Эмодзи, GIF и стикеры" });
    const more = library.getByRole("button", { name: "Ещё" });
    const retry = library.getByRole("button", { name: "Повторить загрузку" });
    const unavailable = library.getByRole("status").getByText("Не удалось загрузить библиотеку");
    const first = library.getByRole("button", { name: "Первая GIF" });
    const second = library.getByRole("button", { name: "Вторая GIF" });
    const gif = library.getByRole("button", { name: "GIF", exact: true });
    if (touch) await gif.tap();
    else await gif.press("Enter");
    await unavailable.waitFor();
    if (!touch) assert.ok(await gif.evaluate(el => document.activeElement === el));
    assert.equal(await more.isVisible(), false);
    assert.ok(await inside(retry));
    await shot(page, `composer-library-error-${touch ? "320" : "desktop"}`);
    if (touch) await retry.tap();
    else {
      await retry.focus();
      await retry.press("Enter");
    }
    await first.waitFor();
    if (!touch) assert.ok(await first.evaluate(el => document.activeElement === el));
    await use(more, touch);
    await unavailable.waitFor();
    assert.ok(await first.isVisible());
    assert.equal(await more.isVisible(), false);
    await use(retry, touch);
    await second.waitFor();
    assert.ok(await first.isVisible());
    assert.deepEqual(offsets, [0, 0, 1, 1]);
    await page.keyboard.press("Escape");
    await library.waitFor({ state: "detached" });
    assert.equal(await opener.getAttribute("aria-expanded"), "false");
    assert.ok(await opener.evaluate(el => document.activeElement === el));
    assert.deepEqual(errors, []);
    console.log("Animation library retries the failed page and restores focus", touch ? "touch" : "keyboard", "OK");
  } finally { await page.close(); }
}

async function animationSelection(browser) {
  const { page, controls, errors } = await fixture(browser, false);
  let releaseFile, releaseAcknowledgment;
  const file = new Promise(resolve => { releaseFile = resolve; });
  const acknowledgment = new Promise(resolve => { releaseAcknowledgment = resolve; });
  controls.composeMediaResponse = async (route, url) => {
    if (url.pathname === "/api/library") {
      return route.fulfill({ json: { items: [{ id: "1", name: "Тестовый GIF" }], next: null } });
    }
    if (url.pathname === "/api/library/file") {
      assert.equal(url.searchParams.get("type"), "gif");
      await file;
      return route.fulfill({ contentType: "image/gif", body: Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64") });
    }
    if (url.pathname === "/api/files") {
      assert.equal(route.request().headers()["x-bechat-media"], "gif");
      return route.fulfill({ json: { id: "synthetic-gif", name: "Test.gif" } });
    }
    await acknowledgment;
    return route.fulfill({ json: {} });
  };
  try {
    await loaded(page);
    await page.locator('#thread [data-mid="0-0"] .bubble').dblclick();
    await page.locator("#composer .attached").waitFor();
    await act(page, "emoji").click();
    const library = page.getByRole("region", { name: "Эмодзи, GIF и стикеры" });
    await library.getByRole("button", {name:"GIF",exact:true}).click();
    const item = library.getByRole("button", { name: "Тестовый GIF" });
    const fetching = page.waitForRequest(req => new URL(req.url()).pathname === "/api/library/file");
    await item.click();
    await fetching;
    await library.getByRole("button", { name: "Стикеры" }).click();
    const sending = page.waitForRequest(req => req.method() === "POST" && new URL(req.url()).pathname.endsWith("/messages"));
    releaseFile();
    const sent = await sending;
    assert.equal(new URL(sent.url()).pathname, "/api/chats/0/messages");
    assert.equal(sent.postDataJSON().file.kind, "gif");
    assert.equal(sent.postDataJSON().replyTo, "0-0");
    await page.locator('[data-chat="1"]').click();
    await page.locator("#thread").getByText("Сообщение 1", { exact: true }).waitFor();
    await act(page, "emoji").click();
    await library.getByRole("button", {name:"GIF",exact:true}).click();
    await item.waitFor();
    const refreshed = page.waitForResponse(res => new URL(res.url()).pathname === "/api/state");
    releaseAcknowledgment();
    await (await refreshed).finished();
    assert.ok(await item.isVisible());
    assert.deepEqual(errors, []);
    console.log("Delayed animation keeps its kind and quote and leaves another chat's picker open");
  } finally {
    releaseFile();
    releaseAcknowledgment();
    await page.close();
  }
}

async function embeddedLibraryEscape(browser) {
  const { page, errors, controls } = await fixture(browser, false);
  controls.composeMediaResponse = route => route.fulfill({ json: { items: [], next: null } });
  await page.route("https://crm.test/**", route => route.fulfill({
    contentType: "text/html",
    body: `<!doctype html><output id="closes">0</output>
      <iframe style="width:100%;height:760px" src="${testOrigin}/?embed=1&workspace=1&crmUser=1"></iframe>
      <script>
        onmessage=e=>{
          if (e.data.type==="bechat:sso:ready") e.source.postMessage({type:"bechat:sso:result",ticket:"fixture",nonce:e.data.nonce},e.origin);
          if (e.data.type==="bechat:panel:close") closes.value=String(Number(closes.value)+1);
        };
      </script>`,
  }));
  await page.route(testOrigin + "/config.js", route => route.fulfill({
    contentType: "application/javascript", body: 'window.BECHAT_CONFIG={crmOrigin:"https://crm.test"}',
  }));
  await page.route(testOrigin + "/auth/exchange", route => route.fulfill({ json: { token: "t".repeat(43) } }));
  try {
    await page.goto("https://crm.test/");
    const frame = page.frameLocator("iframe");
    const opener = frame.locator('[data-act="emoji"]');
    await opener.click();
    const library = frame.getByRole("region", { name: "Эмодзи, GIF и стикеры" });
    await library.waitFor();
    await page.keyboard.press("Escape");
    await library.waitFor({ state: "detached" });
    assert.ok(await opener.evaluate(el => document.activeElement === el));
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => Number(document.getElementById("closes").value) >= 1);
    assert.equal(await page.locator("#closes").innerText(), "1");
    assert.deepEqual(errors, []);
    console.log("Escape closes the animation library before the enclosing CRM panel");
  } finally { await page.close(); }
}

async function libraryPlacement(browser) {
  const { page, controls, errors } = await fixture(browser, true);
  controls.composeMediaResponse = (route, url) => {
    const offset = Number(url.searchParams.get("offset"));
    return route.fulfill({ json: {
      items: Array.from({ length: 18 }, (_, i) => ({ id: String(offset + i), name: "GIF " + (offset + i) })),
      next: offset ? null : 18,
    } });
  };
  try {
    await loaded(page);
    await page.locator('[data-chat="0"]').tap();
    await act(page, "emoji").tap();
    const library = page.getByRole("region", { name: "Эмодзи, GIF и стикеры" });
    const dismiss = library.getByRole("button", { name: "Закрыть" });
    await library.getByRole("button", {name:"GIF",exact:true}).tap();
    const input = library.getByRole("searchbox", { name: "Поиск GIF" });
    await library.getByRole("button", { name: "GIF 0", exact: true }).waitFor();
    assert.ok(await inside(dismiss));
    const query = page.waitForResponse(res => new URL(res.url()).searchParams.get("q") === "тест");
    await input.fill("Тест");
    await (await query).finished();
    await page.setViewportSize({ width: 390, height: 844 });
    assert.ok(await inside(dismiss));
    assert.equal(await input.inputValue(), "Тест");
    assert.ok(await input.evaluate(el => document.activeElement === el));
    assert.ok(await page.locator(".composebox").evaluate(el => el.clientWidth > 320));
    await page.setViewportSize({ width: 844, height: 390 });
    const more = library.getByRole("button", { name: "Ещё" });
    await more.waitFor();
    assert.ok(await inside(dismiss));
    assert.ok(await inside(more));
    await page.setViewportSize({ width: 320, height: 320 });
    assert.ok(await inside(dismiss));
    assert.ok(await inside(input));
    assert.ok(await inside(more));
    const grid = library.locator(".animation-grid");
    assert.ok(await grid.evaluate(el => el.clientHeight >= 32 && el.scrollHeight > el.clientHeight));
    await more.tap();
    await library.getByRole("button", { name: "GIF 18", exact: true }).waitFor();
    await shot(page, "composer-library-320x320");
    await page.keyboard.press("Escape");
    await library.waitFor({ state: "detached" });
    assert.deepEqual(errors, []);
    console.log("Library keeps the query across rotation and stays usable in short viewports");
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

async function aiDraftPreview(browser) {
  const {httpFixture}=await import("./http-fixture.mjs");
  const server=await httpFixture(undefined,{deals:true,cloudflare:true});
  try {
    const saved = await server.internalCloudflare("PUT", {
      accountId: "a".repeat(32), apiToken: "synthetic-cloudflare-token-for-ci",
    });
    assert.equal(saved.status, 200);
    const api=await server.login(33);
    const messages=Array.from({length:50},(_,i)=>({
      id:"ai-draft-"+i,at:new Date(Date.UTC(2026,11,4,10,i)).toISOString(),
      side:i%2?"out":"in",status:"sent",text:i===48?"Договор проверят через неделю.":"Обсуждение договора "+i,
    }));
    server.db.prepare("INSERT INTO chats VALUES(?,?,?,?,?)").run(
      "0","Telegram","qa","amo:501:33",JSON.stringify({name:"QA",phone:"+79990000001"}),
    );
    const insert=server.db.prepare("INSERT INTO messages VALUES(?,?,?,?)");
    for(const message of messages)insert.run(message.id,"0",null,JSON.stringify(message));

    for (const touch of [false,true]) {
      const {page,controls,chats}=await fixture(browser,touch);
      controls.profile={aiDrafts:true};
      chats[0].messages=messages;
      try {
        if(touch) await page.setViewportSize({width:390,height:844});
        let release;
        const pending = new Promise(resolve => { release = resolve; });
        await page.route("**/api/chats/0/draft-suggestion*",async route=>{
          assert.deepEqual(route.request().postDataJSON(),{});
          await pending;
          const result=await api("chats/0/draft-suggestion?lead=102",{});
          return route.fulfill({json:result});
        });
        await loaded(page);
        await use(page.locator('[data-chat="0"]'),touch);
        const lightning = page.getByRole("button", { name: "Предложить ответ" });
        assert.ok(await inside(lightning));
        await use(lightning,touch);
        await page.getByText("Думаю",{exact:true}).waitFor();
        assert.ok(await lightning.isDisabled());
        await shot(page,"thinking-"+(touch?"mobile":"desktop"));
        release();
        await page.waitForFunction(()=>document.querySelector("#draft")?.textContent==="Есть новости по договору?)");
        assert.equal(await page.locator(".draft-thinking").count(),0);
        assert.equal(await page.locator("#modalbody textarea").count(),0);
        await shot(page,"ai-draft-inline-"+(touch?"mobile":"desktop"));
        let finishLate;
        const delayed = new Promise(resolve => { finishLate = resolve; });
        await page.route("**/api/chats/0/draft-suggestion*",async route=>{
          await delayed;
          await route.fulfill({json:{text:"Устаревшее предложение"}});
        });
        await use(lightning,touch);
        await page.locator(".draft-thinking").waitFor();
        await page.locator("#draft").fill("Пишу свой ответ");
        const response = page.waitForResponse(r=>r.url().includes("/draft-suggestion"));
        finishLate();
        await response;
        assert.equal(await page.locator("#draft").textContent(),"Пишу свой ответ");
        assert.ok(await lightning.isEnabled());
      } finally {await page.close();}
    }
    const requests=fs.readFileSync(server.events,"utf8").trim().split("\n").map(line=>JSON.parse(line));
    assert.equal(requests.length,2);
    for(const {history} of requests)assert.deepEqual(history.map(entry=>entry.text),messages.map(message=>message.text));
  } finally {await server.close();}
}

async function historyRetry(browser) {
  for (const touch of [false,true]) {
    const {page,chats,controls,errors}=await fixture(browser,touch);
    try {
      if(touch) await page.setViewportSize({width:390,height:844});
      const all=Array.from({length:470},(_,i)=>({...chats[0].messages[0],id:"record-"+i,text:"Record "+i}));
      const requests=[];
      let release;
      controls.history=async url=>{
        const limit=Number(url.searchParams.get("limit"));
        if(url.searchParams.has("threads"))return {json:{chats:[]}};
        if(limit>200) {
          requests.push(limit);
          if(requests.length===1)return {status:503,json:{error:"Temporary failure"}};
          if(requests.length===3) {
            await new Promise(resolve=>{release=resolve;});
            return {status:503,json:{error:"Late failure"}};
          }
        }
        chats[0].messages=all.slice(-limit);
        chats[0].hasEarlier=true;
      };
      await loaded(page);
      if(touch) await page.locator('[data-chat="0"]').tap();
      const thread=page.locator("#thread");
      const count=()=>thread.locator(".msg").count();
      await page.waitForFunction(()=>document.querySelectorAll("#thread .msg").length===200);
      const top=()=>thread.evaluate(el=>el.scrollTop);
      await thread.evaluate(el=>{el.scrollTop=0;});
      const retry=thread.locator('[data-act="earlier"]');
      await page.waitForFunction(()=>!document.querySelector(".chatrow") || document.querySelector('[data-act="earlier"]')?.dataset.retry);
      assert.equal(await count(),200);
      assert.ok(await page.locator(".chatrow").count()>1);
      assert.equal(await top(),0);
      const anchor=thread.locator('[data-mid="record-270"]');
      const y=(await anchor.boundingBox()).y;
      await use(retry,touch);
      await page.waitForFunction(()=>document.querySelectorAll("#thread .msg").length===400);
      assert.deepEqual(requests,[400,400]);
      assert.ok(Math.abs((await anchor.boundingBox()).y-y)<1);
      const pending=page.waitForRequest(r=>new URL(r.url()).searchParams.get("limit")==="600");
      assert.equal(await retry.getAttribute("data-retry"),null);
      await thread.evaluate(el=>{el.scrollTop=0;});
      await pending;
      if(touch) await act(page,"back").click();
      await use(page.locator('[data-chat="1"]'),touch);
      await thread.locator('[data-mid="1-0"]').waitFor();
      const done=page.waitForResponse(r=>r.status()===503);
      release();
      await done;
      await page.waitForLoadState("domcontentloaded");
      await thread.locator('[data-mid="1-0"]').waitFor();
      assert.equal(await retry.count(),0);
      assert.deepEqual(errors,[]);
      console.log("history retry and chat switch",page.viewportSize());
    } finally {await page.close();}
  }
}

(async () => {
  const args = channel === "chrome" ? ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"] : [];
  const browser = channel === "webkit" ? await webkit.launch() : await chromium.launch({ channel, args });
  try {
    console.log("browser", channel, browser.version());
    const webCheck = async () => {
      for (const [w,h,t] of [[1440,900,false],[390,844,true],[320,568,true]]) {
        await templateDraft(browser,w,h,t);
        await maxCode(browser,w,h,t);
      }
      await require("./browser-web-check.cjs")(browser,{fixture,loaded,use,act,shot});
    };
    if (process.env.BECHAT_WEB_CHECK === "1") return await webCheck();
    if (process.env.BECHAT_AI_DRAFT_ONLY === "1") return await aiDraftPreview(browser);
    if (process.env.BECHAT_UX_WORKBOOK_ONLY === "1") {
      await documentPreview(browser, false);
      await documentPreview(browser, true);
      return;
    }
    const checkContactCard = () => require("./browser-contact-card.cjs")(browser,{fixture,loaded,use});
    if (process.env.BECHAT_CONTACT_CARD_ONLY === "1") return await checkContactCard();

    if (process.env.BECHAT_HISTORY_ONLY === "1") return await historyRetry(browser);
    const archiveRecovery = () => require("./browser-archive-recovery.cjs")(browser,{fixture,loaded,use,shot});
    if (process.env.BECHAT_ARCHIVE_ONLY === "1") return await archiveRecovery();

    await aiDraftPreview(browser);
    await archiveRecovery();
    await checkContactCard();
    await historyRetry(browser);
    if (process.env.BECHAT_UX_PHOTO_ONLY === "1") return await photoCaptionMatrix(browser);
    if (process.env.BECHAT_UX_PROFILE_COMPOSER_ONLY === "1") return await profileAndComposer(browser);
    await entry(browser);
    if (!survey) {
      await messageActionsKeyboard(browser);
      if (channel === "chrome") {
        await messageActionsTouch(browser, true);
        await messageActionsTouch(browser, false);
      }
      await readOnlyMessageActions(browser, true);
      await readOnlyMessageActions(browser, false);
      await deliveryReceipts(browser, false);
      await deliveryReceipts(browser, true);
      await stableChatSelection(browser, false);
      await stableChatSelection(browser, true);
      await mediaPreview(browser, false);
      await photoCaptionMatrix(browser);
      await mediaPreview(browser, true);
      await documentPreview(browser, false);
      await documentPreview(browser, true);
      await recoveryAndFocus(browser);
      await profileAndComposer(browser);
      await webCheck();
      await pollSettings(browser, false);
      await pollSettings(browser, true);
      await pollEmpty(browser, false);
      await pollEmpty(browser, true);
      await attachmentFocus(browser, false);
      await attachmentFocus(browser, true);
      await composerLibrary(browser, false);
      await composerLibrary(browser, true);
      await animationSelection(browser);
      await embeddedLibraryEscape(browser);
      await libraryPlacement(browser);
      if (channel === "chrome") await voiceKeyboard(browser);
    }
    await viewports(browser, false);
    await viewports(browser, true);
    await coverageOfThemes(browser);
  } finally { await browser.close(); }
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
