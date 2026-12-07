import assert from "node:assert/strict";
import test from "node:test";
import { dealReader, matchesDeal, recipientChoices } from "../server/deal-access.mjs";

const field = (field_name, value) => ({ field_name, values: [{ value }] });

test("a clicked phone uses only the identifiers of that contact and keeps CRM user context", async () => {
  const calls = [];
  const read = dealReader(async (type, id, uid, withRelations) => {
    calls.push({ type, id, uid, withRelations });
    if (type === "leads") return {
      id, responsible_user_id: 21, _embedded: { contacts: [{ id: 32 }, { id: 33 }] },
    };
    return {
      id, name: "Контакт " + id,
      custom_fields_values: [
        field("Телефон", id === "32" ? "+79990000001" : "+79990000002"),
        field("Telegram", id === "32" ? "@example_one" : "@example_two"),
      ],
    };
  });
  const card = await read({ uid: 21 }, "leads", "100", "8 (999) 000-00-01");
  assert.equal(card.assigned, true);
  assert.deepEqual(recipientChoices(card, "Telegram").map(item => item.address), ["+79990000001", "@example_one"]);
  const row = (username) => ({ channel: "Telegram", meta: JSON.stringify({ username }) });
  assert.equal(matchesDeal(row("example_one"), card), true);
  assert.equal(matchesDeal(row("example_two"), card), false);
  assert.equal((await read({ uid: 22 }, "leads", "100")).assigned, false);
  await assert.rejects(() => read({ uid: 21 }, "leads", "100", "+79999999999"), { http: 404 });
  assert.equal(calls[0].withRelations, "contacts");
  assert.equal(calls[3].uid, "22");
});

test("workspace overlaps bounded contact batches and never imports an unrelated contact",async()=>{
  const {workspaceReader}=await import("../server/deal-access.mjs");
  let concurrent=0,peak=0,calls=0;
  const read=workspaceReader(async(type,uid,filter,ids)=>{
    assert.equal(uid,"7");
    if(type==="leads")return Array.from({length:241},(_,i)=>({id:i+1,responsible_user_id:7,_embedded:{contacts:[{id:i+500}]}}));
    assert.ok(ids.length<=80);
    calls++;peak=Math.max(peak,++concurrent);
    await new Promise(resolve=>setImmediate(resolve));
    concurrent--;
    return ids.map(id=>({id,custom_fields_values:[field("Телефон","+79990000"+id)]}))
      .concat({id:"9999",custom_fields_values:[field("Телефон","+79999999999")]});
  });
  const result=await read("7",["7"]);
  assert.equal(result.size,241);
  assert.equal(peak,3);
  assert.equal(await read("7",["7"]),result);
  assert.equal(calls,4);
});

test("background sync requires an exact identity linked to a deal, including on shared lines",async()=>{
  const {companyPeerReader}=await import("../server/peer-access.mjs");
  let requests=0;
  const match=companyPeerReader("https://fixture.amocrm.ru","fake",async url=>{
    requests++;
    const phone=value=>({field_code:"PHONE",values:[{value}]});
    assert.equal(url.origin,"https://fixture.amocrm.ru");
    if(url.pathname.endsWith("/leads"))return new Response(null,{status:204});
    assert.equal(url.searchParams.get("with"),"leads");
    return Response.json({_embedded:{contacts:[
      {id:1,custom_fields_values:[phone("+79990000001")]},
      {id:2,custom_fields_values:[phone("+79990000002")],_embedded:{leads:[{id:11}]}}
    ]}});
  });
  assert.equal(await match("31",["+79990000001"]),false);
  assert.equal(await match("31",["+79990000002"]),true);
  assert.equal(await match("31",["+79990000003"]),false);
  assert.equal(await match("31",["+79990000002"]),true);
  assert.equal(requests,5);
  const broken=companyPeerReader("https://fixture.amocrm.ru","fake",async()=>new Response(null,{status:503}));
  await assert.rejects(broken("31",["+79990000003"]));
});
