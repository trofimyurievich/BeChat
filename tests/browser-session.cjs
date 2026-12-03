const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require("playwright");

(async () => {
  const browser = await chromium.launch({channel:process.env.BECHAT_BROWSER || "chrome"});
  try {
    for (const mobile of [false,true]) {
      const page = await browser.newPage({
        viewport: mobile ? {width:390,height:844} : {width:1280,height:820},
        hasTouch:mobile, isMobile:mobile, reducedMotion:"reduce",
      });
      page.setDefaultTimeout(5000);
      const token="t".repeat(43), requests=[], errors=[];
      let stateStatus=503, feedbackStatus=200, feedbackPosts=[], loseFeedback=false, pollStarted;
      const changes=new Promise(resolve=>{pollStarted=resolve;});
      page.on("pageerror",error=>errors.push(error.message));
      await page.addInitScript(token=>sessionStorage.setItem("bechat-session-v2",token),token);
      await page.route("**/*",route=>{
        const url=new URL(route.request().url()), pathname=url.pathname;
        if(url.host!=="chat.test")return route.abort();
        if(pathname==="/api/state"){
          requests.push(route.request().headers().authorization);
          if(stateStatus===503)return route.fulfill({status:503,body:"Upstream unavailable",contentType:"text/plain"});
          if(stateStatus===401)return route.fulfill({status:401,body:"Session expired",contentType:"text/plain"});
          return route.fulfill({json:{revision:"1",selected:"qa",chats:[{
            id:"qa",name:"Тестовый контакт",channel:"Telegram",messages:[
              {id:"msg",side:"in",text:"История проверки",at:"2025-01-01T12:00:00Z"},
            ],
          }],profile:{name:"QA",role:"Менеджер",crmUserId:"1"},options:[],templates:[],channels:[]}});
        }
        if(pathname==="/api/changes"){pollStarted(route);return;}
        if(pathname==="/api/feedback"){
          if(route.request().method()==="POST"){
            feedbackPosts.push(route.request().postDataJSON());
            if(loseFeedback){loseFeedback=false;return route.abort();}
            return route.fulfill({json:{ok:true}});
          }
          if(feedbackStatus===503)return route.fulfill({status:503,json:{error:"Тестовый сбой истории"}});
          return route.fulfill({json:{items:[{kind:"bug",body:"Предыдущий отчёт сотрудника",at:Date.now(),delivered:false}]}});
        }
        if(pathname==="/api/chats/qa" && route.request().method()==="PATCH")
          return route.fulfill({status:503,json:{error:"Диалог временно недоступен"}});
        if(pathname==="/config.js")return route.fulfill({contentType:"application/javascript",body:'window.BECHAT_CONFIG={crmOrigin:"https://crm.test"}'});
        const file=path.resolve(process.argv[2]||"dist",pathname.slice(1)||"index.html");
        return fs.existsSync(file)?route.fulfill({path:file}):route.fulfill({status:404});
      });
      await page.goto("https://chat.test/");
      await page.locator("#bechat-loading").waitFor({state:"detached"});
      assert.equal(await page.evaluate(()=>sessionStorage.getItem("bechat-session-v2")),token,"Temporary HTTP error discarded the cached session");
      const reconnect=page.getByRole("dialog",{name:"Вход в BeChat"}).getByRole("button",{name:"Повторить подключение"});
      stateStatus=200;
      if(mobile)await reconnect.tap();else await reconnect.press("Enter");
      const row=page.locator('.chatrow[data-chat="qa"]');
      await row.waitFor();
      if(mobile)await row.tap();else await row.press("Enter");
      await page.getByText("История проверки",{exact:true}).last().waitFor();
      assert.equal(await page.locator("#draft").isEditable(),true);
      assert.ok(requests.length>=2 && requests.every(header=>header==="Bearer "+token));
      const choose=async locator=>mobile ? locator.tap() : locator.click();
      await choose(page.locator('[data-act="more"]'));
      const actions=page.getByRole("dialog",{name:"Действия с диалогом"});
      await choose(actions.getByRole("button",{name:"Переместить в архив"}));
      await actions.getByRole("status").filter({hasText:"Диалог временно недоступен"}).waitFor();
      assert.equal(await actions.isVisible(),true);
      await page.keyboard.press("Escape");
      await actions.waitFor({state:"hidden"});
      if (mobile) await page.locator(".mobileback").tap();
      feedbackStatus=503;
      await choose(page.locator(".feedback-entry"));
      const retryFeedback=page.getByRole("button",{name:"Загрузить историю снова"});
      await retryFeedback.waitFor();
      feedbackStatus=200;
      await choose(retryFeedback);
      const oldReport=page.getByText("Предыдущий отчёт сотрудника",{exact:true});
      await oldReport.waitFor();
      await choose(page.getByRole("button",{name:"Сообщить об ошибке",exact:true}));
      await page.locator('#composer textarea[name="body"]').fill("Проверка повтора");
      loseFeedback=true;
      await choose(page.getByRole("button",{name:"Отправить",exact:true}));
      await page.waitForFunction(()=>!busy);
      await choose(page.getByRole("button",{name:"Отправить",exact:true}));
      await page.waitForFunction(()=>!busy);
      assert.equal(feedbackPosts.length,2);
      assert.equal(feedbackPosts[1].id,feedbackPosts[0].id);
      const pending=await Promise.race([changes,new Promise((_,reject)=>{
        const timeout=setTimeout(()=>reject(new Error("No background poll")),5000);
        timeout.unref();
      })]);
      await pending.fulfill({status:401,body:"Session expired",contentType:"text/plain"});
      await page.getByRole("button",{name:"Войти через amoCRM"}).waitFor();
      assert.equal(await oldReport.count(),0,"Expired account history remains mounted");
      assert.equal(await page.locator("#composer textarea").count(),0);
      stateStatus=401;
      await page.reload();
      await page.getByRole("dialog",{name:"Вход в BeChat"}).getByRole("button",{name:"Войти через amoCRM"}).waitFor();
      assert.equal(await page.evaluate(()=>sessionStorage.getItem("bechat-session-v2")),null);
      assert.deepEqual(errors,[]);
      console.log(mobile?"mobile":"desktop","session recovery, named dialogs, inline errors, feedback retry and cleanup OK");
      await page.close();
    }
  } finally {await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
