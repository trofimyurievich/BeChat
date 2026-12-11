const assert = require("node:assert/strict");

module.exports = async function archiveRecovery(browser,{fixture,loaded,use,shot}) {
  for (const touch of [false,true]) {
    const {page,controls,chats,errors}=await fixture(browser,touch);
    try {
      if (touch) await page.setViewportSize({width:390,height:844});
      let writes=0, reads=0, fail=false;
      controls.history = url => {
        if (url.searchParams.has("threads") || !writes) return;
        reads++;
        if (fail) return {status:503,contentType:"text/html",body:"<h1>Gateway unavailable</h1>"};
      };
      await page.route("**/api/chats/0*",async route=>{
        if (route.request().method()!=="PATCH") return route.fallback();
        assert.deepEqual(route.request().postDataJSON(),{archived:true});
        writes++;
        chats[0].archived=true;
        fail=true;
        await route.fulfill({json:{ok:true}});
      });
      const action = name=>page.locator('[data-act="'+name+'"]').filter({visible:true}).first();
      await loaded(page);
      await use(page.locator('[data-chat="0"]'),touch);
      await use(action("more"),touch);
      await use(action("archivechat"),touch);
      const retry=action("archive-refresh");
      await retry.waitFor();
      assert.equal(writes,1);
      assert.equal(reads,1);
      assert.ok(await page.locator('#thread [data-mid="0-0"]').count());
      assert.ok(await page.locator("#chatlist .chatrow").count());
      assert.equal(await page.locator('[data-chat="0"]').count(),0);
      assert.equal(await page.locator("#modal").evaluate(el=>el.open),false);
      if (touch) {
        await use(action("back"),true);
        assert.ok(await retry.isVisible());
        await use(action("archive"),true);
        assert.equal(await page.locator('[data-chat="0"]').count(),1);
      }
      await shot(page,"archive-refresh-"+(touch?"mobile":"desktop"));
      await use(retry,touch);
      await page.waitForFunction(()=>!Array.from(document.querySelectorAll(".archive-refresh button")).some(button=>button.disabled));
      assert.ok(await retry.isVisible());
      assert.equal(reads,2);
      fail=false;
      await use(retry,touch);
      await retry.waitFor({state:"hidden"});
      assert.equal(reads,3);
      assert.equal(writes,1);
      if (!touch) await use(action("archive"),false);
      assert.equal(await page.locator('[data-chat="0"]').count(),1);
      assert.deepEqual(errors,[]);
      console.log("Archive retained after 503 and only refresh retried",page.viewportSize());
    } finally {await page.close();}
  }
}
