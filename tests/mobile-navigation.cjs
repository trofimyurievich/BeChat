const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const { chromium, webkit } = require("playwright");
const dist = path.resolve(process.argv[2] || "dist");
const shots = process.env.BECHAT_SHOTS;

async function fixture(browser, touch, observer = false, count = 3, team = false) {
  const p = await browser.newPage({
    viewport: { width: 1280, height: 820 },
    hasTouch: touch,
    isMobile: touch,
    reducedMotion: "reduce",
    locale: "ru-RU",
    timezoneId: "Europe/Moscow",
  });
  p.setDefaultTimeout(3500);
  const errors = [];
  p.on("pageerror", (e) => errors.push(e.message));
  const chats = Array.from({ length: count + 1 }, (_, i) => ({
    id: "c" + i,
    name: "Контакт " + i,
    channel: ["Telegram", "MAX", "SMS"][i % 3],
    archived: i === count,
    unanswered: i === 1 ? 2 : 0,
    readOnly: observer,
    messages: [
      { id: "m" + i, text: "Письмо " + i, side: "out", status: "sent", at: "2025-01-01T12:00:00Z" },
    ],
  }));
  await p.addInitScript(() => sessionStorage.setItem("bechat-session-v2", "t".repeat(43)));
  await p.route("**/*", (r) => {
    const u = new URL(r.request().url());
    if (u.host !== "chat.test") return r.abort();
    if (u.pathname === "/config.js")
      return r.fulfill({ contentType: "application/javascript", body: "window.BECHAT_CONFIG={}" });
    if (u.pathname === "/api/changes") return;
    if (u.pathname === "/api/broadcasts") return r.fulfill({ json: { batch: null, history: [] } });
    if (u.pathname === "/api/state")
      return r.fulfill({
        json: {
          profile: { name: "Тест", role: observer ? "Наблюдатель" : "Менеджер", crmUserId: "1" },
          templates: [],
          channels: [],
          options: [],
          revision: "1",
          chats,
          team,
          selected: u.searchParams.get("active") || "c0",
        },
      });
    if (u.pathname === "/api/accounts")
      return r.fulfill({
        json: ["Telegram", "MAX", "WhatsApp", "ВКонтакте"].map((channel) => ({
          channel,
          ready: false,
        })),
      });
    if (u.pathname.startsWith("/api/")) return r.fulfill({ json: { items: [] } });
    const file = path.join(dist, u.pathname.slice(1) || "index.html");
    return fs.existsSync(file) ? r.fulfill({ path: file }) : r.fulfill({ status: 404, body: "" });
  });
  await p.goto("https://chat.test/");
  await p.locator("#bechat-loading").waitFor({ state: "detached" });
  await p.locator(".chatrow").first().waitFor();
  await p.evaluate(() => document.fonts.ready);
  return { p, errors };
}

async function screenshot(p, id) {
  if (shots) await p.screenshot({ path: path.join(shots, id + ".png"), animations: "disabled" });
}

async function geometry(p) {
  return p.locator(".rail button,.channelsfoot").evaluateAll((els) =>
    els.map((el) => {
      const { x, y, width, height, right, bottom } = el.getBoundingClientRect();
      return {
        id: el.dataset.act,
        x,
        y,
        width,
        height,
        right,
        bottom,
        inside: x >= 0 && y >= 0 && right <= innerWidth && bottom <= innerHeight,
        hit: el.contains(document.elementFromPoint(x + width / 2, y + height / 2)),
      };
    }),
  );
}

async function viewport(p, width, height) {
  await p.setViewportSize({ width, height });
  await p.waitForFunction(([w, h]) => innerWidth === w && innerHeight === h, [width, height]);
}

async function checkNavigation(p, observer) {
  const boxes = await geometry(p);
  const expected = ["inbox", "archive", ...(observer ? [] : ["broadcast"]), "settings", "channels"];
  assert.deepEqual(
    boxes.map((b) => b.id),
    expected,
  );
  for (const [i, a] of boxes.entries()) {
    assert.ok(a.inside && a.hit && a.width >= 24 && a.height >= 24, JSON.stringify(a));
    for (const b of boxes.slice(i + 1)) {
      assert.ok(
        a.right <= b.x || b.right <= a.x || a.bottom <= b.y || b.bottom <= a.y,
        a.id + " overlaps " + b.id,
      );
    }
  }
  assert.ok(await p.locator("body").evaluate((el) => el.scrollWidth <= innerWidth));
}

async function portrait(browser, observer) {
  const { p, errors } = await fixture(browser, true, observer);
  const act = (id) =>
    p
      .locator('[data-act="' + id + '"]')
      .first()
      .tap();
  for (const [width, height] of [
    [320, 568],
    [390, 844],
    [412, 915],
  ]) {
    await viewport(p, width, height);
    await screenshot(p, (observer ? "observer-" : "") + width + "x" + height);
    await checkNavigation(p, observer);
    assert.equal(await p.locator('[data-act="new"]').isVisible(), false, "Workspace dialogs start from an authorized deal");
    await act("archive");
    assert.equal(await p.locator("#listtitle").innerText(), "Архив");
    assert.equal(await p.locator(".chatrow").count(), 1);
    assert.deepEqual(await p.locator("#tabs span").allTextContents(), ["1", "0"]);
    await p.locator('[data-tab="unanswered"]').tap();
    assert.match(await p.locator("#chatlist .quickempty").innerText(), /Диалогов пока нет/);
    await act("inbox");
    assert.deepEqual(await p.locator("#tabs span").allTextContents(), ["3", "1"]);
    assert.equal(await p.locator(".chatrow").count(), 3);
    for (const [id, title] of [
      ["channels", "Каналы связи"],
      ["settings", "Настройки"],
      ["broadcast", "Личная рассылка"],
    ]) {
      if (observer && id === "broadcast") continue;
      await act(id);
      await p.locator("#modal[open]").waitFor();
      assert.equal(await p.locator("#modaltitle").innerText(), title);
      if (id === "broadcast") {
        await p.locator(".recipient").first().waitFor();
        assert.equal(await p.locator(".recipient").count(), 3);
      }
      if (id === "settings") {
        await p.locator(".provider-row").first().waitFor();
        assert.equal(await p.locator(".provider-row").count(), 4);
        assert.ok(await p.locator(".settings-page").evaluate((el) => el.scrollWidth <= el.clientWidth));
      }
      await act("close");
      await p.locator("#modal").waitFor({ state: "hidden" });
    }
    await p.locator('[data-chat="c1"]').tap();
    await p.locator("#thread").getByText("Письмо 1", { exact: true }).waitFor();
    assert.equal(await p.locator("#draft").isVisible(), !observer);
    assert.equal(await p.locator(".inbox").isVisible(), false);
    await act("back");
    assert.ok(await p.locator('[data-chat="c1"]').evaluate((el) => el === document.activeElement));
    await act("feedback");
    await p.locator('[data-act="feedback-idea"]').waitFor();
    await act("feedback-back");
    assert.ok(await p.locator(".inbox").isVisible());
    console.log("portrait", width, height, observer ? "observer" : "manager", "OK");
  }
  assert.deepEqual(errors, []);
  await p.close();
}

async function workspace(browser, team) {
  const { p, errors } = await fixture(browser, true, false, 3, team);
  await p.route("https://crm.test/**", (r) =>
    r.fulfill({
      contentType: "text/html",
      body: `<meta name="viewport" content="width=device-width,initial-scale=1">
    <iframe style="position:fixed;inset:0;width:100%;height:100%;border:none" src="https://chat.test/?embed=1&workspace=1&crmUser=1"></iframe>
    <script>onmessage=e=>{if(e.data.type==='bechat:sso:ready')e.source.postMessage({type:'bechat:sso:result',ticket:'fixture',nonce:e.data.nonce},e.origin)}</script>`,
    }),
  );
  await p.route("https://chat.test/config.js", (r) =>
    r.fulfill({
      contentType: "application/javascript",
      body: 'window.BECHAT_CONFIG={crmOrigin:"https://crm.test"}',
    }),
  );
  await p.route("https://chat.test/auth/exchange", (r) =>
    r.fulfill({ json: { token: "t".repeat(43) } }),
  );
  await p.goto("https://crm.test/");
  const f = p.frameLocator("iframe");
  await f.locator(".chatrow").first().waitFor();
  await f.locator("#bechat-loading").waitFor({ state: "detached" });
  assert.equal(await f.locator("#workspace-tabs").isVisible(), team);
  for (const [width, height] of [
    [844, 390],
    [740, 320],
    [667, 375],
    [641, 360],
    [640, 360],
    [568, 320],
    [915, 412],
    [1024, 600],
  ]) {
    await viewport(p, width, height);
    const pane = p.frames().find((fr) => fr.url().startsWith("https://chat.test"));
    await pane.waitForFunction((w) => innerWidth === w, width);
    await checkNavigation(pane, false);
    const prefix = team ? "workspace-" : "mine-";
    await screenshot(p, prefix + width + "x" + height);
    const open = async (id) => {
      await f.locator('[data-chat="c' + id + '"]').tap();
      await f
        .locator("#thread")
        .getByText("Письмо " + id, { exact: true })
        .waitFor();
      assert.equal(await f.locator(".feedback-dialog").count(), 0);
      if (width <= 640) await f.locator(".mobileback").tap();
    };
    await open(1);
    await screenshot(p, prefix + width + "-tap");
    await open(2);
    await open(0);
    await f.locator("#query").tap();
    await f.locator("#query").fill("Письмо 2");
    assert.equal(await f.locator(".chatrow").count(), 1);
    assert.equal(
      await f
        .locator(".sectioncap")
        .innerText()
        .then((t) => t.toLowerCase()),
      "сообщения",
    );
    await open(2);
    await f.locator("#query").fill("");
    if (width > 640) {
      await viewport(p, 390, 844);
      await f.locator(".mobileback").tap();
      await f.locator(".inbox").waitFor();
    }
    console.log("workspace", team ? "team" : "mine", width, height, "OK");
  }
  assert.deepEqual(errors, []);
  await p.close();
}

async function desktop(browser) {
  const { p, errors } = await fixture(browser, false, false, 120);
  for (const [w, h] of [
    [1280, 820],
    [1024, 656],
    [853, 547],
    [640, 410],
  ]) {
    await viewport(p, w, h);
    if (await p.locator(".mobileback").isVisible()) await p.locator(".mobileback").click();
    await checkNavigation(p, false);
    await p.locator("[data-act=archive]").press("Enter");
    assert.equal(await p.locator(".chatrow").count(), 1);
    await p.keyboard.press("Tab");
    assert.ok(
      await p
        .locator("[data-act=broadcast]")
        .evaluate(
          (el) => el === document.activeElement && getComputedStyle(el).outlineStyle !== "none",
        ),
    );
    await p.keyboard.press("Shift+Tab");
    await p.keyboard.press("Shift+Tab");
    await p.keyboard.press("Enter");
    assert.ok(
      await p
        .locator("[data-act=inbox][aria-current=page]")
        .evaluate((el) => el === document.activeElement),
    );
    await p.keyboard.press("/");
    assert.ok(await p.locator("#query").evaluate((el) => el === document.activeElement));
    await p.keyboard.type("no results");
    await p.locator("#chatlist .quickempty").getByText("Совпадений нет",{exact:true}).waitFor();
    await p.locator("#query").fill("контакт 119");
    assert.equal(await p.locator(".chatrow").count(), 1);
    await p.locator("#query").fill("");
    await p.locator('[data-tab="unanswered"]').press("Space");
    assert.ok(
      await p
        .locator("[data-tab=unanswered][aria-pressed=true]")
        .evaluate((el) => el === document.activeElement),
    );
    assert.equal(await p.locator(".chatrow").count(), 1);
    await p.locator('[data-tab="all"]').click();
    assert.equal(await p.locator(".chatrow").count(), 120);
    await p.locator('[data-chat="c119"]').click();
    await p.locator("#thread").getByText("Письмо 119", { exact: true }).waitFor();
    if (w <= 640) await p.locator(".mobileback").click();
    await p.locator('[data-chat="c0"]').click({ button: "right" });
    await p.locator("#row-unread").click();
    await p.locator('[data-chat="c0"] .unread-dot').waitFor();
    await p.locator('[data-chat="c0"]').press("Shift+F10");
    await p.locator("#row-unread").waitFor();
    await p.keyboard.press("Escape");
    await p.locator("#modal").waitFor({ state: "hidden" });
    await p.locator('[data-chat="c0"]').click();
    assert.equal(await p.locator(".unread-dot").count(), 0);
    if (w <= 640) await p.locator(".mobileback").click();
    console.log("desktop", w, h, "OK");
  }
  assert.deepEqual(errors, []);
  await p.close();
}

async function gestures(browser) {
  const { p, errors } = await fixture(browser, true, false, 120);
  await viewport(p, 390, 844);
  const cdp = await p.context().newCDPSession(p);
  const touch = (type, x, y) =>
    cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y }] });
  await cdp.send("Emulation.setSafeAreaInsetsOverride", { insets: { bottom: 34 } });
  await p.waitForFunction(
    () => getComputedStyle(document.querySelector(".rail")).paddingBottom === "34px",
  );
  await checkNavigation(p, false);
  assert.ok((await geometry(p)).every((box) => box.bottom <= 844 - 34));
  const mutations = [];
  p.on("request", (r) => {
    if (r.method() === "PATCH") mutations.push(new URL(r.url()).pathname);
  });
  const row = p.locator('[data-chat="c1"]');
  const { x, y, width, height } = await row.boundingBox();
  await touch("touchStart", x + width / 2, y + height / 2);
  try {
    await p.locator("#row-unread").waitFor();
  } finally {
    await touch("touchEnd");
  }
  await screenshot(p, "hold-release");
  assert.deepEqual(mutations, []);
  await p.locator("#row-unread").tap();
  await row.locator(".unread-dot").waitFor();
  assert.ok(await p.locator(".inbox").isVisible());
  const list = p.locator("#chatlist");
  await list.evaluate(el => {
    el.addEventListener("scrollend", () => { el.dataset.swipeFinished = "true"; }, { once: true });
  });
  await touch("touchStart", 160, 620);
  for (let i = 1; i <= 10; i++) await touch("touchMove", 160, 620 - i * 29);
  await touch("touchEnd");
  // Chromium consumes the next tap while the native fling is still settling.
  await p.locator('#chatlist[data-swipe-finished="true"]').waitFor();
  assert.ok(await list.evaluate(el => el.scrollTop > 100));
  assert.equal(await p.locator("#modal").isVisible(), false);
  await p.locator('[data-chat="c119"]').tap();
  await p.locator("#thread").getByText("Письмо 119", { exact: true }).waitFor();
  await p.locator("#draft").fill("Черновик");
  await viewport(p, 390, 410);
  const draft = p.locator("#draft");
  assert.ok(await draft.evaluate((el) => el.getBoundingClientRect().bottom <= innerHeight - 34));
  await viewport(p, 390, 844);
  await p.locator(".mobileback").tap();
  await p.locator('[data-chat="c0"]').tap();
  assert.equal(await draft.innerText(), "");
  const bubble = p.locator("#thread .bubble").first();
  const rect = await bubble.boundingBox();
  await touch("touchStart", rect.x + rect.width / 2, rect.y + rect.height / 2);
  try {
    await p.locator("#message-menu").waitFor();
  } finally {
    await touch("touchEnd");
  }
  assert.ok(await p.locator("#message-menu").isVisible());
  await p.locator('[data-menu="reply"]').tap();
  await p.locator("#composer .attached").waitFor();
  await p.locator('[data-act="clearattach"]').tap();
  await p.locator(".mobileback").tap();
  await p.locator('[data-chat="c119"]').tap();
  assert.equal(await draft.innerText(), "Черновик");
  await p.locator(".mobileback").tap();
  await p.locator('[data-act="settings"]').tap();
  await p.getByRole("combobox", { name: "Раздел настроек" }).selectOption("themes");
  await p.locator(".palette summary").first().tap();
  await p.locator('[data-choose-theme="cosmos"]').tap();
  assert.equal(await p.locator("html").getAttribute("data-chat-theme"), "cosmos");
  await p.locator('[data-choose-theme="undo"]').tap();
  assert.equal(await p.locator("html").getAttribute("data-chat-theme"), "dark");
  await p.locator('#modal [data-act="close"]').tap();
  assert.deepEqual(errors, []);
  await viewport(p, 844, 390);
  await cdp.send("Emulation.setSafeAreaInsetsOverride", {
    insets: { bottom: 21, left: 44, right: 44 },
  });
  await checkNavigation(p, false);
  assert.ok((await geometry(p)).every((box) => box.x >= 44 && box.right <= 800 && box.bottom <= 369));
  console.log("touch hold, swipe, safe area, draft, theme OK");
  await p.close();
}

(async () => {
  const channel = process.env.BECHAT_BROWSER || "chrome";
  const browser = channel === "webkit" ? await webkit.launch() : await chromium.launch({ channel });
  try {
    console.log("Browser", channel, browser.version());
    for (const observer of [false, true]) await portrait(browser, observer);
    for (const team of [false, true]) await workspace(browser, team);
    await desktop(browser);
    if (channel !== "webkit") await gestures(browser);
    else console.log("Skipped CDP-only gestures and safe-area emulation");
  } finally {
    await browser.close();
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
