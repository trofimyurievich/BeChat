const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const { chromium } = require("playwright");

(async () => {
  const browser = await chromium.launch({channel:process.env.BECHAT_BROWSER || "chrome"});
  try {
    const p = await browser.newPage({viewport:{width:1280,height:820},reducedMotion:"reduce"});
    p.setDefaultTimeout(5000);
    const errors=[], posts=[], times=[];
    let changes, uploads=0, channel="Telegram", visible=["a","b"], stateRequests=0, loseReply=false;
    p.on("pageerror", e=>errors.push(e.message));
    await p.addInitScript(()=>sessionStorage.setItem("bechat-session-v2","t".repeat(43)));
    await p.route("**/*", async r=>{
      const url=new URL(r.request().url()), f=url.pathname.slice(1);
      if(url.host!=="chat.test")return r.abort();
      if(f==="api/changes"){changes=r;return;}
      if(f==="api/wa-templates")return r.fulfill({json:[{name:"fixture_template"}]});
      if(f==="api/state"){
        stateRequests++;
        return r.fulfill({json:{revision:"1",selected:visible[0],profile:{name:"QA",role:"Менеджер",crmUserId:"1"},
          channels:[],options:[],templates:[],chats:visible.map(id=>({id,name:"User "+id,channel,
            messages:[{id:"m"+id,text:"History "+id,side:"in",at:"2026-01-01T00:00:00Z"}]}))}});
      }
      if(f==="api/files") {
        uploads++;
        return r.fulfill({json:{id:"upload-"+uploads,name:"Test.pdf",size:4}});
      }
      if(f.endsWith("/messages")){
        const data=r.request().postDataJSON();
        posts.push([f,data]);
        if(loseReply){loseReply=false;return r.abort();}
        return r.fulfill({json:{...data,status:"sent"}});
      }
      if(f.startsWith("api/"))return r.fulfill({json:{}});
      const file=path.resolve(process.argv[2]||"dist",f||"index.html");
      return fs.existsSync(file)?r.fulfill({path:file}):r.fulfill({status:404});
    });
    await p.goto("https://chat.test/");
    await p.locator("#bechat-loading").waitFor({state:"detached"});
    const draft=p.locator("#draft"), row=id=>p.locator('.chatrow[data-chat="'+id+'"]');
    const session=await p.context().newCDPSession(p);
    await session.send("Performance.enable");
    const metrics=async()=>{
      await session.send("HeapProfiler.collectGarbage");
      const {metrics}=await session.send("Performance.getMetrics");
      return Object.fromEntries(metrics.filter(x=>["Nodes","JSEventListeners","Documents"].includes(x.name)).map(x=>[x.name,x.value]));
    };
    const snapshots=[];
    for (let n=0;n<60;n++){
      await row(n%2?"a":"b").click();
      await p.waitForFunction(()=>!busy);
      if ([9,34,59].includes(n)) snapshots.push(await metrics());
    }
    console.log("Switch counts 10/35/60 after GC",snapshots);
    async function attach(name) {
      await p.locator('[data-act="attach"]').click();
      const chooser=p.waitForEvent("filechooser");
      await p.getByRole("menuitem",{name:"Документ"}).click();
      await (await chooser).setFiles({name,mimeType:"application/pdf",buffer:Buffer.from("%PDF")});
      await p.locator(".attached").getByText(name,{exact:false}).waitFor();
    }
    const bubble=p.locator(".bubble").first();
    await p.locator('[data-act="note"]').click();
    await draft.fill("Private note");
    await attach("Private.pdf");
    await bubble.click({button:"right"});
    await p.locator('[data-menu="reply"]').click();
    assert.equal(await draft.textContent(),"");
    assert.doesNotMatch(await p.locator(".attached").innerText(),/Private/);
    await draft.fill("Public reply");
    await draft.press("Enter");
    await p.waitForFunction(()=>!sending);
    const [,out]=posts.pop();
    assert.equal(out.side,"out");
    assert.equal(out.file,undefined);
    assert.equal(out.replyTo,"ma");
    assert.equal(uploads,0);
    await p.locator('[data-act="note"]').click();
    assert.equal(await draft.textContent(),"Private note");
    assert.match(await p.locator(".attached").innerText(),/Private.pdf/);
    await p.locator('[data-act="clearattach"]').click();
    await p.locator('[data-act="message"]').click();
    await attach("Existing.pdf");
    await row("b").click();
    await p.waitForFunction(()=>!busy);
    await bubble.click({button:"right"});
    await p.locator('[data-menu="forward"]').click();
    await p.locator('[data-destination="a"]').click();
    await p.waitForFunction(()=>!busy);
    if(await p.locator("#modal").isVisible())await p.keyboard.press("Escape");
    await row("a").click();
    assert.match(await p.locator("#composer").innerText(),/Existing.pdf/);
    await p.locator('[data-act="clearattach"]').click();
    await draft.fill("Message A");
    await p.locator('[data-act="note"]').click();
    await draft.fill("Private note");
    await p.locator('[data-act="message"]').click();
    assert.equal(await draft.textContent(),"Message A");
    await p.locator(".bubble").first().dblclick();
    await p.locator(".attached").waitFor();
    await row("b").click();
    assert.equal(await draft.textContent(),"");
    assert.equal(await p.locator(".attached").count(),0);
    await row("a").click();
    await p.locator(".attached").waitFor();
    assert.equal(await draft.textContent(),"Message A");
    await p.waitForFunction(()=>!busy);
    visible=["b"];
    await changes.fulfill({json:{revision:"2"}});
    await p.locator("#thread").getByText("History b",{exact:false}).first().waitFor();
    assert.equal(await p.locator(".attached").count(),0,"Reply from removed A leaked to B");
    assert.equal(await draft.textContent(),"");
    await draft.fill("Retry test");
    loseReply=true;
    await draft.press("Enter");
    await p.waitForFunction(()=>!sending);
    assert.equal(await draft.textContent(),"Retry test");
    const requestsBeforeRetry=stateRequests;
    await draft.press("Enter");
    await p.waitForFunction(()=>!sending);
    assert.equal(posts.length,2);
    assert.equal(posts[0][1].id,posts[1][1].id);
    assert.equal(posts[1][1].replyTo,undefined);
    assert.equal(await draft.textContent(),"","Acknowledged text left in composer");
    assert.equal(stateRequests,requestsBeforeRetry,"Acknowledgement should not require another state request");
    for(let i=0;i<12;i++){
      await draft.fill("Message "+i);
      const t=performance.now();
      await draft.press("Enter");
      await p.waitForFunction(()=>!sending && !document.querySelector("#draft").textContent);
      times.push(Math.round(performance.now()-t));
    }
    assert.equal(posts.length,14);
    assert.equal(new Set(posts.map(([,body])=>body.id)).size,13);
    await attach("Test.pdf");
    loseReply=true;
    await p.locator('[data-act="send"]').click();
    await p.waitForFunction(()=>!sending);
    await p.locator('[data-act="send"]').click();
    await p.waitForFunction(()=>!sending);
    assert.equal(posts[14][1].id,posts[15][1].id);
    assert.equal(uploads,1,"Lost message response caused a second upload");
    assert.equal(posts[14][1].file.id,posts[15][1].file.id);
    assert.equal(await p.locator(".attached").count(),0);
    // A search can change which chats are visible while a note is being edited.
    visible=["a","b"];
    channel="WhatsApp";
    await p.reload();
    await p.locator("#bechat-loading").waitFor({state:"detached"});
    await p.locator('[data-act="note"]').click();
    await draft.fill("Internal text");
    visible=["b"];
    await p.locator("#query").fill("User b");
    await p.waitForFunction(()=>active==="b" && !busy);
    assert.equal(await draft.getAttribute("data-key"),"b|false");
    assert.equal(await draft.innerText(),"");
    assert.match(await p.locator("#thread").innerText(),/History b/);
    await row("b").first().click();
    await draft.press("Enter");
    await p.waitForFunction(()=>!busy);
    assert.equal(posts.length,16);
    const templates=async()=>{
      await p.locator('[data-act="more"]').click();
      await p.locator('[data-act="wabapreset"]').click();
      await p.locator("[data-wa]").waitFor();
    };
    await templates();
    visible=["a"];
    await changes.fulfill({json:{revision:"3"}});
    await p.waitForFunction(()=>active==="a");
    assert.equal(await p.locator("#modal").isVisible(),false,"Stale recipient chooser");
    assert.equal(posts.length,16);
    await templates();
    loseReply=true;
    await p.locator("[data-wa]").click();
    await p.waitForFunction(()=>!busy);
    await p.locator("[data-wa]").click();
    await p.waitForFunction(()=>!busy);
    assert.equal(posts.length,18);
    assert.equal(posts[16][0],"api/chats/a/messages");
    assert.equal(posts[16][1].id,posts[17][1].id);
    assert.equal(posts[17][1].template,"fixture_template");
    assert.equal(await p.locator("#modal").isVisible(),false);
    assert.deepEqual(errors,[]);
    console.log("Composer, notes, replies, recipient change, lost ACK, send-to-clear ms",times);
  } finally {await browser.close();}
})();
