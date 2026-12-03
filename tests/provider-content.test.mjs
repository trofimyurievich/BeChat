import test from "node:test";
import assert from "node:assert/strict";
import { sendProvider, parseTelegram, parseWhatsApp } from "../server/providers.mjs";

const account = { WA_VERSION:"test", WA_PHONE_ID:"office", WA_TOKEN:"fixture", TG_TOKEN:"fixture" };
const document = { name:"report.pdf", mime:"application/pdf", bytes:Buffer.from("%PDF") };
const message = { text:"Hello", formats:[{type:"bold",start:0,end:5}] };

test("Telegram keeps the largest photo, voice label, caption and UTF-16 formatting on upload", async t => {
  const meta={date:1700000000, chat:{id:42}, message_id:7};
  const [photo]=parseTelegram({message:{...meta,caption:"photo",photo:[{file_id:"small"},{file_id:"large"}]}});
  assert.equal(photo.media.remote,"large");
  assert.equal(photo.text,"photo");
  assert.equal(parseTelegram({message:{...meta,voice:{file_id:"voice"}}})[0].media.name,"Голосовое.ogg");
  const calls=[];
  t.mock.method(globalThis,"fetch",async (url,{body})=>{
    calls.push([new URL(url).pathname.split("/").pop(),body]);
    return Response.json({ok:true,result:{message_id:42}});
  });
  const chat={channel:"Telegram",peer:"peer"};
  assert.equal(await sendProvider(chat,message,null,account),42);
  assert.equal(await sendProvider(chat,message,document,account),42);
  assert.deepEqual(calls.map(c=>c[0]),["sendMessage","sendDocument"]);
  const body=JSON.parse(calls[0][1]);
  assert.equal(body.chat_id,"peer");
  assert.equal(calls[1][1].get("document").name,document.name);
  assert.deepEqual(JSON.parse(calls[1][1].get("caption_entities")),body.entities);
  assert.deepEqual(body.entities,[{type:"bold",offset:0,length:5}]);
});

test("WhatsApp events remain scoped to the selected phone and retain receipt and file IDs",()=>{
  const data={entry:[{changes:[{value:{metadata:{phone_number_id:"office"},
    statuses:[{id:"receipt",status:"delivered",recipient_id:"peer"}],
    messages:[{type:"document",timestamp:"1700000000",from:"peer",id:"doc",document:{id:"file",filename:"report.xlsx"}}]}}]}]};
  assert.deepEqual(parseWhatsApp(data,"other"),[]);
  const [status,file]=parseWhatsApp(data,"office");
  assert.equal(status.status,"delivered");
  assert.equal(status.remoteId,"receipt");
  assert.equal(file.media.remote,"file");
  assert.equal(file.media.name,"report.xlsx");
});

test("WhatsApp only submits a document after a confirmed media upload",async t=>{
  const calls=[];
  let upload={};
  t.mock.method(globalThis,"fetch",async (url,{body})=>{
    const method=new URL(url).pathname.split("/").pop();
    calls.push([method,body]);
    return Response.json(method==="media"?upload:{messages:[{id:"accepted"}]});
  });
  const chat={channel:"WhatsApp",peer:"peer"};
  await assert.rejects(sendProvider(chat,message,document,account),/ID файла/);
  assert.deepEqual(calls.map(c=>c[0]),["media"]);
  upload={id:"file"};
  assert.equal(await sendProvider(chat,message,document,account),"accepted");
  assert.deepEqual(calls.map(c=>c[0]),["media","media","messages"]);
  const body=JSON.parse(calls[2][1]);
  assert.equal(body.document.id,"file");
  assert.equal(body.to,"peer");
  assert.equal(body.document.filename,"report.pdf");
});
