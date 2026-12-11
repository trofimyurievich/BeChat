"use strict";

const assert = require("node:assert/strict");

module.exports = async function contactCard(browser, {fixture, loaded, use}) {
  for (const [width,height,touch] of [[1440,900,false],[320,568,true],[390,844,true]]) {
    const {page,controls,chats,errors}=await fixture(browser,touch);
    const longTag="Ш".repeat(48), longDeal="Д".repeat(48);
    const chat=chats[0], deadline=Date.parse("2026-12-04T10:00:00Z")/1000;
    const task=(id,title)=>({id,lead:"42",title,deadline,overdue:false});
    Object.assign(chat,{
      tags:["Обычный",longTag], currentDeal:"42", currentDealName:longDeal,
      linkedLeadNames:{"42":longDeal}, overdueByDeal:{"42":1},
      crmTasks:[task("11","Сверить договор"),task("12","Проверить реквизиты")],
    });
    controls.history=url=>({json:{
      selected:url.searchParams.get("active")||"0", revision:"contact-fixture",
      profile:{name:"Тестовый менеджер",role:"Менеджер",crmUserId:"1"},
      crmOrigin:"https://crm.test", options:[], templates:[], channels:[], chats,
    }});
    const polls=[];
    let waitingPoll;
    const nextPoll=()=>polls.length ? Promise.resolve(polls.shift()) : new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>reject(new Error("No background update request")),4500);
      waitingPoll=route=>{clearTimeout(timer);resolve(route);};
    });
    await page.route("**/api/changes?*",route=>{
      if(waitingPoll){const ready=waitingPoll;waitingPoll=null;ready(route);}
      else polls.push(route);
    });
    await page.route(/\/api\/chats\/0\?lead=42$/,async route=>{
      assert.equal(route.request().method(),"PATCH");
      const {tags}=route.request().postDataJSON();
      assert.deepEqual(tags,["Обычный",longTag,"Обновлён"]);
      chat.tags=tags;
      await route.fulfill({json:{ok:true}});
    });

    try {
      await page.setViewportSize({width,height});
      await loaded(page);
      if(touch) await use(page.locator('[data-chat="0"]'),touch);
      await use(page.getByRole("button",{name:"Карточка контакта"}),touch);
      const card=page.locator("#details");
      await use(card.locator("summary").getByText("Теги"),touch);
      await use(card.locator("summary").getByText("Задачи"),touch);
      const tag=card.getByRole("button",{name:"Изменить теги"});
      const replaced=card.getByText("Обновлён",{exact:true});

      await tag.press("Enter");
      await page.getByLabel("Теги через запятую").fill("Обычный, "+longTag+", Обновлён");
      await use(page.getByRole("button",{name:"Сохранить",exact:true}),touch);
      await replaced.waitFor();
      await page.locator("#modal").waitFor({state:"hidden"});
      const tagFocused=await tag.evaluate(el=>document.activeElement===el);

      const first=card.getByRole("link",{name:/Сверить договор/});
      const second=card.getByRole("link",{name:/Проверить реквизиты/});
      await first.focus();
      chat.crmTasks=[
        task("12","Проверить реквизиты · обновлено"),
        task("11","Сверить договор · обновлено"),
        task("13","Подготовить письмо"),
      ];
      await (await nextPoll()).fulfill({json:{revision:"tasks-updated"}});
      await card.getByText("Сверить договор · обновлено",{exact:true}).waitFor();
      const taskFocused=await first.evaluate(el=>document.activeElement===el);
      // Chromium tabs through links by default. WebKit follows the OS keyboard preference.
      if(taskFocused && browser.browserType().name()==="chromium"){
        await page.keyboard.press("Tab");
        assert.ok(await card.getByRole("link",{name:/Подготовить письмо/}).evaluate(el=>document.activeElement===el),
          "Tab continues from the preserved task in the updated list");
      }

      // A focused control outside the card must keep focus on a later update.
      const draft=page.locator("#draft");
      await draft.focus();
      await second.waitFor();
      chat.crmTasks[1]=task("11","Сверить договор · ещё раз");
      await (await nextPoll()).fulfill({json:{revision:"tasks-updated-again"}});
      await card.getByText("Сверить договор · ещё раз",{exact:true}).waitFor();
      assert.ok(await draft.evaluate(el=>document.activeElement===el));

      const geometry=await card.evaluate((el,{longTag,longDeal})=>{
        const textGeometry=(selector,text)=>{
          const node=[...el.querySelectorAll(selector)].find(element=>element.textContent===text);
          const range=document.createRange();
          range.selectNodeContents(node);
          const bounds=node.getBoundingClientRect();
          const lines=[...range.getClientRects()];
          return {lines:lines.length,inside:lines.every(rect=>rect.right<=bounds.right+1 && rect.left>=bounds.left-1)};
        };
        return {
          client:el.clientWidth, scroll:el.scrollWidth,
          tag:textGeometry(".chip",longTag), deal:textGeometry(".dealbox strong",longDeal),
          link:el.querySelector("a.dealbox").getAttribute("href"),
          shortTag:textGeometry(".chip","Обычный"),
        };
      },{longTag,longDeal});
      assert.deepEqual({
        tagFocused, taskFocused, noHorizontalScroll:geometry.scroll<=geometry.client+1,
        longTagWraps:geometry.tag.lines>1 && geometry.tag.inside,
        longDealWraps:geometry.deal.lines>1 && geometry.deal.inside,
        shortTagFits:geometry.shortTag.lines===1 && geometry.shortTag.inside,
        dealLink:geometry.link,
      },{
        tagFocused:true,taskFocused:true,noHorizontalScroll:true,longTagWraps:true,longDealWraps:true,shortTagFits:true,
        dealLink:"https://crm.test/leads/detail/42",
      },`contact card at ${width}×${height}`);
      assert.deepEqual(errors,[]);
      console.log("Contact card focus, task order, long tag and deal title",width,height);
    } finally {await page.close();}
  }
};
