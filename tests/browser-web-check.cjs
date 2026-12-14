"use strict";
const assert = require("node:assert/strict");

module.exports = async function check(browser, {fixture, loaded, use, act, shot}) {
  for (const [width,height,touch] of [[1440,900,false],[390,844,true],[320,568,true]]) {
    const {page,controls,errors} = await fixture(browser,touch);
    const click = locator => use(locator,touch);
    const el = selector => page.locator(selector);
    const button = name => page.getByRole("button",{name,exact:true});
    const frame = () => page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
    const fail = {status:503,json:{error:"Тестовый сбой"}};
    const focused = field => field.evaluate(e=>document.activeElement===e);
    controls.profile = {founder:true};
    let failed=true;
    controls.history = async url => url.searchParams.has("q") && failed ? fail : null;
    try {
      await page.setViewportSize({width,height});
      await loaded(page);
      const query=el("#query");
      await query.fill("Ян");
      await button("Повторить поиск").waitFor();
      assert.equal(await query.inputValue(),"Ян");
      assert.ok(await el('#chatlist [data-chat="1"]').isVisible());
      assert.equal(await page.getByText("Совпадений нет").count(),0);
      failed=false;
      await click(button("Повторить поиск"));
      await button("Повторить поиск").waitFor({state:"detached"});
      let finishHistory;
      const delayHistory = new Promise(done=>finishHistory=done);
      controls.history = async url => {
        if (url.searchParams.get("q") === "старый") { await delayHistory; return fail; }
      };
      const oldSearch = r=>new URL(r.url()).searchParams.get("q")==="старый";
      const issued = page.waitForRequest(oldSearch);
      await query.fill("старый");
      await issued;
      await query.fill("Ян");
      await page.getByText("Ищем в истории…").waitFor({state:"detached"});
      const obsolete = page.waitForResponse(oldSearch);
      finishHistory();
      await obsolete;
      await frame();
      assert.equal(await button("Повторить поиск").count(),0);
      assert.ok(await el('#chatlist [data-chat="1"]').isVisible());
      await query.fill("");
      await click(act(page,"broadcast"));
      const filter=el(".recipient-picker input[type=search]");
      await filter.fill("контакт 42");
      const choice=el('.recipient input[value="42"]');
      await click(choice);
      await filter.fill("Ян");
      assert.ok(await choice.isChecked());
      const send=button("Отправить выбранным");
      await filter.fill("");
      await frame();
      assert.ok(await send.evaluate(b=>{
        const r=b.getBoundingClientRect();
        return r.bottom<=innerHeight && b.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
      }),"broadcast submit reachable");
      await shot(page,"broadcast-"+width);
      await page.keyboard.press("Escape");
      await click(act(page,"settings"));
      const section=el('[data-section="sms"]');
      if(await section.isVisible())await click(section);
      else await page.getByRole("combobox",{name:"Раздел настроек"}).selectOption("sms");
      let release;
      const slow=new Promise(r=>release=r);
      let calls=0;
      const sms={json:{routes:[],blocked:[],batches:[]}};
      await page.route("**/api/sms*",async route=>{
        const n=++calls;
        if(n===2)await slow;
        await route.fulfill(n===3?fail:sms);
      });
      await click(act(page,"sms-settings"));
      const tab=name=>el('.sms-tabs [data-sms-tab="'+name+'"]');
      await el("#modalbody form").waitFor();
      const pending=page.waitForRequest(/\/api\/sms/);
      await click(tab("report"));
      await pending;
      await click(tab("blocked"));
      await button("Повторить").waitFor();
      const late=page.waitForResponse(/\/api\/sms/);
      release();
      await late;
      await frame();
      assert.equal(await tab("blocked").getAttribute("aria-pressed"),"true");
      await click(button("Повторить"));
      await button("Добавить в стоп-лист").waitFor();
      await page.keyboard.press("Escape");
      console.log(width,"history, broadcast, SMS");
      let reject=true;
      for(const name of ["Telegram","MAX","WhatsApp","ВКонтакте"]){
        await click(act(page,"settings"));
        const row=el('[data-setting="account:'+name+'"]');
        await row.waitFor();
        controls.accountsResponse=route=>route.fulfill(reject ? fail : {json:[{channel:name,status:"starting",description:"Тест"}]});
        await click(row);
        if(reject){
          await el("#modalbody").getByText("Повторить",{exact:true}).waitFor();
          reject=false;
          await click(el('#modalbody [data-setting="account:Telegram"]'));
        }
        await el("#modalbody").getByText("Тест",{exact:true}).waitFor();
        const back=el('#modalbody [data-setting="accounts"]');
        await back.focus();
        await page.waitForResponse(/\/api\/accounts/);
        await frame();
        assert.ok(await focused(back),name);
        controls.accountsResponse=null;
        await page.keyboard.press("Escape");
      }
      console.log(width,"accounts");
      await click(el('[data-chat="0"]'));
      let retry=false;
      await page.route("**/api/chats/0/search*",route=>{
        const q=new URL(route.request().url()).searchParams.get("q");
        return route.fulfill(q==="сбой"&&!retry ? fail : {json:{index:0,count:q==="нет"?0:2,id:q==="нет"?"":"0-1"}});
      });
      await el("#thread .bubble").last().press("Enter");
      await click(el('[data-menu="forward"]'));
      await filter.fill("контакт 42");
      assert.equal(await el("[data-destination]:visible").count(),1);
      await click(el("#modal [data-act=close]"));
      await click(act(page,"find"));
      const field=el("#threadq");
      await field.fill("есть");
      await page.getByText("1 из 2",{exact:true}).waitFor();
      let resolveOld;
      const waitOld = new Promise(done=>resolveOld=done);
      await page.route("**/api/chats/0/search?q=old*",async route=>{
        await waitOld;
        await route.fulfill({json:{count:99,index:8,id:"0-1"}});
      });
      const oldIssued = page.waitForRequest(/search\?q=old/);
      await field.fill("old");
      await oldIssued;
      await field.fill("сбой");
      await button("Повторить поиск").waitFor();
      const delayedResponse=page.waitForResponse(/search\?q=old/);
      resolveOld();
      await delayedResponse;
      await frame();
      assert.match(await el(".resultsinfo").innerText(),/Ошибка поиска/);
      assert.ok((await field.boundingBox()).width>88);
      await shot(page,"search-"+width);
      retry=true;
      await click(button("Повторить поиск"));
      await page.getByText("1 из 2",{exact:true}).waitFor();
      assert.equal(await field.inputValue(),"сбой");
      await field.fill("нет");
      await el(".resultsinfo").getByText("Совпадений нет").waitFor();
      await click(el(".threadsearch [data-act=find]"));
      console.log(width,"thread search");
      await page.evaluate(async()=>{
        const canvas=document.createElement("canvas");
        canvas.width=1600;canvas.height=900;
        await BeChatPhotoViewer.open({name:"test",filename:"test.png",source:canvas.toDataURL()});
      });
      await click(el("#photo-rotate"));
      const fits=()=>el("#photo-surface").evaluate(s=>{
        const a=s.getBoundingClientRect(),b=s.querySelector("img").getBoundingClientRect();
        return b.left>=a.left-1 && b.right<=a.right+1 && b.top>=a.top-1 && b.bottom<=a.bottom+1 && b.width>0;
      });
      await frame();
      assert.ok(await fits(),"photo fits after rotation");
      await click(el("#photo-larger"));
      assert.ok(await el("#photo-surface.zoomed").count());
      await click(el("#photo-smaller"));
      assert.ok(await fits());
      await click(el("#photo-close"));
      await click(act(page,"emoji"));
      const last=el('button[data-category="Компоненты"]');
      await click(last);
      await el('.emoji-section[data-category="Компоненты"]').waitFor();
      await frame();
      assert.equal(await last.getAttribute("aria-pressed"),"true");
      assert.equal(await el('.emoji-groups [aria-pressed=true]').count(),1);
      await click(el('button[data-category="Флаги"]'));
      const grid=el(".animation-grid");
      await el('.emoji-section[data-category="Флаги"]').waitFor();
      for (let i=0;i<12 && !await el('.emoji-section[data-category="Компоненты"]').count();i++){
        await grid.evaluate(g=>g.scrollTop=g.scrollHeight);
        await frame();
      }
      await el('.emoji-section[data-category="Компоненты"]').waitFor();
      await grid.evaluate(g=>g.scrollTop=0);
      await el('button[data-category="Флаги"][aria-pressed=true]').waitFor();
      await click(last);
      await page.waitForFunction(()=>{ const g=document.querySelector(".animation-grid"); return g.scrollTop>0 && g.scrollHeight-g.clientHeight-g.scrollTop<=1; });
      await frame();
      assert.equal(await last.getAttribute("aria-pressed"),"true");
      await grid.evaluate(g=>g.scrollTop=0);
      await el('button[data-category="Флаги"][aria-pressed=true]').waitFor();
      assert.equal(await last.getAttribute("aria-pressed"),"false");
      assert.deepEqual(errors,[]);
      console.log(width,"photos, emoji");
    } finally {await page.close();}
  }
};
