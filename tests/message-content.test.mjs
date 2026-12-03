import test from "node:test";
import assert from "node:assert/strict";
import text from "../dist/message-content.js";

test("dates, Russian relatives and links are classified in chat text",()=>{
  const message="В пятницу, завтра в 14:30 и 17.11.2026. Сайт example.com или https://example.org/a(1). Почта me@example.com.";
  const labels=text.annotate(message).signals.map(({type,start,end})=>[type,message.slice(start,end)]);
  assert.deepEqual(labels,[
    ["date","В пятницу"],["date","завтра в 14:30"],["date","17.11.2026"],
    ["link","example.com"],["link","https://example.org/a(1)"],
  ]);
  for(const unsafe of ["javascript:alert(1)","https://user@evil.example","https://safe.example\\@evil.example","https://example.com/\nnext"])
    assert.equal(text.link(unsafe),"");
});

test("provider format support, UTF-16 offsets and in-place draft edits preserve selected text",()=>{
  const message="👋 Привет";
  const ranges=[{type:"bold",start:3,end:9},{type:"italic",start:1,end:3},{type:"underline",start:3,end:9}];
  assert.deepEqual(text.formats(message,ranges,"WhatsApp"),[ranges[0]]);
  assert.equal(text.whatsApp(message,ranges),"👋 *Привет*");
  assert.deepEqual(text.whatsappIncoming("👋 *Привет*"),{text:message,formats:[ranges[0]]});
  assert.deepEqual(text.formats(message,ranges,"Telegram"),[ranges[0],ranges[2]]);
  assert.deepEqual(text.edited(message,"О, "+message,[ranges[0]]),[{type:"bold",start:6,end:12}]);
});

test("Russian abbreviations do not create visit actions",()=>{
  const s="Доп.проф. курс, труд.функция, проф.стандарт. Сайт пример.рф или https://example.org/path";
  assert.deepEqual(text.annotate(s).signals.filter(x=>x.type==="link").map(x=>s.slice(x.start,x.end)),["пример.рф","https://example.org/path"]);
});
