"use strict";
const BeChatMedia = (() => {
  let rec=null, panel=null, pickerChat="", sendingMedia=false, catalogue, emojiCatalogue;
  const pickerPosition=new ResizeObserver(positionPicker);
  function positionPicker() {
    const opener=$("#composer [data-act='emoji']");
    if (!panel?.parentElement || !opener) return;
    const dialog=panel.parentElement.getBoundingClientRect();
    const composer=$("#composer").getBoundingClientRect();
    const inset=dialog.right-opener.getBoundingClientRect().right;
    panel.style.setProperty("--picker-bottom",Math.max(8,Math.round(dialog.bottom-composer.top)+8)+"px");
    panel.style.setProperty("--picker-right",Math.max(8,Math.round(inset))+"px");
  }
  const elapsed=ms=>Math.floor(ms/60000)+":"+String(Math.floor(ms/1000)%60).padStart(2,"0");
  function closePicker(restoreFocus = false) {
    if (!panel) return;
    const opener = $('#composer [data-act="emoji"]');
    opener?.setAttribute("aria-expanded", "false");
    opener?.removeAttribute("aria-controls");
    if (restoreFocus && pickerChat === active) opener?.focus({ preventScroll: true });
    pickerPosition.disconnect();
    panel.remove();
    panel=null;pickerChat="";
  }
  function stopTracks(r) {r.stream?.getTracks().forEach(t=>t.stop());clearInterval(r.timer);}
  function discard(restoreFocus = false) {
    const r=rec;
    if(!r) return;
    rec=null;
    if(r.recorder && r.recorder.state!=="inactive") r.recorder.stop();
    stopTracks(r); r.bar.remove(); if(r.url) URL.revokeObjectURL(r.url);
    $("#composer")?.classList.remove("recording");
    if (restoreFocus && r.opener.isConnected) r.opener.focus({ preventScroll: true });
  }
  function cancel() {discard();closePicker();}
  function allowed() {return !!c() && editable() && !note && c().channel!=="SMS";}
  function sync() {
    const sendButton=$('#composer [data-act="send"]'), mic=$("#composer .voice-mic");
    if(!sendButton || !mic) return;
    const voice=allowed() && !attachment && !draftValue().trim();
    mic.hidden=!voice;sendButton.hidden=voice;
  }
  async function deliver(message) {
    if(sendingMedia || sending || !allowed() || active!==message.chat) throw Error("Сначала вернитесь в выбранный диалог");
    const target=c(), session=token;
    sendingMedia=true;
    try {
      if (!message.upload) {
        const res=await fetch("/api/files",{method:"POST",headers:{Authorization:"Bearer "+token,
          "Content-Type":"application/octet-stream","X-Filename":encodeURIComponent(message.name),"X-BeChat-Media":message.kind},body:message.blob,signal:AbortSignal.timeout(120000)});
        const value=await res.json();
        if(!res.ok) throw Error(value.error||"Не удалось загрузить вложение");
        message.upload={...value,kind:message.kind==="voice"?"audio":message.kind};
      }
      if (session!==token) throw Error("Вход изменился. Проверьте переписку.");
      await api("chats/"+encodeURIComponent(message.chat)+"/messages","POST",{id:message.id,file:message.upload,text:message.caption||"",...replyFields(message.quote)},target);
      if(active===message.chat && reply===message.quote) reply=null;
    } finally {sendingMedia=false;}
  }
  async function submitRecording(r) {
    if(r!==rec || !r.message || sendingMedia) return;
    try {
      await deliver(r.message);discard();await refresh();render(active===r.chat);
    } catch(e) {if(rec===r) renderBar(r);toast(e.message);}
  }
  function renderBar(r) {
    const activeElement = document.activeElement;
    const focusedAction = r.bar.contains(activeElement) ? activeElement.dataset.voiceAction : "";
    r.bar.replaceChildren();
    const time=document.createElement("time"), label=document.createElement("span");
    time.textContent=elapsed(r.started ? (r.ended||Date.now())-r.started : 0);
    label.className="voice-hint";r.bar.append(time,label);
    label.textContent=r.message?"Голосовое":!r.started?"Разрешите доступ к микрофону":r.locked?"Запись закреплена":"← Отмена · ↑ Закрепить";
    if(r.message) {
      const audio=document.createElement("audio");
      audio.controls=true; audio.src=r.url;audio.tabIndex=0;
      audio.setAttribute("aria-label","Прослушать запись");
      label.replaceWith(audio);
    }
    function button(id,title,iconName,action) {
      const el=document.createElement("button");
      el.className="icon";el.type="button";el.title=title;el.setAttribute("aria-label",title);el.innerHTML=icon(iconName);
      el.dataset.voiceAction = id;
      el.onclick=action;r.bar.append(el);
    }
    button("cancel","Отменить запись","trash",()=>discard(true));
    if(r.locked && r.started && !r.ended) button("stop","Остановить и прослушать","select",()=>finish(r,false));
    if(r.message || (r.locked && r.started && !r.ended)) button("send","Отправить голосовое","send",()=>r.message?submitRecording(r):finish(r,true));
    if (focusedAction) {
      const current = r.bar.querySelector('[data-voice-action="'+focusedAction+'"]');
      (current || r.bar.querySelector("audio, button"))?.focus({ preventScroll: true });
    }
  }
  function finish(r,sendNow) {
    if(r!==rec || !r.recorder || r.recorder.state!=="recording") return;
    r.sendNow=sendNow;r.ended=Date.now();r.recorder.stop();stopTracks(r);
  }
  async function start(button,event) {
    if(rec || sending || sendingMedia || !allowed()) return;
    if(!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) {toast("Запись с микрофона недоступна в этом браузере");return;}
    closePicker();
    const r=rec={chat:active,quote:reply,opener:button,bar:document.createElement("div"),locked:!event,x:event?.clientX,y:event?.clientY,pointer:event?.pointerId};
    r.bar.className="voice-strip";button.parentElement.append(r.bar);$("#composer").classList.add("recording");renderBar(r);
    if(event) button.setPointerCapture(event.pointerId);
    try {
      const stream=await navigator.mediaDevices.getUserMedia({audio:{echoCancellation:true,noiseSuppression:true},video:false});
      if(rec!==r || active!==r.chat || !allowed()){stream.getTracks().forEach(t=>t.stop());return;}
      r.stream=stream;
      const type=["audio/webm;codecs=opus","audio/ogg;codecs=opus","audio/mp4"].find(t=>MediaRecorder.isTypeSupported(t));
      const recorder=r.recorder=new MediaRecorder(stream,{...(type?{mimeType:type}:{}),audioBitsPerSecond:32000});
      const chunks=[];
      recorder.ondataavailable=e=>{if(e.data.size)chunks.push(e.data);};
      recorder.onerror=()=>{if(rec===r){discard();toast("Не удалось записать звук");}};
      recorder.onstop=()=>{
        stopTracks(r);
        if(rec!==r) return;
        if(active!==r.chat || !allowed()){discard();return;}
        const blob=new Blob(chunks,{type:recorder.mimeType});
        if(!blob.size || r.ended-r.started<250){discard();toast("Слишком короткая запись");return;}
        r.message={id:sid(),chat:r.chat,quote:r.quote,kind:"voice",name:"Голосовое сообщение",blob};
        r.url=URL.createObjectURL(blob);renderBar(r);
        if(r.sendNow) submitRecording(r);
      };
      recorder.start(250);r.started=Date.now();renderBar(r);
      r.timer=setInterval(()=>{if(rec!==r)return; r.bar.querySelector("time").textContent=elapsed(Date.now()-r.started);
        if(Date.now()-r.started>=599000) finish(r,false);},250);
    } catch(e) {if(rec===r){discard();toast(e.name==="NotAllowedError"?"Разрешите микрофон для BeChat в настройках браузера":"Микрофон недоступен");}}
  }
  function mount() {
    if(!allowed()) return;
    const box=$("#composer .composebox"), mic=document.createElement("button");
    mic.type="button";mic.className="icon send voice-mic";mic.innerHTML=icon("mic");
    mic.title="Удерживайте для записи. Нажмите для записи без удержания";
    mic.setAttribute("aria-label","Записать голосовое сообщение");
    mic.onpointerdown=e=>{if(e.button!==0)return;e.preventDefault();start(mic,e);};
    mic.onpointermove=e=>{
      const r=rec;if(!r || r.pointer!==e.pointerId || r.locked)return;
      if(r.x-e.clientX>65) discard();
      else if(r.y-e.clientY>50){r.locked=true;renderBar(r);}
    };
    mic.onpointerup=e=>{
      const r=rec;if(!r || r.pointer!==e.pointerId || r.locked)return;
      if(!r.started || Date.now()-r.started<300){r.locked=true;renderBar(r);}
      else finish(r,true);
    };
    mic.onpointercancel=()=>{if(rec && !rec.locked)discard();};
    mic.onclick=e=>{if(e.detail===0 && !rec)start(mic);};
    box.append(mic);sync();
  }
  const emojiGroups=[
    ["Недавние","clock"],["Смайлы","smile"],["Люди","user"],["Животные","paw"],
    ["Еда","utensils"],["Места","location"],["Занятия","ball"],["Предметы","brief"],
    ["Символы","star"],["Флаги","flag"],["Компоненты","grid","Тоны и волосы"],
  ];
  function recents() {
    try {const value=JSON.parse(localStorage.getItem("bechat-recent-emoji")||"[]");return Array.isArray(value)?value:[];}
    catch {return [];}
  }
  function rememberEmoji(value) {
    try {
      localStorage.setItem("bechat-recent-emoji",JSON.stringify([value,...recents().filter(x=>x!==value)].slice(0,36)));
    } catch {}
  }
  async function picker() {
    if(panel){closePicker(true);return;} if(rec || !c() || !editable())return;
    const host=panel=document.createElement("section"), chat=pickerChat=active;
    const opener=$('#composer [data-act="emoji"]');
    let caret=draftSelection();
    host.dataset.channel=c().channel;
    host.addEventListener("pointerdown",event=>{
      if (host.dataset.type==="emoji" && event.target.closest(".emoji-glyph")) event.preventDefault();
    });
    host.id="composer-media-picker";
    opener.setAttribute("aria-expanded","true");
    opener.setAttribute("aria-controls",host.id);
    host.className="animation-picker";host.setAttribute("aria-label","Эмодзи, GIF и стикеры");
    host.innerHTML='<header><button data-type="emoji">Эмодзи</button><button data-type="sticker">Стикеры</button><button data-type="gif">GIF</button><button class="icon dismiss" aria-label="Закрыть">×</button></header><div class="emoji-groups" role="group" aria-label="Категории эмодзи" hidden></div><input type="search" maxlength="100"><div class="animation-grid"></div><footer><span role="status" tabindex="-1"></span><button class="next" hidden>Ещё</button><button class="retry" hidden>Повторить загрузку</button></footer>';
    const body=$("#dialog .chatbody");
    body.parentElement.append(host);
    positionPicker();
    pickerPosition.observe(body);
    pickerPosition.observe($("#composer"));
    const input=host.querySelector("input"), grid=host.querySelector(".animation-grid"), status=host.querySelector('[role="status"]');
    const more=host.querySelector(".next"), retry=host.querySelector(".retry");
    const groups=host.querySelector(".emoji-groups");
    let category=recents().length?"Недавние":"Смайлы";
    let type="emoji", generation=0, next=null, timer=0, picking=false, pending=null;
    function rememberCaret(){caret=draftSelection()||caret;}
    if (!allowed()) for (const b of host.querySelectorAll('[data-type]:not([data-type="emoji"])')) b.hidden=true;
    for (const [label, symbol, caption=label] of emojiGroups) {
      const b=document.createElement("button");
      b.type="button";
      b.innerHTML=icon(symbol)+"<span>"+esc(caption)+"</span>";
      b.dataset.category=label;
      b.setAttribute("aria-pressed",String(label===category));
      b.onclick=()=>{
        const heading=!input.value.trim() && Array.from(grid.querySelectorAll(".emoji-section"))
          .find(item=>item.dataset.category===label);
        showCategory(label);
        clearTimeout(timer);
        if (heading) {
          grid.scrollTop=heading.offsetTop;
          return;
        }
        input.value="";
        list();
      };
      groups.append(b);
    }
    async function choose(item,button) {
      if(picking || chat!==active)return;
      if(type==="emoji") {
        const draft=$("#draft");
        if (!draft) return;
        draft.focus();
        if (caret) setDraftSelection(draft,caret.start,caret.end);
        replaceDraftSelection(item.glyph);
        rememberCaret();
        rememberEmoji(item.glyph);
        return;
      }
      const selectedType=type, quote=reply;
      picking=true;button.disabled=true;status.textContent="Отправляем…";
      try {
        const key=selectedType+":"+item.id;
        if(pending?.key!==key) {
          const res=await fetch("/api/library/file?"+new URLSearchParams({type:selectedType,id:item.id}),{headers:{Authorization:"Bearer "+token}});
          if(!res.ok)throw Error("Не удалось загрузить анимацию");
          pending={key,id:sid(),chat,quote,kind:selectedType,blob:await res.blob(),name:item.name.replace(/\.gif$/i,"")+".gif",caption:item.attribution||""};
        }
        if(host!==panel || chat!==active || !allowed()) return;
        await deliver(pending);
        if (host===panel) closePicker(true);
        await refresh();render(active===chat);
      } catch(e){if(host===panel){status.textContent=e.message;button.disabled=false;}}finally{picking=false;}
    }
    function showCategory(label) {
      category=label;
      for (const button of groups.children)
        button.setAttribute("aria-pressed",String(button.dataset.category===label));
    }
    function onEmojiScroll() {
      if (type!=="emoji" || input.value.trim()) return loadMoreEmoji();
      const headings=grid.querySelectorAll(".emoji-section");
      let section=headings[0];
      for (const heading of headings) {
        if (heading.offsetTop>grid.scrollTop+16) break;
        section=heading;
      }
      if (grid.scrollTop > 0 && grid.scrollHeight - grid.clientHeight - grid.scrollTop <= 1 &&
          headings.length && headings[headings.length - 1].dataset.category === emojiGroups.at(-1)[0])
        section = headings[headings.length - 1];
      if (section && section.dataset.category!==category)showCategory(section.dataset.category);
      loadMoreEmoji();
    }
    function loadMoreEmoji() {
      if (host!==panel || type!=="emoji" || next==null || !grid.clientHeight) return;
      if (grid.scrollHeight-grid.scrollTop-grid.clientHeight < 120) {
        const offset=next;
        next=null;
        list(true,offset);
      }
    }
    grid.addEventListener("scroll",onEmojiScroll,{passive:true});
    async function list(append=false, page=next) {
      if(host!==panel)return;
      const gen=++generation, q=input.value.trim().toLocaleLowerCase(), offset=append?page:0;
      const restoreFocus = [more,retry].includes(document.activeElement);
      const firstAdded = append ? grid.childElementCount : 0;
      if(restoreFocus)status.focus({preventScroll:true});
      next=null;
      if(!append){grid.replaceChildren();grid.scrollTop=0;}
      more.hidden=true;retry.hidden=true;status.textContent="Загружаем…";
      try {
        let result,credit;
        if(type==="gif"){result=await api("library?"+new URLSearchParams({q,offset}));credit="Wikimedia Commons";}
        else if(type==="sticker"){
          catalogue ||= fetch("/assets/animated-emoji.json").then(r=>{if(!r.ok)throw Error();return r.json();}).catch(e=>{catalogue=null;throw e;});
          const all=(await catalogue).filter(row=>row.slice(1).join(" ").toLocaleLowerCase().includes(q));
          result={items:all.slice(offset,offset+36).map(([id,glyph,name])=>({id,name,glyph,thumb:"https://fonts.gstatic.com/s/e/notoemoji/latest/"+id+"/512.webp"})),next:offset+36<all.length?offset+36:null};
          credit="Google Noto Emoji · CC BY 4.0";
        } else {
          emojiCatalogue ||= fetch("/assets/emoji-catalogue.json?v=2").then(res=>{
            if(!res.ok)throw Error();
            return res.json();
          }).catch(error=>{emojiCatalogue=null;throw error;});
          const all=await emojiCatalogue;
          const fold=value=>value.toLocaleLowerCase("ru").replaceAll("ё","е");
          const words=fold(q).split(/\s+/).filter(Boolean);
          const section=append ? page.category : emojiGroups.findIndex(([label])=>label===category);
          const start=append ? page.offset : 0;
          const itemsFor=label=>label==="Недавние"
            ? recents().map(emoji=>all.find(row=>row[0]===emoji)).filter(Boolean)
            : all.filter(row=>row[1]===label);
          const items=q ? all.filter(row=>words.every(word=>fold(row.join(" ")).includes(word))) : itemsFor(emojiGroups[section][0]);
          const following=section+1<emojiGroups.length ? {category:section+1,offset:0} : null;
          result={
            items:items.slice(start,start+84).map(([glyph,,name])=>({glyph,name})),
            next:start+84<items.length ? {category:section,offset:start+84} : q ? null : following,
            section:!q && start===0 ? emojiGroups[section] : null,
          };
          credit="";
        }
        if(gen!==generation || panel!==host)return;
        if (result.section) {
          const [label,,caption=label]=result.section;
          const heading=document.createElement("h3");
          heading.className="emoji-section";
          heading.dataset.category=label;
          heading.textContent=caption;
          grid.append(heading);
        }
        for(const item of result.items){
          const b=document.createElement("button");b.type="button";b.title=item.name;b.setAttribute("aria-label",item.name);
          b.textContent=item.glyph||item.name;
          if(type==="emoji")b.className="emoji-glyph";
          if(item.thumb){const img=new Image();img.loading="lazy";img.alt=item.name;img.referrerPolicy="no-referrer";img.src=item.thumb;b.replaceChildren(img);img.onerror=()=>{b.textContent=item.glyph||item.name;};}
          b.onclick=()=>choose(item,b);grid.append(b);
        }
        next=result.next;more.hidden=next==null || type==="emoji";
        if (type==="emoji") requestAnimationFrame(loadMoreEmoji);
        status.textContent=grid.childElementCount?credit:"Ничего не найдено";
        if(restoreFocus && document.activeElement===status)
          (grid.children[firstAdded] || host.querySelector('[aria-pressed="true"]')).focus({preventScroll:true});
      }catch{
        if(gen!==generation || host!==panel)return;
        status.textContent="Не удалось загрузить библиотеку";
        retry.onclick=()=>list(append,offset);
        retry.hidden=false;
        if(restoreFocus && document.activeElement===status)retry.focus({preventScroll:true});
      }
    }
    function select(value){type=value;input.value="";groups.hidden=type!=="emoji";
      host.dataset.type=type;
      input.placeholder=type==="emoji"?"Найти эмодзи":type==="gif"?"Поиск GIF":"Поиск стикеров";
      input.setAttribute("aria-label",input.placeholder);
      for(const b of host.querySelectorAll("[data-type]"))b.setAttribute("aria-pressed",String(b.dataset.type===type));list();}
    host.querySelector(".dismiss").onclick=()=>closePicker(true);
    for(const b of host.querySelectorAll("[data-type]"))b.onclick=()=>select(b.dataset.type);
    input.oninput=()=>{generation++;next=null;clearTimeout(timer);timer=setTimeout(()=>list(),220);};
    more.onclick=()=>list(true);select("emoji");
    host.querySelector('[data-type="emoji"]').focus({preventScroll:true});
  }
  document.addEventListener("pointerdown",e=>{if(panel&&!panel.contains(e.target)&&!e.target.closest('[data-act="emoji"]'))closePicker();});
  document.addEventListener("keydown", e => {
    if (e.key !== "Escape" || e.defaultPrevented || document.querySelector("dialog[open]") || !(rec || panel)) return;
    e.preventDefault();
    if (rec) discard(rec.bar.contains(document.activeElement));
    if (panel) closePicker(true);
  });
  window.addEventListener("pagehide",cancel);
  document.addEventListener("visibilitychange",()=>{if(document.hidden && rec && !rec.ended)discard();});
  return {mount,sync,cancel,picker,preserve:(id,isNote)=>(!isNote&&rec?.chat===id)||(panel && pickerChat===id)};
})();
