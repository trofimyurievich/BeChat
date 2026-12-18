import {test} from "node:test";
import assert from "node:assert/strict";
import {asksClient,prepareDraft,readDraft} from "../server/cloudflare-draft.mjs";
test("draft includes last 50 exchanged messages, dates, roles and available transcript",()=>{
 const at="2026-12-04T10:00:00Z";
 const messages=Array.from({length:54},(_,i)=>({at,side:"in",text:String(i)}));
 messages.push({at,side:"in",transcript:"Через неделю рассмотрят договор"},{at,side:"out",text:"Хорошо"},{at,side:"note",text:"Внутренняя заметка"});
 const {today,history}=JSON.parse(prepareDraft(messages,new Date("2026-12-11T10:00:00Z")).messages[1].content);
 assert.equal(history.length,50);assert.equal(history[0].text,"6");assert.match(today,/11 декабря/);
 assert.equal(history.at(-2).text,"Через неделю рассмотрят договор");assert.equal(history.at(-1).speaker,"менеджер");
});
test("style and completion checks",()=>{
 const reply=(text,finish_reason="stop")=>({choices:[{finish_reason,message:{content:text}}]});
 assert.equal(readDraft(reply("По договору есть новости?)")),"По договору есть новости?)");
 assert.throws(()=>readDraft(reply("Договор — готов")));assert.throws(()=>readDraft(reply("Начало","length")));
});
test("an acknowledgement preserves the promise, a new request or reversed roles do not",()=>{
  const at="2026-12-04T10:00:00Z";
  const promise={at,side:"out",text:"Уточняю у юриста формат экзамена. Как ответит, напишу."};
  const ack={at,side:"in",text:"Ок"};
  assert.equal(prepareDraft([promise,ack]).statementOnly,true);
  assert.equal(prepareDraft([promise,{...ack,transcript:"Хорошо, спасибо!"}]).statementOnly,true);
  assert.equal(prepareDraft([promise,{...ack,text:"Ок. А где встречаемся?"}]).statementOnly,false);
  assert.equal(prepareDraft([{...promise,side:"in"},{...ack,side:"out"}]).statementOnly,false);
  assert.equal(prepareDraft([{...promise,status:"failed"},ack]).statementOnly,false);
  assert.equal(asksClient("По формату экзамена пока ничего не прояснилось?"),true);
  assert.equal(asksClient("Подскажите, есть новости."),true);
  assert.equal(asksClient("Как только юрист ответит, напишу, как пройдёт экзамен."),false);
});
