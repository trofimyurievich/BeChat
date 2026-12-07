const {chromium,webkit}=require("playwright");
const assert=require("node:assert/strict");
const path=require("node:path");
const fs=require("node:fs");
const checkDealPanel=require("./browser-widget-panel.cjs");

async function checkTaskNavigation(page) {
  await page.evaluate(() => {
    const task = document.querySelector("#task-deal");
    task.addEventListener("click", event => {
      event.preventDefault();
      history.pushState(null, "", task.href);
      // amoCRM reads the entity of every item in its sidebar before showing the deal.
      const sections = window.jQuery("#left_menu .nav__menu__item").toArray()
        .map(row => window.jQuery(row).attr("data-entity").split("_")[0]);
      if (sections.includes("leads")) document.querySelector("#task-route-result").textContent = "Сделка открыта";
    });
  });
  for (const mode of ["line", "list"]) {
    await page.evaluate(mode => {
      history.replaceState(null, "", `/todo/${mode}/`);
      document.querySelector("#task-route-result").textContent = "Задачи";
    }, mode);
    await page.locator("#task-deal").click();
    assert.equal(new URL(page.url()).pathname, "/leads/detail/42");
    assert.equal(await page.locator("#task-route-result").textContent(), "Сделка открыта", `task view: ${mode}`);
  }
}

(async()=>{
  const browser=process.env.BECHAT_BROWSER==="webkit"
    ? await webkit.launch() : await chromium.launch({channel:process.env.BECHAT_BROWSER||"chrome"});
  try{
    for(const folder of process.argv.length>2?process.argv.slice(2):["widget"]){
      const manifest=JSON.parse(fs.readFileSync(path.resolve(folder,"manifest.json")));
      const native=manifest.locations.includes("widget_page");
      assert.equal(!!manifest.left_menu?.bechat,native);
      const p=await browser.newPage({viewport:{width:1280,height:820}});
      const errors=[];
      p.on("pageerror",e=>errors.push(e.message));
      p.setDefaultTimeout(4000);
      await p.route("**/*",r=>{
        const url=new URL(r.request().url());
        if(url.host==="chat.test")return r.fulfill({contentType:"text/html",body:`<script>
          onmessage=e=>{if(e.data.type==="bechat:menu:channels") parent.postMessage({
            ...e.data,type:"bechat:menu:channels:result",options:[{id:"one",channel:"Telegram",label:"A",writable:true,corporate:true},
            {id:"two",channel:"Telegram",label:"B",writable:true}]},e.origin)};
          parent.postMessage({type:"bechat:sso:active",uid:"1"},"https://crm.test");
        </script>`});
        if(url.host!=="crm.test")return r.abort();
        if(url.pathname.startsWith("/api/"))return r.fulfill({json:{}});
        return r.fulfill({contentType:"text/html",body:`<!doctype html><meta charset=utf-8>
          <ul id=left_menu><li class="nav__menu__item" data-entity="leads"><a href="/leads/">Deals</a></li>
          ${native?'<li class="nav__menu__item" data-entity="widget_bechat"><a href="/widget_page/bechat/"><span class="nav__menu__item__title">BeChat</span></a></li>':""}</ul>
          <a id="task-deal" href="/leads/detail/42">Сделка по задаче</a><p id="task-route-result"></p>
          <div id=actions></div><div class="card-cf-actions-tip"><button class="js-cf-actions-item" data-type="phone" data-widget="bechat" data-value="+12025550101">Написать через BeChat</button></div>
          <div class="js-card-feed"><div class="notes-wrapper__scroller-inner"></div></div>
          <div id="list_page_holder"></div><div id="work-area-test"></div>`});
      });
      await p.goto("https://crm.test/leads/detail/42");
      await p.addScriptTag({path:require.resolve("jquery")});
      await p.evaluate(()=>{window.AMOCRM={constant:key=>key==="user"?{id:1}:{}};
        window.define=(_,factory)=>{const Widget=factory(window.jQuery);window.widget=new Widget();};});
      await p.addScriptTag({path:path.resolve(folder,"script.js")});
      await p.evaluate(()=>{
        window.service="https://chat.test";
        widget.get_settings=()=>({service_url:window.service,widget_code:"test"});
        widget.render_template=x=>document.querySelector("#actions").innerHTML=x.render;
        widget.add_action=(_,fn)=>document.querySelector("[data-widget]").onclick=()=>fn({value:"+12025550101"});
        widget.callbacks.render();widget.callbacks.init();widget.callbacks.bind_actions();
      });
      const panel=p.locator("#bechat-panel"), frame=panel.locator("iframe");
      const params=async()=>new URL(await frame.getAttribute("src")).searchParams;
      await p.locator(".bechat-open").press("Enter");
      assert.equal((await params()).get("entityId"),"42");
      assert.equal(await p.evaluate(()=>document.activeElement.className),"bechat-panel-close");
      await p.keyboard.press("Escape");
      await panel.waitFor({state:"detached"});
      assert.equal(await p.evaluate(()=>document.activeElement.className),"bechat-open");
      await p.locator(".bechat-settings").click();
      assert.equal((await params()).get("open"),"settings");
      await panel.locator("button").click();
      await p.locator("[data-widget]").click();
      assert.equal((await params()).get("phone"),"+12025550101");
      await p.keyboard.press("Escape");
      const choices=p.locator(".bechat-phone-choice");
      for(const i of [0,1,0]){
        await choices.nth(i).click();
        assert.equal((await params()).get("account"),["one","two"][i]);
        await p.keyboard.press("Escape");
      }
      if(!native){
        await p.locator(".bechat-sidebar").click();
        assert.equal((await params()).get("workspace"),"1");
        await p.keyboard.press("Escape");
      }else{
        await p.evaluate(()=>widget.callbacks.initMenuPage({location:"widget_page",item_code:"bechat"}));
        await p.locator("#work-area-test iframe").waitFor();
        assert.equal(await p.locator(".bechat-sidebar").count(),0);
      }
      await p.evaluate(()=>widget.callbacks.advancedSettings());
      await p.locator("#list_page_holder iframe").waitFor();
      await p.evaluate(()=>{window.service="";});
      for(const selector of [".bechat-settings","[data-widget]",".bechat-open"]){
        await p.locator(selector).click();
        await panel.getByText("Укажите HTTPS-адрес",{exact:false}).waitFor();
        await p.keyboard.press("Escape");
      }
      await checkTaskNavigation(p);
      await p.evaluate(()=>widget.callbacks.destroy());
      assert.equal(await p.locator("#bechat-panel,.bechat-workspace,.bechat-phone-choices,.bechat-sidebar,iframe").count(),0);
      assert.deepEqual(errors,[]);
      console.log(folder,"widget controls, phone, two accounts, sidebar, settings, focus, task navigation and cleanup passed");
      await p.close();
      await checkDealPanel(browser,folder);
    }
  }finally{await browser.close();}
})();
