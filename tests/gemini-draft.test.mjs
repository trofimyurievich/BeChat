import {test} from "node:test";
import assert from "node:assert/strict";
import {draftRequest,readDraft} from "../server/gemini-draft.mjs";
test("draft includes last 50 exchanged messages, dates, roles and available transcript",()=>{
 const at="2026-12-04T10:00:00Z";
 const messages=Array.from({length:54},(_,i)=>({at,side:"in",text:String(i)}));
 messages.push({at,side:"in",transcript:"Через неделю рассмотрят договор"},{at,side:"out",text:"Хорошо"},{at,side:"note",text:"Внутренняя заметка"});
 const {today,history}=JSON.parse(draftRequest(messages,new Date("2026-12-11T10:00:00Z")).contents[0].parts[0].text);
 assert.equal(history.length,50);assert.equal(history[0].text,"6");assert.match(today,/11 декабря/);
 assert.equal(history.at(-2).text,"Через неделю рассмотрят договор");assert.equal(history.at(-1).speaker,"менеджер");
});
test("style and completion checks",()=>{
 const reply=(text,finishReason="STOP")=>({candidates:[{finishReason,content:{parts:[{text}]}}]});
 assert.equal(readDraft(reply("По договору есть новости?)")),"По договору есть новости?)");
 assert.throws(()=>readDraft(reply("Договор — готов")));assert.throws(()=>readDraft(reply("Начало","MAX_TOKENS")));
});
