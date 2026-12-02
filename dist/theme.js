"use strict";
const themes = [
  ["light","Светлая BeChat",false,"#edf0fa","#1b3275","#c9d5fa"],
  ["dark","Тёмная BeChat",true,"#03051c","#a5b7ff","#1b3275"],
  ["classic","Классическая",false,"#deecd7","#25705e","#d6edca"],
  ["day","Дневная",false,"#e3eef8","#176aa1","#c8e8f9"],
  ["night","Ночная",true,"#141519","#93bafa","#273748"],
  ["tinted","Сумерки",true,"#1d2b3d","#9fbcff","#34557d"],
];
let priorTheme;
function setBeChatTheme(value, persist = false) {
  const theme=themes.find(item=>item[0]===value)||themes[1];
  document.documentElement.dataset.theme = theme[2] ? "dark" : "light";
  document.documentElement.dataset.chatTheme = theme[0];
  document.querySelector('meta[name="theme-color"]').content = theme[3];
  if (persist)
    try {
      localStorage.setItem("bechat-theme", theme[0]);
    } catch {}
}
try {
  setBeChatTheme(localStorage.getItem("bechat-theme"));
} catch {
  setBeChatTheme("dark");
}
function currentThemeLabel() {
  return themes.find(item=>item[0]===document.documentElement.dataset.chatTheme)?.[1]||themes[1][1];
}
function chooseTheme(id) {
  const current=document.documentElement.dataset.chatTheme;
  if(id==="undo") {
    if(priorTheme)setBeChatTheme(priorTheme,true);
    priorTheme=null;
  } else if(id!==current) {
    priorTheme=current;
    setBeChatTheme(id,true);
  }
  if(activeModal==="themes")$("#modalbody").innerHTML=themeOptions();
}
function themeOptions() {
  const selected=document.documentElement.dataset.chatTheme;
  return '<div class="theme-catalog" aria-label="Предпросмотр тем">'+themes.map(([id,label,dark,base,accent,out])=>
    `<button type="button" class="theme-tile" data-choose-theme="${id}" aria-pressed="${selected===id}" style="--preview-bg:${base};--preview-accent:${accent};--preview-out:${out};--preview-in:${dark?"#283347":"white"};--preview-text:${dark?"#eef3ff":"#15283a"}"><span class="theme-sample ${id}"><span>Доброе утро!</span><span>Документы готовы ✓</span></span><strong>${label}</strong></button>`).join("")+'</div>'+
    (priorTheme?'<button class="actionlink" data-choose-theme="undo">Вернуть предыдущую тему</button>':"");
}
