import assert from "node:assert/strict";
import { test } from "node:test";
import { prepareDraft, model, readDraft } from "../server/cloudflare-draft.mjs";

const cases = [
  {
    name: "менеджер уточняет, клиент согласился",
    dialog: [["out","Уточню у методиста порядок практикума. Как получу ответ, напишу, что подготовить."],["in","Ок"]],
    question: false, topic: /практикум|методист|подготов|порядок/i,
  },
  {
    name: "менеджер берёт действие после просьбы клиента",
    dialog: [["in","Пришлите, пожалуйста, список документов для регистрации."],["out","Проверю список у коллег и пришлю вам."],["in","Спасибо!"]],
    question: false, topic: /список|документ/i,
  },
  {
    name: "клиент обещал узнать решение к прошедшей дате",
    dialog: [["in","Узнаю, одобрили ли оплату семинара, к 10 декабря. Напомните мне, пожалуйста."],["out","Хорошо"]],
    question: true, topic: /оплат|семинар/i,
  },
  {
    name: "на новый вопрос есть подтверждённый ответ",
    dialog: [["out","Практикум пройдёт 18 декабря в 14:30."],["in","Понял. Напомните, во сколько начало?"]],
    question: false, topic: /14[.: ]30/,
  },
];
for (const item of cases) {
  test("Workers AI: " + item.name, {skip: process.env.BECHAT_LIVE_DRAFT_TEST !== "1"}, async () => {
    const history = item.dialog.map(([side,text],i) => ({
      side,text,at:new Date(Date.UTC(2026,11,8,11,i)).toISOString(),
    }));
    const response = await fetch("https://api.cloudflare.com/client/v4/accounts/"+process.env.CLOUDFLARE_ACCOUNT_ID+"/ai/v1/chat/completions", {
      method:"POST", headers:{Authorization:"Bearer "+process.env.CLOUDFLARE_API_TOKEN,"Content-Type":"application/json"},
      redirect:"error", signal:AbortSignal.timeout(30000),
      body:JSON.stringify({model,messages:prepareDraft(history,new Date("2026-12-11T09:00:00Z")).messages,max_tokens:800}),
    });
    assert.equal(response.status,200);
    const text=readDraft(await response.json());
    assert.match(text,item.topic);
    assert.equal(text.includes("?"),item.question,text);
    if (!item.question) assert.doesNotMatch(text,/уже уточнил|уже проверил|подскажите|прояснил[ао]сь ли|есть ли новости/i);
  });
}

