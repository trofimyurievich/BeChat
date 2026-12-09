const { chromium } = require("playwright"),
  fs = require("fs"),
  path = require("path"),
  wait = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  const browser = await chromium.launch({ channel: process.env.BECHAT_BROWSER || "chrome" });
  try {
    const p = await browser.newPage({ viewport: { width: 1280, height: 820 } });
    p.setDefaultTimeout(5000);
    p.on("pageerror", (e) => console.log("ERROR", e.message));
    let batch = null, loseFinish = true;
    const calls = [],
      errors = [];
    p.on("pageerror", (e) => errors.push(e.message));
    const assert = require("node:assert/strict");
    await p.addInitScript(() => {
      if (location.hostname !== "chat.test") return;
      const check = () => {
        if (
          !document.querySelector("#bechat-loading") &&
          document.querySelector("#thread .msg") &&
          document.querySelector("#draft")?.isContentEditable &&
          document.querySelector("#draft").getClientRects().length &&
          document.querySelector("#thread .msg").getClientRects().length
        ) {
          parent.postMessage({ ready: Date.now() }, "https://crm.test");
          return;
        }
        requestAnimationFrame(check);
      };
      requestAnimationFrame(check);
    });
    await p.setContent("<p>BeChat PDF smoke test</p>");
    const pdf = await p.pdf();
    const voice = Buffer.alloc(8044);
    voice.write("RIFF");
    voice.writeUInt32LE(voice.length - 8, 4);
    voice.write("WAVEfmt ", 8);
    voice.writeUInt32LE(16, 16);
    voice.writeUInt16LE(1, 20);
    voice.writeUInt16LE(1, 22);
    voice.writeUInt32LE(8000, 24);
    voice.writeUInt32LE(16000, 28);
    voice.writeUInt16LE(2, 32);
    voice.writeUInt16LE(16, 34);
    voice.write("data", 36);
    voice.writeUInt32LE(8000, 40);
    await p.route("**/*", async (r) => {
      const u = new URL(r.request().url()),
        f = u.pathname.slice(1) || "index.html";
      if (u.host === "crm.test")
        return r.fulfill({
          contentType: "text/html",
          body: `<style>iframe{position:fixed;inset:0;width:100%;height:100%;border:none}</style><button id="go">start</button><script>onmessage=e=>{if(e.data.ready)window.ms=e.data.ready-start;if(e.data.type==='bechat:panel:close')window.panelClose=(window.panelClose||0)+1;if(e.data.type==='bechat:theme')window.themeBackground=e.data.background;if(e.data.type==='bechat:sso:ready')e.source.postMessage({type:'bechat:sso:result',ticket:'fixture',nonce:e.data.nonce},e.origin)};go.onclick=()=>{window.start=Date.now();document.body.insertAdjacentHTML('beforeend','<iframe src="https://chat.test/?embed=1&crmUser=1&'+location.search.slice(1)+'"></iframe>')}</script>`,
        });
      if (f === "config.js")
        return r.fulfill({
          contentType: "application/javascript",
          body: 'window.BECHAT_CONFIG={crmOrigin:"https://crm.test"}',
        });
      if (f === "auth/exchange")
        return r.fulfill({ json: { token: "a".repeat(43) } });
      if (f === "api/changes") return;
      if (f === "api/files/testpdf")
        return r.fulfill({ body: pdf, contentType: "application/pdf" });
      if (f.startsWith("api/files/voice"))
        return r.fulfill({ body: voice, contentType: "audio/wav" });
      if (f.endsWith("/media") && u.searchParams.get("kind") === "documents")
        return r.fulfill({
          json: {
            items: [
              {
                id: "testpdf",
                name: "Test.pdf",
                mime: "application/pdf",
                at: "2026-11-01T12:00:00Z",
                message: "pdf",
              },
            ],
          },
        });
      if (f.endsWith("/media"))
        return r.fulfill({
          json: {
            items: [0, 1, 2, 3].map((n) => ({
              id: "image" + n,
              kind: "photo",
              mime: "image/jpeg",
              name: "Example.jpg",
              message: "m" + n,
              at: n === 3 ? "2026-09-08T14:40:00Z" : "2026-10-01T14:00:00Z",
            })),
          },
        });
      if (f.startsWith("api/files/image"))
        return r.fulfill({ path: path.resolve(process.argv[2] || "dist", "assets/field.jpg") });
      if (f === "api/broadcasts") {
        if (r.request().method() === "POST") {
          const input = r.request().postDataJSON();
          batch = { ...input, rows: input.rows.map((row, i) =>
            ({ ...row, id: "message-" + i, status: "pending" })) };
        }
        return r.fulfill({ json: { batch, history: [] } });
      }
      if (f === "api/broadcasts/finish") {
        batch = null;
        if (loseFinish) {
          loseFinish = false;
          return r.abort();
        }
        return r.fulfill({ json: { ok: true } });
      }
      if (f.endsWith("/messages")) {
        const body = r.request().postDataJSON();
        if (body.text === "Проверка отправки") {
          await wait(850);
          return r.fulfill({ json:{...body,status:"sent"} });
        }
        calls.push([f, body.id]);
        if (calls.length === 2) return r.abort();
        if (batch) batch.rows.find(row => row.id === body.id).status = "sent";
        if (calls.length === 5) return r.abort();
        return r.fulfill({ json: { id: body.id, status: "sent" } });
      }
      if (f === "api/accounts")
        return r.fulfill({
          json: ["Telegram", "MAX", "WhatsApp", "ВКонтакте"].map((channel) => ({
            channel,
            ready: channel === "WhatsApp",
          })),
        });
      if (f === "api/state") {
        let selected = u.searchParams.get("active") || "a";
        const threads = u.searchParams.get("threads")?.split(",");
        await wait(threads ? 100 : selected === "b" ? 420 : 100);
        return r.fulfill({
          json: {
            revision: "1",
            profile: {
              name: "Тестовый менеджер",
              role: "Менеджер",
              crmUserId: "1",
            },
            sharedSms: { connected: true, sender: "Тест" },
            crmOrigin: "https://crm.test",
            templates: [],
            channels: [],
            options: [],
            selected,
            chats: ["a", "b", "c"].map((id, i) => ({
              id,
              name: "Контакт " + id,
              contactId: "42",
              channel: ["Telegram", "MAX", "SMS"][i],
              hasEarlier: threads ? false : id !== selected,
              messages: ((threads ? threads.includes(id) : id === selected)
                ? ["История " + id, "Новое " + id]
                : ["Новое " + id]
              ).map((text, j) => ({
                id: id + text,
                side: "out",
                text,
                ...(i === 0 && j === 0 ? {providerReactions:[{emoji:"🤝", count:2}], reaction:"👍"} : {}),
                status: ["read", "sent", "delivered"][i],
                at: "2026-12-01T09:00:00Z",
              })),
            })),
          },
        });
      }
      if (f.startsWith("api/"))
        return r.fulfill({ json: { items: [], polls: [] } });
      let file = path.resolve(process.argv[2] || "dist", f);
      return fs.existsSync(file)
        ? r.fulfill({ path: file })
        : r.fulfill({ status: 404, body: "" });
    });
    for (const mode of ["entity=leads&entityId=1", "workspace=1"])
      for (const repeat of [false, true]) {
        await p.goto("https://crm.test/?" + mode);
        await p.click("#go");
        await p.waitForFunction(() => window.ms > 0);
        const fr = p.frameLocator("iframe"),
          frame = p
            .frames()
            .find((f) => f.url().startsWith("https://chat.test"));
        const duration = await p.evaluate(() => window.ms);
        const times = [];
        for (const id of ["b", "a", "b"]) {
          const start = performance.now();
          await fr.locator('.chatrow[data-chat="' + id + '"]').click();
          await frame.waitForFunction(id => document.querySelector("#thread").innerText.includes("История " + id), id);
          const elapsed = Math.round(performance.now()-start);
          times.push(elapsed);
        }
        console.log(mode, repeat ? "repeat" : "first", duration, times);
        if (!repeat || mode !== "workspace=1" || process.env.BECHAT_TIMING_ONLY==="1") continue;
        const smsAvatar = fr.locator('.chatrow .contact-avatar[data-channel="SMS"]');
        assert.ok(await smsAvatar.evaluate(el => {
          const badge = el.querySelector(".channel-badge");
          const style = getComputedStyle(badge);
          return badge.offsetWidth === el.clientWidth && badge.offsetHeight === el.clientHeight &&
            style.borderRadius === "50%" && style.overflow === "hidden";
        }), "SMS icon should fill the circular avatar");
        if (process.env.BECHAT_SHOTS)
          await smsAvatar.screenshot({path: path.join(process.env.BECHAT_SHOTS, "sms-avatar.png")});
        await fr.locator('.chatrow[data-chat="a"]').click();
        const slow = p.waitForRequest(r => r.url().includes("/api/state?") && new URL(r.url()).searchParams.get("active")==="b");
        await fr.locator('.chatrow[data-chat="b"]').click();
        const pending = await slow;
        await fr.locator('.chatrow[data-chat="a"]').click();
        await (await pending.response()).finished();
        await frame.waitForFunction(() => !busy);
        await fr.locator("#thread .msg").filter({hasText:"История a"}).first().waitFor();
        assert.match(await fr.locator("#thread").innerText(), /История a/);
        assert.doesNotMatch(
          await fr.locator("#thread").innerText(),
          /История b/,
        );
        assert.equal(
          await fr.locator(".contact-link").getAttribute("href"),
          "https://crm.test/contacts/detail/42",
        );
        const bubble = fr.locator("#thread .bubble").first();
        const footer = bubble.locator(".message-footer");
        assert.equal(await footer.locator(".reaction-chip").count(), 2);
        assert.equal(await footer.locator(".provider-reaction small").textContent(), "2");
        assert.ok(await footer.evaluate(el => {
          const reactions = el.querySelector(".message-reactions").getBoundingClientRect();
          const time = el.querySelector(".meta").getBoundingClientRect();
          return el.contains(el.querySelector(".message-reaction")) && time.left >= reactions.right &&
            Math.abs(time.bottom - reactions.bottom) < 2;
        }), "reactions and time should share a footer under the message");
        await bubble.press("Shift+F10");
        await fr.locator("#message-menu").waitFor();
        await frame.evaluate(() => render(false));
        assert.ok(await fr.locator("#message-menu").isVisible(), "refresh must preserve the open menu");
        await p.keyboard.press("Escape");
        await fr.locator("#message-menu").waitFor({ state: "hidden" });
        assert.ok(await bubble.evaluate(el => el === document.activeElement));
        const topButton = fr.locator("[data-act=info]");
        await topButton.focus();
        await frame.evaluate(() => render(false));
        assert.ok(await topButton.evaluate(el => el === document.activeElement));
        assert.equal(await p.evaluate(() => window.panelClose || 0), 0);
        await fr.locator("[data-act=info]").click();
        await fr.locator("[data-act=media]").click();
        await fr.locator(".visual .picture-open img[src]").first().waitFor();
        assert.equal(await fr.locator(".visual h3").count(), 2);
        await fr.locator(".visual .picture-open").first().click();
        await fr.locator("#photo-surface img").waitFor();
        assert.equal(
          await fr
            .locator("#photo-surface img")
            .evaluate((img) => img.naturalWidth),
          1350,
        );
        await fr.locator("#photo-close").click();
        await fr.locator('[data-gallery="documents:0"]').click();
        await fr.locator('[data-file="testpdf"]').click();
        await fr.getByRole("region", { name: "Страницы документа" })
          .locator(".viewer-readable-text").filter({ hasText: "BeChat PDF smoke test" })
          .waitFor({ state: "attached" });
        await fr.locator("#file-preview canvas").first().waitFor();
        await fr.locator("#viewer-close").click();
        await fr.locator("#modal [data-act=close]").click();
        await fr.locator("[data-act=detailsclose]").click();
        await frame.evaluate(() => {
          window.plays = [];
          const play = Audio.prototype.play;
          Audio.prototype.play = function () {
            window.plays.push(this.src);
            return play.call(this);
          };
          for (const id of ["voice1", "voice2"]) {
            c().messages.push({
              id,
              side: "in",
              at: "2026-12-01T12:30:00Z",
              file: {
                id,
                kind: "audio",
                name: "Voice.wav",
                mime: "audio/wav",
                download: "/api/files/" + id,
              },
            });
          }
          render();
        });
        await fr.locator(".voice-play").first().click();
        await frame.waitForFunction(() => window.plays.length === 2);
        await wait(650);
        assert.equal(await frame.evaluate(() => window.plays.length), 2);
        await fr.locator(".voice-play").first().click();
        await fr.locator(".voice-play").first().click();
        await wait(650);
        assert.equal(await frame.evaluate(() => window.plays.length), 3);
        if (process.env.BECHAT_SHOTS)
          await p.screenshot({
            path: path.join(process.env.BECHAT_SHOTS, "chat.jpg"),
          });
        await fr.locator("[data-act=settings]").first().click();
        await fr.locator(".provider-row .has-icon").first().waitFor();
        await fr.locator("#modal").evaluate(el=>Promise.all(el.getAnimations().map(anim=>anim.finished)));
        if (process.env.BECHAT_SHOTS)
          await p.screenshot({
            path: path.join(process.env.BECHAT_SHOTS, "settings.jpg"),
          });
        for (const section of ["themes", "polls", "setup", "exit", "sms"]) {
          await fr.locator('[data-section="' + section + '"]').click();
          assert.equal(await fr.locator("#modal[open]").count(), 1);
          if (section === "themes") {
            const surfaces = [".top", ".rail", ".inbox", ".chathead", ".wallpaper",
              ".composewrap", ".composebox", "#modal", ".settings-page"];
            const colors = () => frame.evaluate(selectors => selectors.map(selector =>
              getComputedStyle(document.querySelector(selector)).backgroundColor), surfaces);
            const original = await colors();
            for (const [id, group, color] of [["summer", 1, "#eaf1e2"], ["ocean", 2, "#101f32"]]) {
              await fr.locator(".palette summary").nth(group).click();
              await fr.locator(`[data-choose-theme="${id}"]`).click();
              await p.waitForFunction(value => window.themeBackground === value, color);
              const active = await colors();
              for (const [i, selector] of surfaces.entries())
                assert.notEqual(active[i], original[i], `${selector} should use the ${id} palette`);
              await frame.evaluate(() => Promise.all(document.getAnimations()
                .filter(animation => Number.isFinite(animation.effect?.getComputedTiming().endTime))
                .map(animation => animation.finished.catch(() => {}))));
              if (process.env.BECHAT_SHOTS)
                await p.screenshot({path: path.join(process.env.BECHAT_SHOTS, `theme-${id}-settings.png`)});
              await p.mouse.click(50, 70);
              await fr.locator("#modal").waitFor({state: "hidden"});
              if (process.env.BECHAT_SHOTS)
                await p.screenshot({path: path.join(process.env.BECHAT_SHOTS, `theme-${id}.png`)});
              await fr.locator("[data-act=settings]").first().click();
              await fr.locator('[data-section="themes"]').click();
              await fr.locator("[data-choose-theme=undo]").click();
              assert.deepEqual(await colors(), original);
            }
            const themeAssets = await frame.evaluate(() => themes.map(theme => ({
              id: theme.id, src: palette(theme)["--chat-pattern"].slice(5, -2),
            })));
            assert.equal(new Set(themeAssets.map(({src}) => src)).size, 18);
            for (const {id, src} of themeAssets) {
              const results = await frame.evaluate(async ({id, src}) => {
                setBeChatTheme(id);
                const image = new Image();
                image.src = src;
                await image.decode();
                const ctx = document.createElement("canvas").getContext("2d", {willReadFrequently:true});
                const luminance = color => {
                  ctx.clearRect(0,0,1,1);
                  ctx.fillStyle = color;
                  ctx.fillRect(0,0,1,1);
                  return [...ctx.getImageData(0,0,1,1).data].slice(0,3).reduce((sum,byte,i) => {
                    const srgb = byte / 255;
                    return sum + [0.2126,0.7152,0.0722][i] *
                      (srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4);
                  },0);
                };
                const contrast = (text, background) => {
                  const levels = [text, background].map(luminance).sort((a,b) => b-a);
                  return (levels[0]+0.05)/(levels[1]+0.05);
                };
                const value = (selector, property) => getComputedStyle(document.querySelector(selector))[property];
                return {
                  header: contrast(value(".top", "color"), value(".top", "backgroundColor")),
                  hint: contrast(value(".snip", "color"), value(".inbox", "backgroundColor")),
                  message: contrast(value(".msg.out .bubble", "color"), value(".msg.out .bubble", "backgroundColor")),
                  settings: contrast(value(".settings-page", "color"), value(".settings-page", "backgroundColor")),
                };
              }, {id, src});
              for (const [region, ratio] of Object.entries(results))
                assert.ok(ratio >= 4.5, `${id} ${region} contrast ${ratio.toFixed(2)}`);
            }
            await frame.evaluate(() => setBeChatTheme("dark"));
            assert.equal(await frame.evaluate(() => {
              const wallpaper = document.querySelector(".wallpaper");
              const layer = getComputedStyle(wallpaper, "::before");
              return layer.maskMode === "luminance" && layer.maskImage.includes("/wallpaper/dark.webp");
            }), true);
          }
        }
        assert.match(await fr.locator("#settings-content").innerText(), /Тест/);
        await p.mouse.click(50, 70);
        await fr.locator("#modal").waitFor({ state: "hidden" });
        await fr.locator('[data-chat="b"]').click({ button: "right" });
        await fr.locator("#row-unread").click();
        assert.equal(await fr.locator(".unread-dot").count(), 1);
        await fr.locator('#composer [data-act="emoji"]').click();
        const picker=fr.locator("#composer-media-picker");
        const group=picker.getByRole("group",{name:"Категории эмодзи"});
        assert.equal(await group.getByRole("button").count(),11);
        assert.equal(await group.locator("button:has(> svg):has(> span)").count(),11);
        assert.ok(await group.evaluate(el=>el.scrollWidth===el.clientWidth));
        await group.getByRole("button",{name:"Люди",exact:true}).click();
        const glyphs=picker.locator(".animation-grid .emoji-glyph");
        await glyphs.first().waitFor();
        const firstPage=await glyphs.count();
        assert.equal(firstPage,84);
        assert.ok(!(await picker.getByRole("button",{name:"Ещё",exact:true}).isVisible()));
        await picker.locator(".animation-grid").evaluate(el=>{el.scrollTop=el.scrollHeight;});
        await glyphs.nth(firstPage).waitFor();
        assert.equal(await glyphs.nth(firstPage).evaluate(el=>el.offsetHeight),36);
        assert.ok(await glyphs.nth(firstPage).evaluate(el=>el.offsetTop>el.parentElement.firstChild.offsetTop));
        assert.ok(await picker.evaluate(el=>getComputedStyle(el).position==="absolute"));
        assert.ok(await frame.evaluate(async()=>Boolean((await document.fonts.load('23px "BeChat Fluent Color"',"🤝")).length)));
        await group.getByRole("button",{name:"Недавние",exact:true}).click();
        await picker.getByRole("heading",{name:"Недавние",exact:true}).waitFor();
        await picker.getByRole("heading",{name:"Смайлы",exact:true}).waitFor();
        await picker.locator(".animation-grid").evaluate(el=>{el.scrollTop=el.scrollHeight;});
        await frame.waitForFunction(()=>document.querySelector('.emoji-groups [data-category="Смайлы"]')?.getAttribute("aria-pressed")==="true");
        await picker.getByRole("button",{name:"Закрыть",exact:true}).click();
        await fr.locator("#draft").fill("Проверка отправки");
        await fr.locator("#draft").press("Enter");
        const sentMessage=fr.locator("#thread .msg").filter({hasText:"Проверка отправки"});
        await sentMessage.getByText("Отправляется",{exact:false}).waitFor();
        await sentMessage.getByText("Отправлено",{exact:true}).waitFor();
        assert.equal(await sentMessage.count(),1);
        await fr.locator('[data-act="broadcast"]').click();
        await fr.locator(".recipient input").nth(0).check();
        await fr.locator(".recipient input").nth(1).check();
        await fr.locator("#modal textarea").fill("Test");
        await fr.locator("#modal [type=submit]").click();
        await fr.locator("#retry-batch").waitFor();
        await p.reload();
        await p.click("#go");
        await fr.locator('[data-act="broadcast"]').click();
        await fr.locator("#batch-results").waitFor();
        assert.match(await fr.locator("#batch-results").innerText(), /Отправлено/);
        await fr.locator("#retry-batch").click();
        await fr.locator("#finish-batch").waitFor();
        assert.equal(calls.length, 3);
        assert.deepEqual(calls[1], calls[2]);
        assert.notEqual(calls[0][0], calls[1][0]);
        await fr.locator("#finish-batch").click();
        await fr.locator("#finish-batch:not([disabled])").waitFor();
        await fr.locator("#finish-batch").click();
        await fr.locator("#modal").waitFor({ state: "hidden" });
        await fr.locator('[data-act="broadcast"]').click();
        await fr.locator(".recipient input").nth(0).check();
        await fr.locator(".recipient input").nth(1).check();
        await fr.locator("#modal textarea").fill("Accepted");
        await fr.locator("#modal [type=submit]").click();
        await fr.locator("#retry-batch").waitFor();
        assert.match(await fr.locator("#batch-results").innerText(), /Результат неизвестен/);
        await p.reload();
        await p.click("#go");
        await fr.locator('[data-act="broadcast"]').click();
        await fr.locator("#finish-batch").waitFor();
        assert.deepEqual(await fr.locator("#batch-results b").allTextContents(),["Отправлено","Отправлено"]);
        assert.equal(await fr.locator("#retry-batch").count(),0);
        assert.equal(calls.length,5);
        await fr.locator("#finish-batch").click();
        await fr.locator("#modal").waitFor({ state:"hidden" });
        console.log(
          "Race, gallery, viewer, PDF, voice autoplay/pause, theme, settings, backdrop, contact, unread and retry passed",
        );
      }
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
})();
