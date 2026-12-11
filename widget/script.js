define(["jquery"], function ($) {
  "use strict";
  return function BeChatWidget() {
    const self = this,
      ns = ".bechatWidget";
    const badgeDots=[
      [51,25],[64,25],[77,25],[90,25],[38,38],[51,38],[103,38],[51,51],[103,51],
      [25,64],[38,64],[51,64],[64,64],[77,64],[90,64],[51,77],[103,77],
      [38,90],[51,90],[103,90],[51,103],[64,103],[77,103],[90,103],
    ];
    const badge='<svg viewBox="12 12 104 104" aria-hidden="true" focusable="false"><g fill="currentColor">'+
      badgeDots.map(([x,y])=>'<circle cx="'+x+'" cy="'+y+'" r="4.55"/>').join("")+'</g></svg>';
    const assets={Telegram:"telegram",WhatsApp:"whatsapp",MAX:"max","ВКонтакте":"vk"};
    function channelLogo(channel) {
      const wrapper=document.createElement("span");
      wrapper.className="bechat-channel";
      if(channelMarks[channel]) {
        const [color,path]=channelMarks[channel];
        wrapper.innerHTML='<svg viewBox="0 0 24 24" fill="'+color+'" aria-hidden="true"><path fill-rule="evenodd" d="'+path+'"/></svg>';
      }
      const origin=source(false);
      if(origin && assets[channel]){
        const img=document.createElement("img");
        img.alt="";
        img.addEventListener("load",()=>wrapper.replaceChildren(img),{once:true});
        img.src=new URL("/assets/channels/"+assets[channel]+".png",origin).href;
      }
      return wrapper;
    }
    const channelMarks = {
      Telegram: ["#83beff", "M4 11 20 4l-3.5 16-5-4-3 3v-6l8-5-9 4z"],
      WhatsApp: ["#75dda8", "M6 17 4 21l5-1a9 9 0 1 0-3-3Zm3-10 .9-.3 1.4 2.7-1 1c.7 1.9 1.8 3 3.8 3.7l1-1 2.7 1.4-.3.9c-.4 1.7-2 2-3.3 1.4-3.3-1.3-5.8-3.8-7-7.1C7 8.5 7.4 7.4 9 7Z"],
      MAX: ["#c2aaff", "M12 2.5c5.8 0 9.5 3.9 9.5 9.1 0 5.3-3.9 9.1-9.2 9.1-1.6 0-3.3-.4-4.6-1.2-1 .9-2.7 1.8-4 1.8-.8 0-.8-.7-.5-1.4.4-1.2.4-2.8.2-4.4a9.3 9.3 0 0 1-.9-3.9c0-5.2 3.8-9.1 9.5-9.1Zm.2 5c-2.8 0-4.7 1.8-4.7 4.5 0 1.5.4 2.8.2 3.8l1.5-.8c.9.9 2 1.3 3.1 1.3 2.7 0 4.6-1.9 4.6-4.5 0-2.5-2-4.3-4.7-4.3Z"],
      "ВКонтакте": ["#85b9ff", "M4 7h3c.2 4.4 2.1 6.3 3.6 6.7V7h2.8v3.8c1.5-.2 3-1.9 3.5-3.8h2.8c-.4 2.4-2.3 4.1-3.6 4.8 1.3.6 3.5 2.1 4.3 5.2h-3.1c-.6-1.9-2-3.4-3.9-3.6V17H13C7.4 17 4.2 13.2 4 7Z"],
      SMS: ["#27bd54", "M12 2C-1 2-1 16 6 18l-2 4 6-3C25 21 26 2 12 2Z"],
    };
    const menuRequests = new Map(), menuGroups = new WeakMap();
    let menuSequence = 0;
    const menuKey = phone => [currentUID(),location.pathname,phone].join("|");
    const validPhone = phone => /^\+[1-9]\d{6,14}$/.test(phone);
    function widgetStyles(){
      if(document.getElementById("bechat-widget-style"))return;
      const sheet=document.createElement("style");sheet.id="bechat-widget-style";
      sheet.textContent=`.bechat-caption.card-widgets__widget__caption {position:relative;box-sizing:border-box;display:flex;align-items:center;min-height:36px;padding:0 30px 0 10px;background:#132543;color:#dfe7ff;cursor:pointer}
.bechat-caption .card-widgets__widget__caption__logo,.bechat-caption .card-widgets__widget__caption__logo_min {display:none!important}
.bechat-caption .bechat-badge {display:inline-flex;align-items:center;gap:9px;pointer-events:none;font:600 13px/1.2 system-ui,sans-serif;color:inherit}
.bechat-badge svg {width:25px;height:25px;flex:none}
#bechat-panel .bechat-panel-close {color:var(--bechat-panel-ink,white)}
#bechat-panel .bechat-panel-close:hover {color:#ff485d}
#bechat-panel .bechat-panel-close:focus-visible {outline:2px solid currentColor}
@media(prefers-reduced-motion:no-preference){#bechat-panel .bechat-panel-close {transition:color .16s}}
.bechat-phone-mark {width:18px;height:18px;display:inline-grid;place-items:center;flex:none;margin-right:6px;vertical-align:middle}
.bechat-phone-mark svg {width:100%;height:100%;display:block}
.bechat-channel {display:inline-flex;flex:none;width:17px;height:17px;vertical-align:middle}
.bechat-channel img,.bechat-channel svg {width:100%;height:100%;object-fit:contain}
.bechat-sidebar .nav__menu__item__icon {display:grid;place-items:center}
.bechat-sidebar svg {display:block;width:24px;height:24px}
.bechat-sidebar:focus-visible {outline:1px solid currentColor;outline-offset:-2px}
.bechat-phone-choices .bechat-channel {width:18px;height:18px}
.bechat-phone-choices .bechat-phone-choice.tips-item {box-sizing:border-box;width:100%;min-height:36px;display:flex;align-items:center;gap:6px;padding:4px 8px 4px var(--bechat-action-inset,16px);text-align:left;border:0;background:transparent;color:inherit;cursor:pointer;font:inherit}
.bechat-phone-choice span:last-child {display:grid;min-width:0;gap:1px}
.bechat-phone-choice small {font-size:11px;opacity:.82;overflow:hidden;text-overflow:ellipsis}
.bechat-phone-message {display:block;max-width:230px;padding:5px 8px;font-size:12px;white-space:normal}
.bechat-phone-retry {min-height:30px}
.bechat-phone-choice.tips-item:hover,.bechat-phone-choice.tips-item:focus-visible {background:rgba(127,157,236,.18)}
.card-widgets__widget:has(>.bechat-caption)>.card-widgets__widget__body {padding:7px 8px;background:#0c1931}
.bechat-actions {display:grid;grid-template-columns:minmax(0,1fr) 34px;gap:6px}
.bechat-actions button {height:34px;display:grid;place-items:center;min-width:0;padding:0 4px;border:1px solid transparent;border-radius:5px;cursor:pointer;transition:background .15s,transform .15s}
.bechat-actions button:focus-visible {outline:2px solid #a6baff;outline-offset:2px}
.bechat-actions .bechat-open {background:#afc2ff;color:#112345;font:650 11px/1.2 system-ui,sans-serif;text-transform:uppercase;letter-spacing:.025em}
.bechat-actions .bechat-open:hover {background:#ced9ff}
.bechat-actions .bechat-settings {background:#1b315d;border-color:#324d80;color:#c4d2ff}
.bechat-actions .bechat-settings:hover {background:#284477}
.bechat-settings svg {width:16px;height:16px}
.bechat-actions button:active {transform:translateY(1px)}
.bechat-history {box-sizing:border-box;clear:both;margin:7px 0;padding:8px 12px;border:1px solid #324565;border-radius:6px;background:#0e1c36;color:#e3ebff;font:13px/1.4 system-ui,sans-serif}
.bechat-history header {color:#b4c7f1;text-align:center;font-size:12px;font-weight:600;display:flex;align-items:center;justify-content:center;flex-wrap:wrap;gap:7px}
.bechat-history .bechat-presence {border-radius:8px;padding:1px 5px;background:#1a3055;color:#d0dcfa;font-weight:450}
.bechat-history .bechat-presence.online::before {content:"";display:inline-block;width:5px;height:5px;background:#69ddac;border-radius:50%;margin:0 4px 1px 0}
.bechat-history>div {display:flex;margin:5px 0}
.bechat-history .out {justify-content:flex-end}
.bechat-history>div>div {max-width:78%;padding:6px 10px;border-radius:8px;background:#192a46;overflow-wrap:anywhere}
.bechat-history .out>div {background:#234479}
.bechat-history p {margin:2px 0;color:inherit;white-space:pre-wrap}
.bechat-history small {font-size:11px;color:#ccdaf6}
@media(prefers-reduced-motion:reduce){.bechat-actions button{transition:none}}`;
      document.head.append(sheet);
    }
    function dressCaption(){
      for(const caption of document.querySelectorAll(".bechat-caption")){
        if(caption.querySelector(".bechat-badge"))continue;
        const label=document.createElement("span");
        label.className="bechat-badge";label.innerHTML=badge+"<span>BeChat</span>";caption.append(label);
      }
    }
    function dressPhoneMenu() {
      const actions = document.querySelectorAll('.card-cf-actions-tip .js-cf-actions-item[data-type="phone"][data-widget]');
      const visited = new Set();
      for (const action of actions) {
        if (!action.dataset.bechatPhone && action.textContent.trim() !== "Написать через BeChat") continue;
        const menu = action.closest(".card-cf-actions-tip");
        if (visited.has(menu)) continue;
        visited.add(menu);
        let group = menuGroups.get(menu);
        for (const copy of menu.querySelectorAll(".bechat-phone-choices"))
          if (copy !== group) copy.remove();
        if (!action.dataset.bechatPhone) {
          const mark = document.createElement("span");
          mark.className = "bechat-phone-mark";
          mark.innerHTML = badge;
          action.querySelector(".tips-icon-container")?.replaceWith(mark);
          action.dataset.bechatPhone = "true";
        }
        const field = action.closest(".js-linked-with-actions")?.querySelector("input.control-phone__formatted");
        const actionPhone = normalized(action.dataset.value);
        const phone = validPhone(actionPhone) ? actionPhone : normalized(field?.value);
        const key = menuKey(phone);
        if (!validPhone(phone)) {
          group?.remove();
          continue;
        }
        if (group?.bechatKey !== key) {
          group?.remove();
          group = document.createElement("div");
          group.className = "bechat-phone-choices";
          group.bechatKey = key;
          menuGroups.set(menu,group);
        }
        const reopened=!group.isConnected || group.previousElementSibling!==action;
        if (reopened) {
          action.after(group);
          const mark = action.querySelector(".bechat-phone-mark");
          if (mark && mark.offsetWidth) {
            const inset = mark.getBoundingClientRect().left - group.getBoundingClientRect().left;
            group.style.setProperty("--bechat-action-inset", Math.max(0,inset)+"px");
          }
        }
        let request = menuRequests.get(key);
        if (!request || ((reopened || group.bechatRequest !== request) && request.until < Date.now())) {
          request = startMenuRequest(key,phone);
        }
        sendMenuRequest(request);
        paintPhoneMenu(group,request);
      }
    }
    function startMenuRequest(key,phone) {
      if (menuRequests.size >= 30 && !menuRequests.has(key)) {
        const oldest = menuRequests.keys().next().value;
        clearTimeout(menuRequests.get(oldest).timer);
        menuRequests.delete(oldest);
      }
      const request = {key,phone,id:String(++menuSequence),until:Infinity};
      request.timer = setTimeout(()=>{
        if (menuRequests.get(key)!==request) return;
        request.result = {error:request.frame ? "BeChat не успел загрузить каналы." : "Не удалось подключиться к BeChat."};
        request.until = 0;
        dressPhoneMenu();
      },15000);
      menuRequests.set(key,request);
      return request;
    }
    function sendMenuRequest(request) {
      if (request.result || request.frame || !feed?.isConnected || authorizedFrames.get(feed)!==currentUID()) return;
      request.frame = feed;
      feed.contentWindow.postMessage({type:"bechat:menu:channels",phone:request.phone,requestId:request.id},new URL(feed.src).origin);
    }
    function paintPhoneMenu(group,request) {
      if (group.childElementCount && group.bechatRequest===request && group.bechatResult===request.result && group.bechatFrame===request.frame) return;
      group.bechatRequest = request;
      group.bechatResult = request.result;
      group.bechatFrame = request.frame;
      const { options = [], error, emptyReason } = request.result || {};
      const rows = [];
      for (const { id, channel, label, corporate, writable } of options) {
        const row = document.createElement("button");
        row.type = "button";
        row.className = "tips-item bechat-phone-choice";
        row.append(channelLogo(channel));
        const text = document.createElement("span"), detail = document.createElement("small");
        text.append(channel);
        const kind = corporate ? "Общий" : "Личный";
        detail.textContent = (label ? kind+" · "+label : kind+" аккаунт") + (writable ? "" : " · Только чтение");
        text.append(detail);
        row.append(text);
        row.addEventListener("click",event=>{
          event.stopPropagation();
          show("phone",request.phone,id);
        });
        rows.push(row);
      }
      if (!rows.length) {
        const message = document.createElement("span");
        message.className = "bechat-phone-message";
        message.setAttribute("role","status");
        message.textContent = request.result
          ? error || emptyReason || "Нет доступных каналов для этой сделки."
          : request.frame ? "Загружаем каналы BeChat…" : "Подключаем BeChat…";
        rows.push(message);
        if (request.result) {
          const retry = document.createElement("button");
          retry.type = "button";
          retry.className = "tips-item bechat-phone-choice bechat-phone-retry";
          retry.textContent = "Обновить список";
          retry.addEventListener("click",event=>{
            event.stopPropagation();
            startMenuRequest(request.key,request.phone);
            dressPhoneMenu();
          });
          rows.push(retry);
        }
      }
      group.replaceChildren(...rows);
    }
    function source(context) {
      let url;
      try {
        url = new URL(self.get_settings().service_url || "");
      } catch {
        return null;
      }
      if (url.protocol !== "https:" || url.username || url.password)
        return null;
      const target = new URL("/", url.origin);
      target.searchParams.set("embed", "1");
      target.searchParams.set("crmIdentities", "1");
      const uid=String((window.AMOCRM||window.APP)?.constant("user")?.id||"");
      if (/^[1-9]\d*$/.test(uid)) target.searchParams.set("crmUser",uid);
      if (context) {
        const card = location.pathname.match(
          /^\/(leads|contacts)\/detail\/(\d+)/,
        );
        if (card) {
          target.searchParams.set("entity", card[1]);
          target.searchParams.set("entityId", card[2]);
        }
      }
      return target.href;
    }
    const frames = new Set();
    let feed, observer, panel, resizePanel, opener, panelPath, contactSignature = "", lastContacts = [], photosById = new Map();
    const normalized=value=>{
      let n=String(value||"").replace(/[^\d]/g,"").replace(/^00/,"");
      if (/^8\d{10}$/.test(n)) n="7"+n.slice(1);
      return "+"+n;
    };
    function crmIdentifiers(entity) {
      const phones=new Set(), usernames=new Set(), messengerIds=new Set();
      for(const f of entity?.custom_fields_values||[]){
        for(const v of f.values||[]){
          const label=[f.field_name,f.field_code,v.enum_code].filter(Boolean).join(" ").toLowerCase();
          const raw=String(v.value||"").trim();
          const tg=/telegram|телеграм|(?:^|[\s_])tg(?:[\s_]|$)/i.test(label);
          const messaging=/whatsapp|ватсап|(?:^|[\s_])max(?:[\s_]|$)|макс/i.test(label);
          const compactLabel=label.replace(/[^a-zа-я0-9]/gi,"");
          const maxId=/^(?:maxid|maxuserid|idmax)(?:wz|wazzup)?$/.test(compactLabel);
          const tgId=/^(?:telegramid|telegramuserid|tgid|idtelegram)(?:wz|wazzup)?$/.test(compactLabel);
          if((maxId||tgId) && /^[1-9]\d{0,18}$/.test(raw))messengerIds.add((maxId?"maxid:":"tgid:")+raw);
          if(!maxId && !tgId && (f.field_code==="PHONE" || /телефон|phone/.test(label) ||
              ((tg||messaging) && /^(?:\+|00|[78]\d{10}$)/.test(raw)))){
            if(!/id сообщения|message.?id|chat.?id|telegramid|whatsapplid/.test(label) && /^(?:\+|00)?[\d ()-]{7,24}$/.test(raw)){
              let value=raw.replace(/[ ()-]/g,"").replace(/^00/,"+");
              value=normalized(value);if(/^\+[1-9]\d{6,14}$/.test(value))phones.add(value);
            }
          }
          if((tg && !/message|сообщени|chat.?id|telegramid|id.?telegram|id.?телеграм/.test(label)) || /^https?:\/\/(?:t\.me|telegram\.me)\//i.test(raw)){
            const handle=raw.replace(/^(?:https?:\/\/)?(?:t\.me|telegram\.me)\//i,"").replace(/\/$/,"").replace(/^@/,"").toLowerCase();
            if(/^[a-z][a-z0-9_]{2,31}$/.test(handle))usernames.add(handle);
          }
        }
      }
      return {phones:[...phones],usernames:[...usernames],messengerIds:[...messengerIds]};
    }
    async function crmGet(url) {
      const r=await fetch(url,{credentials:"same-origin",headers:{Accept:"application/json"}});
      if(!r.ok)throw Error("amoCRM temporarily unavailable");
      return r.status===204?{}:r.json();
    }
    async function findCrmContact(key) {
      const separator=key.indexOf(":");
      const type=separator<0?"phone":key.slice(0,separator);
      const value=separator<0?key:key.slice(separator+1);
      const exact=new Map();
      const matchesKey=entry=>type==="phone"?entry.phones.includes(value):
        type==="tg"?entry.usernames.includes(value):entry.messengerIds.includes(key);
      for(const entity of ["contacts","leads"]){
        const endpoint="/api/v4/"+entity;
        let path=new URL(endpoint,location.origin);
        path.search=new URLSearchParams({query:type==="phone"?value.slice(1):value,with:entity==="contacts"?"leads":"contacts",limit:"100"});
        while(path) {
          const data=await crmGet(path);
          for(const item of data._embedded?.[entity]||[]) {
            const ids=crmIdentifiers(item);
            if(!matchesKey(ids))continue;
            if(entity==="contacts"){
              exact.set(String(item.id),{id:String(item.id),leads:(item._embedded?.leads||[]).map(lead=>String(lead.id))});
              continue;
            }
            const lead=String(item.id);
            const contacts=item._embedded?.contacts||[];
            const known=contacts.map(c=>exact.get(String(c.id))).filter(Boolean);
            if(known.length===1){
              if(!known[0].leads.includes(lead))known[0].leads.push(lead);
            } else if(!known.length) exact.set("lead:"+lead,{id:"lead:"+lead,leads:[lead]});
          }
          const next=data._links?.next?.href;
          path=next?new URL(next,location.origin):null;
          if(path && (path.origin!==location.origin || path.pathname!==endpoint))break;
        }
      }
      return [...exact.values()];
    }
    let refreshedAt=0, loadingCard=null, cachedCard=null, cardTimer=0;
    function publishCard(current,card) {
      if(current!==feed || !current.isConnected)return;
      lastContacts=card.contacts;
      current.contentWindow.postMessage({type:"bechat:contacts",...card},new URL(current.src).origin);
    }
    async function requestPhotos(force=false) {
      const current=feed;
      if(!current?.isConnected)return;
      if(force && cachedCard)publishCard(current,cachedCard);
      if(loadingCard===current || Date.now()-refreshedAt<20000)return;
      loadingCard=current;refreshedAt=Date.now();
      try{
        const lead=await crmGet("/api/v4/leads/"+current.dataset.lead+"?with=contacts");
        if(String(lead.id)!==current.dataset.lead || current!==feed)return;
        const contacts=[],linked=lead._embedded?.contacts||[];
        if(linked.length>100)return;
        for(let i=0;i<linked.length;i+=4){
          const batch=await Promise.all(linked.slice(i,i+4).map(c=>crmGet("/api/v4/contacts/"+Number(c.id))));
          for(const c of batch){
            if(!c.id || !batch.length)return;
            contacts.push({id:String(c.id),...crmIdentifiers(c)});
          }
        }
        if(current!==feed)return;
        const card={contacts,leadFields:crmIdentifiers(lead)}, key=JSON.stringify(card);
        if(key!==contactSignature || force){contactSignature=key;cachedCard=card;publishCard(current,card);}
      }catch{/* Do not replace saved identifiers with a partial card after a network error. */}
      finally{if(loadingCard===current)loadingCard=null;}
    }
    function invalidateCard() {
      clearTimeout(cardTimer);
      cardTimer=setTimeout(()=>{
        refreshedAt=0;
        requestPhotos();
        clearMenuRequests();
        dressPhoneMenu();
      },1000);
    }
    function putPhotos() {
      for (const form of document.querySelectorAll(".js-card-fields form.linked-form[action*='/contacts/']")) {
        const holder=form.querySelector(".linked-form__field-userpic_inner");
        if (!holder) continue;
        const id=form.querySelector("input[name='ID']")?.value;
        const photos=photosById.get(id)||[];
        const previous=holder.querySelector(".bechat-contact-photos");
        const key=photos.map(p=>p.channel+p.src).join("|");
        if (previous?.bechatKey===key) continue;
        previous?.remove();
        if (!photos.length) continue;
        const strip=document.createElement("span");
        strip.className="bechat-contact-photos";
        strip.bechatKey=key;
        strip.style.cssText="position:absolute;inset:0;display:flex;align-items:center;pointer-events:none;z-index:1";
        holder.style.position="relative";
        photos.forEach((p,index)=>{
          const img=document.createElement("img");
          img.src=p.src; img.title=p.channel; img.alt=p.channel;
          img.style.cssText="width:"+ (index?15:30)+"px;height:"+(index?15:30)+"px;object-fit:cover;border-radius:50%;"+(index?"margin:16px 0 0 -9px;":"");
          strip.append(img);
        });
        holder.append(strip);
      }
    }
    const authorizedFrames=new Map(), delegated=new Map();
    const currentUID=()=>String((window.AMOCRM||window.APP)?.constant("user")?.id||"");
    function onIdentity(event) {
      const message = event.data;
      if (panel && event.source===panel.querySelector("iframe")?.contentWindow &&
          event.origin===new URL(panel.querySelector("iframe").src).origin && message?.type==="bechat:panel:close") {leave();return;}
      if (feed?.isConnected && event.source === feed.contentWindow && event.origin === new URL(feed.src).origin) {
        if (message?.type === "bechat:menu:channels:result" && Array.isArray(message.options)) {
          const request = menuRequests.get(menuKey(message.phone));
          if (!request || request.frame!==feed || message.requestId!==request.id) return;
          clearTimeout(request.timer);
          const options = message.options.filter(option=>option && typeof option.id === "string" && Object.hasOwn(channelMarks,option.channel));
          request.result = {options,
            error:typeof message.error === "string" ? message.error : "",
            emptyReason:typeof message.emptyReason === "string" ? message.emptyReason : "",
          };
          request.until = options.length ? Date.now()+10000 : 0;
          dressPhoneMenu();
          return;
        }
        if(message?.type==="bechat:feed:history" && message.lead===feed.dataset.lead && Array.isArray(message.items)){
          const seen=new Set();
          history=message.items.filter(m=>m && !seen.has(m.id) && seen.add(m.id) && Number.isFinite(Date.parse(m.at)))
            .map(m=>({...m,presence:message.presence?.[m.chat],when:civil(Date.parse(m.at))})).sort((a,b)=>a.when-b.when);
          scheduleHistory();
        }
        if (message?.type === "bechat:feed:size" && Number.isFinite(message.height)) {
          const height = Math.min(540, Math.max(64, Math.ceil(message.height))) + "px";
          if (feed.style.height !== height) keepFeedPosition(feed.parentElement, () => { feed.style.height = height; });
        }
        if (message?.type === "bechat:feed:open") show();
        if (message?.type === "bechat:contacts:ready") requestPhotos(true);
        if (message?.type === "bechat:contacts:photos" && Array.isArray(message.items)) {
          photosById=new Map(message.items.filter(x=>lastContacts.some(c=>c.id===x.id)).map(x=>[
            x.id,(x.photos||[]).filter(p=>typeof p.src==="string" && p.src.length<36100 && /^data:image\/jpeg;base64,\/9j\//.test(p.src)).slice(0,4)
          ]));
          putPhotos();
        }
      }
      const originFrame=[...frames].find(el=>el.isConnected && el.contentWindow===event.source && event.origin===new URL(el.src).origin);
      if (message?.type==="bechat:theme" && originFrame && originFrame.parentElement===panel) {
        const hex = value=>typeof value==="string" && /^#[0-9a-f]{6}$/i.test(value);
        if (hex(message.background) && hex(message.ink)) {
          panel.style.backgroundColor = message.background;
          panel.style.setProperty("--bechat-panel-ink", message.ink);
          panel.style.borderColor = "color-mix(in srgb, currentColor 18%, transparent)";
          panel.style.color = message.ink;
        }
        return;
      }
      if(originFrame && message?.type==="bechat:crm:lead-names" && Array.isArray(message.ids)){
        const ids=[...new Set(message.ids)].filter(id=>/^[1-9]\d{0,15}$/.test(id)).slice(0,30);
        const source=event.source, destination=event.origin;
        void (async()=>{
          const names={};
          for(let i=0;i<ids.length;i+=4){
            await Promise.all(ids.slice(i,i+4).map(async id=>{
              try {
                const lead=await crmGet("/api/v4/leads/"+id);
                if(String(lead.id)===id && typeof lead.name==="string")names[id]=lead.name.slice(0,240);
              } catch {}
            }));
          }
          if(originFrame.isConnected)source.postMessage({type:"bechat:crm:lead-names:result",names},destination);
        })();
        return;
      }
      if (originFrame===feed && originFrame && message?.type==="bechat:crm:find") {
        const source=event.source,dest=event.origin,key=message.key||message.phone;
        if(!/^(?:\+[1-9]\d{6,14}|tg:[a-z][a-z0-9_]{2,31}|(?:maxid|tgid):[1-9]\d{0,18})$/.test(key||""))return;
        findCrmContact(key).then(matches=>source.postMessage({type:"bechat:crm:matches",key,phone:key.startsWith("+")?key:null,matches},dest))
          .catch(()=>source.postMessage({type:"bechat:crm:matches",key,phone:key.startsWith("+")?key:null,matches:null},dest));
        return;
      }
      if (originFrame && message?.type==="bechat:sso:active" && String(message.uid)===currentUID()) {
        authorizedFrames.set(originFrame,String(message.uid));
        const user=(window.AMOCRM||window.APP)?.constant("user");
        if(originFrame!==feed && typeof user?.avatar==="string" && user.avatar){
          const frame=originFrame, uid=String(user.id), dest=event.origin;
          (async()=>{
            const url=new URL(user.avatar,location.origin);
            if(url.protocol!=="https:" || ![location.hostname,"st1.amocrm.ru","st2.amocrm.ru","st3.amocrm.ru"].includes(url.hostname))return;
            const response=await fetch(url,{referrerPolicy:"no-referrer"});
            if(!response.ok)return;
            const blob=await response.blob();
            if(blob.size>2000000 || !["image/jpeg","image/png","image/webp"].includes(blob.type))return;
            if(frame.isConnected && currentUID()===uid && authorizedFrames.get(frame)===uid)
              frame.contentWindow.postMessage({type:"bechat:employee-photo",uid,blob},dest);
          })().catch(()=>{});
        }
        if (originFrame === feed) dressPhoneMenu();
        return;
      }
      if (originFrame && message?.type==="bechat:sso:delegated") {
        const p=delegated.get(message.nonce);
        if (p && p.source===originFrame) {
          clearTimeout(p.timer); delegated.delete(message.nonce);
          if(message.ticket) p.reply(message.ticket); else p.ordinary();
        }
        return;
      }
      if (
        message?.type !== "bechat:sso:ready" ||
        !/^[A-Za-z0-9_-]{43}$/.test(message.challenge || "") ||
        !/^[A-Za-z0-9_-]{43}$/.test(message.nonce || "")
      )
        return;
      let match;
      for (const el of frames) {
        if (!el.isConnected) {
          frames.delete(el);
          continue;
        }
        if (
          event.source === el.contentWindow &&
          event.origin === new URL(el.src).origin
        ) {
          match = el;
          break;
        }
      }
      if (!match) return;
      const dest = event.origin,
        reply = (ticket, detail) => {
          if (match.isConnected)
            event.source.postMessage(
              { type: "bechat:sso:result", nonce: message.nonce, ticket, message:detail },
              dest,
            );
        };
      function ordinary() {
        if (!match.isConnected) return;
        try {
        self
          .$authorizedAjax({
            url: dest + "/auth/widget",
            method: "POST",
            type: "POST",
            contentType: "application/json",
            dataType: "json",
            data: JSON.stringify({ challenge: message.challenge, allowResume:true }),
          })
          .done((r) => reply(r.ticket))
          .fail(xhr => reply(null, typeof xhr?.responseJSON?.error==="string" ? xhr.responseJSON.error.slice(0,160) : "Сервер не получил подтверждение входа от amoCRM."));
      } catch {
        reply(null);
        }
      }
      const donor=[...authorizedFrames].find(([el,uid])=>el!==match && el.isConnected && uid===currentUID() && new URL(el.src).origin===dest)?.[0];
      if (!donor) {ordinary(); return;}
      const timer=setTimeout(()=>{delegated.delete(message.nonce);ordinary();},2500);
      delegated.set(message.nonce,{source:donor,timer,reply,ordinary});
      donor.contentWindow.postMessage({type:"bechat:sso:delegate",nonce:message.nonce,challenge:message.challenge,uid:currentUID()},dest);
    }
    function frame(context, inline = false, workspace = false) {
      let src = source(context);
      if (!src)
        return $("<p>").text(
          "Укажите HTTPS-адрес сервера BeChat в настройках интеграции.",
        );
      if (inline) src += "&feed=1&timeline=1";
      if (workspace) src += "&workspace=1";
      const result = $("<iframe>", {
        src,
        title: inline ? "BeChat — сообщения сделки" : "BeChat — переписка",
        allow: inline ? "clipboard-write" : "clipboard-write; microphone",
        referrerpolicy: "no-referrer",
      }).css({
        width: "100%",
        height: "100%",
        border: 0,
        background: inline ? "transparent" : "#fff",
      });
      frames.add(result[0]);
      return result;
    }
    let history=[], layoutFrame=0, blocks=new Map(), nativeTimes=new Map(), pendingTimes=new Set(), timeQueue=new Set(), readingTimes=false;
    const monthNames=["январ","феврал","март","апрел","ма","июн","июл","август","сентябр","октябр","ноябр","декабр"];
    const delivery={sent:"Отправлено",delivered:"Доставлено",read:"Прочитано",sending:"Отправляется",failed:"Ошибка отправки"};
    const tz=(()=>{const zone=(window.AMOCRM||window.APP)?.constant("account")?.timezone;
      try {return new Intl.DateTimeFormat("ru-RU",{timeZone:typeof zone==="string"?zone:undefined,hour12:false,year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",second:"2-digit"});}
      catch{return new Intl.DateTimeFormat("ru-RU",{year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",second:"2-digit",hour12:false});}})();
    function civil(at) {
      const parts=Object.fromEntries(tz.formatToParts(at).map(p=>[p.type,p.value]));
      return Date.UTC(+parts.year,parts.month-1,+parts.day,+parts.hour%24,+parts.minute,+parts.second)+at%1000;
    }
    function dayStart(value) {return Math.floor(value/86400000)*86400000;}
    function visibleTime(value, day) {
      const s=String(value||"").toLowerCase();
      const full=/(\d{1,2})\.(\d{1,2})\.(\d{4}|\d{2})(?!\d)/.exec(s);
      const clock=/(?:^|\s)(\d{1,2}):(\d{2})(?::(\d{2}))?/.exec(s);
      let date=full?Date.UTC(full[3].length===2?2000+Number(full[3]):+full[3],full[2]-1,+full[1]):null;
      if(date===null && /сегодня|вчера|позавчера/.test(s)) date=dayStart(civil(Date.now()))-(/позавчера/.test(s)?2:/вчера/.test(s)?1:0)*86400000;
      if(date===null && clock) date=day;
      return date==null?null:dayStart(date)+(clock?(+clock[1]*3600 + +clock[2]*60 + +(clock[3]||0))*1000:0);
    }
    function queueTime(id) {
      if(/^[0-9a-hjkmnp-tv-z]{26}$/i.test(id||"") && !nativeTimes.has(id) && !pendingTimes.has(id))timeQueue.add(id);
    }
    async function fetchTimes() {
      if(readingTimes || !timeQueue.size)return;
      readingTimes=true;
      const current=feed;
      try{
        while(timeQueue.size && current===feed && current?.isConnected) {
          const ids=[...timeQueue].slice(0,40), params=new URLSearchParams({limit:"100"});
          for(const id of ids){timeQueue.delete(id);pendingTimes.add(id);params.append("filter[id][]",id);}
          try{
            const r=await fetch("/api/v4/events?"+params,{credentials:"same-origin",headers:{Accept:"application/json"}});
            if(!r.ok || r.status===204)continue;
            const data=await r.json();
            if(current!==feed)break;
            for(const e of data._embedded?.events||[]) if(ids.includes(e.id) && e.created_at>0)nativeTimes.set(e.id,civil(e.created_at*1000));
            scheduleHistory();
          }catch{/* Displayed local event times remain available. */}
        }
      }finally{readingTimes=false;if(timeQueue.size && current!==feed)fetchTimes();}
    }
    function scheduleHistory() {
      if (!layoutFrame)layoutFrame=requestAnimationFrame(()=>{
        layoutFrame=0;
        keepFeedPosition(feed?.parentElement, placeHistory);
      });
    }
    function keepFeedPosition(inner, update) {
      if (!inner?.isConnected) return update();
      const card = inner.closest(".js-card-feed");
      // An auto-sized inner wrapper can have overflow:auto without scrolling.
      // Prefer the actual scrolling viewport, even if the feed is still short.
      let scroller;
      for (let node = inner; card?.contains(node); node = node.parentElement) {
        if (!node.clientHeight) continue;
        const overflow = getComputedStyle(node).overflowY;
        const viewport = node.classList.contains("notes-wrapper__scroller");
        if (!/^(auto|scroll|overlay)$/.test(overflow) && !(viewport && overflow === "hidden")) continue;
        if (!scroller || viewport) scroller = node;
        if (node.scrollHeight > node.clientHeight) {
          scroller = node;
          break;
        }
      }
      if (!scroller) return update();
      const top = scroller.scrollTop;
      const atEnd = scroller.scrollHeight - scroller.clientHeight - top <= 2;
      let anchor;
      if (!atEnd) {
        const viewportTop = scroller.getBoundingClientRect().top + scroller.clientTop;
        const viewportBottom = viewportTop + scroller.clientHeight;
        const notes = inner.querySelector(".notes-wrapper__notes.js-notes");
        anchor = Array.from(notes?.children || []).find(node => {
          if (node.classList.contains("bechat-history")) return false;
          const rect = node.getBoundingClientRect();
          return rect.height > 0 && rect.bottom > viewportTop && rect.top < viewportBottom;
        });
      }
      const anchorTop = anchor?.getBoundingClientRect().top;
      update();
      if (atEnd) scroller.scrollTop = scroller.scrollHeight - scroller.clientHeight;
      else if (anchor?.isConnected) {
        const change = anchor.getBoundingClientRect().top - anchorTop;
        if (Math.abs(change) >= 1) scroller.scrollTop += change;
      }
    }
    function resetHistory() {
      for(const b of blocks.values())b.node.remove();
      blocks.clear();history=[];timeQueue.clear();pendingTimes.clear();nativeTimes.clear();
    }
    function nativeStamp(node, day) {
      const date=node.querySelector(".js-feed-note__date,.card-task__date");
      const text=date?.textContent?.trim()||"", base=visibleTime(text,day);
      const id=node.dataset.id, exact=nativeTimes.get(id);
      queueTime(id);
      if(exact!=null && (base==null || (!text.includes(":") && dayStart(base)===dayStart(exact)) || Math.floor(base/60000)===Math.floor(exact/60000)))return exact;
      return base;
    }
    function anchors(list) {
      const result=[], entries=[...list.children].filter(e=>!e.classList.contains("bechat-history"));
      let day=null;
      for(let i=0;i<entries.length;i++){
        const node=entries[i];
        if(node.hasAttribute("data-point")){
          const point=node.dataset.point;
          day=visibleTime(point,null);
          if(day===null){
            const next=entries.slice(i+1).find(n=>n.matches(".feed-note-wrapper"));
            const following=next?nativeStamp(next,null):null;
            const month=monthNames.findIndex(m=>point.toLowerCase().startsWith(m));
            if(following!=null && month>=0)day=Date.UTC(new Date(following).getUTCFullYear(),month,1);
          }
          if(day!==null)result.push({at:day,node,marker:true});
        }else if(node.matches(".feed-note-wrapper")){
          const children=[...node.querySelectorAll(":scope > .js-grouped-subviews > .feed-note-wrapper")];
          if(children.length>1 && children.every(child=>child.getBoundingClientRect().height>0)){
            children.forEach((child,j)=>{const at=nativeStamp(child,day);if(at!==null)result.push({at,node:j?child:node});});
          }else{
            const at=nativeStamp(node,day)??day;
            if(at!==null)result.push({at,node});
          }
        }
      }
      fetchTimes();
      return result.sort((a,b)=>a.at-b.at || Number(b.marker||false)-Number(a.marker||false));
    }
    function blockNode(group, record) {
      const signature=JSON.stringify(group);
      if(record?.signature===signature)return record;
      const node=record?.node||document.createElement("article");
      node.className="bechat-history";
      node.dataset.day=new Date(group[0].when).toISOString().slice(0,10);
      node.dataset.first=group[0].at;node.dataset.last=group[group.length-1].at;
      node.replaceChildren();
      const header=document.createElement("header");
      const {channel,name,presence}=group[0];
      header.append(channelLogo(channel),name);
      if (channel!=="SMS"){
        const state=document.createElement("small");
        const now=Date.now(),at=Number(presence?.at)*1000;
        const online=presence?.kind==="online" && at>now;
        const minutes=Math.max(0,Math.floor((now-at)/60000));
        const last=at>0 ? (minutes<1?"только что":minutes<60?minutes+" мин назад":minutes<1440?Math.floor(minutes/60)+" ч назад":
          new Intl.DateTimeFormat("ru-RU",{day:"numeric",month:"short",hour:"2-digit",minute:"2-digit"}).format(at)) : "";
        state.className="bechat-presence"+(online?" online":"");
        state.textContent=online?"В сети":presence?.kind==="offline" && at>0 ?
          "Был(а) "+last:
          {recently:"Был(а) недавно",week:"Был(а) на этой неделе",month:"Был(а) в этом месяце"}[presence?.kind]||"";
        if (state.textContent) header.append(state);
      }
      node.append(header);
      for(const m of group){
        const row=document.createElement("div"), bubble=document.createElement("div"), stamp=document.createElement("small"), body=document.createElement("p");
        row.className=m.side==="out"?"out":"in";
        const date=new Date(m.when);
        const label=new Intl.DateTimeFormat("ru-RU",{timeZone:"UTC",dateStyle:"short",timeStyle:"short"}).format(date);
        stamp.textContent=[label,m.author,m.side==="out"?delivery[m.status]:""].filter(Boolean).join(" · ");
        body.textContent=[m.text,...(m.files||[]).map(f=>"📎 "+f)].filter(Boolean).join("\n");
        bubble.append(stamp,body);row.append(bubble);node.append(row);
      }
      return {node,signature};
    }
    function placeHistory() {
      const list=feed?.parentElement?.querySelector(".notes-wrapper__notes.js-notes");
      if(!list || !history.length){for(const b of blocks.values())b.node.remove();blocks.clear();return;}
      const events=anchors(list);
      if(!events.length && list.querySelector(":scope > .feed-note-wrapper"))return;
      const more=feed.parentElement.querySelector(".js-feed-load-more");
      const floor=more && !more.classList.contains("hidden") && more.getBoundingClientRect().height && events.length?dayStart(events[0].at):-Infinity;
      const slots=new Map();
      let idx=0;
      for(const m of history){
        if(m.when<floor)continue;
        while(idx<events.length && events[idx].at<=m.when)idx++;
        const anchor=events[idx]?.node||null;
        let groups=slots.get(anchor);
        if(!groups){groups=[];slots.set(anchor,groups);}
        const group=groups.at(-1), prior=group?.at(-1);
        if(prior && prior.chat===m.chat && dayStart(prior.when)===dayStart(m.when) && m.when-prior.when<=1800000)group.push(m);
        else groups.push([m]);
      }
      const keep=new Set();
      for(const [anchor,groups] of slots) {
        const host=anchor?.parentElement||list;
        let next=anchor;
        for(let i=groups.length-1;i>=0;i--){
          const group=groups[i], key=group[0].id;
          const record=blockNode(group,blocks.get(key));
          blocks.set(key,record);keep.add(key);
          if(record.node.parentElement!==host || record.node.nextElementSibling!==next)host.insertBefore(record.node,next);
          next=record.node;
        }
      }
      for(const [key,record] of blocks)if(!keep.has(key)){record.node.remove();blocks.delete(key);}
    }
    function mountFeed() {
      dressCaption();
      const match = location.pathname.match(/^\/leads\/detail\/(\d+)/);
      const parent = match && document.querySelector(".js-card-feed .notes-wrapper__scroller-inner");
      if (feed && (!parent || feed.parentNode !== parent || feed.dataset.lead !== match[1])) {
        resetHistory();
        authorizedFrames.delete(feed);
        clearMenuRequests();
        frames.delete(feed);
        feed.remove();
        feed = null;
      }
      if (panel && panelPath!=="workspace" && !panelPath?.startsWith(location.pathname+"#")) leave();
      dressPhoneMenu();
      if (feed) { requestPhotos(); putPhotos(); if(history.length)scheduleHistory(); }
      if (!parent || feed || !source(true)) return;
      contactSignature="";refreshedAt=0;cachedCard=null;lastContacts=[];photosById.clear();
      feed = frame(true, true)[0];
      feed.dataset.lead = match[1];
      feed.style.cssText = "display:block;width:100%;height:72px;border:0;margin:8px 0;color-scheme:dark";
      keepFeedPosition(parent, () => parent.insertBefore(feed, parent.querySelector(":scope > .notes-wrapper__online")));
    }
    function clearMenuRequests() {
      for (const request of menuRequests.values()) clearTimeout(request.timer);
      menuRequests.clear();
    }
    function leave() {
      resizePanel?.disconnect();
      resizePanel=null;
      window.removeEventListener("resize",positionPanel);
      document.removeEventListener("keydown",escapePanel);
      if (panel) {
        authorizedFrames.delete(panel.querySelector("iframe"));
        frames.delete(panel.querySelector("iframe"));
        panel.remove();
        panel=null;
        if (opener?.isConnected) opener.focus({preventScroll:true});
      }
    }
    function escapePanel(event) {
      if (event.key==="Escape" && !event.defaultPrevented) leave();
    }
    function positionPanel() {
      if (!panel) return;
      if(panel.dataset.workspace==="true"){
        const navigation=document.querySelector(".nav__menu, #left_menu")?.getBoundingClientRect();
        panel.style.top="0";
        panel.style.left=(navigation && navigation.width<160?Math.max(0,Math.round(navigation.right)):52)+"px";
        return;
      }
      const fields=document.querySelector(".js-card-fields")?.getBoundingClientRect();
      const timeline=document.querySelector(".js-card-feed")?.getBoundingClientRect();
      const top=Math.max(0,Math.round(fields?.top ?? timeline?.top ?? 0));
      const edge=Math.round(fields?.right ?? timeline?.left ?? 0);
      // The chat needs room for its header, history and composer inside the iframe.
      const minimumChatHeight=320;
      panel.style.top=(innerHeight-top<minimumChatHeight ? 0 : top)+"px";
      panel.style.left=(innerWidth-edge>=510 ? Math.max(0,edge) : 0)+"px";
    }
    function show(target, value, account = "") {
      const settings=target==="settings";
      const workspace=target==="workspace";
      const phone=target==="phone" ? normalized(value) : "";
      if (target === "phone" && (!/^\+[1-9]\d{6,14}$/.test(phone) || !location.pathname.startsWith("/leads/detail/"))) return;
      const contextKey=workspace?"workspace":location.pathname+"#"+phone+"#"+account;
      if (panel && panelPath===contextKey && panel.querySelector("iframe")) {
        const frame=panel.querySelector("iframe");
        if(settings)frame.contentWindow.postMessage({type:"bechat:panel:settings"},new URL(frame.src).origin);
        frame.focus();return;
      }
      leave();
      opener=document.activeElement;
      panelPath=contextKey;
      panel=document.createElement("section");
      panel.id="bechat-panel";
      panel.dataset.workspace=String(workspace);
      panel.setAttribute("aria-label","Переписка BeChat");
      panel.style.cssText="position:fixed;right:0;bottom:0;z-index:10000;display:grid;grid-template-columns:minmax(0,1fr) 36px;grid-template-rows:minmax(0,1fr);align-items:start;background:#0c1732;overflow:hidden;box-sizing:border-box;border-left:1px solid #65769a";
      const close=document.createElement("button");
      close.type="button"; close.title="Закрыть переписку"; close.setAttribute("aria-label",close.title); close.className="bechat-panel-close";
      close.innerHTML='<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M6 18 18 6"/></svg>';
      close.style.cssText="grid-column:2;grid-row:1;align-self:start;justify-self:end;margin-top:12px;width:32px;height:32px;border:0;border-radius:12px 0 0 12px;background:transparent;cursor:pointer;padding:0;display:grid;place-items:center";
      close.addEventListener("click",leave);
      const content=frame(!workspace,false,workspace)[0];
      if(!content.matches("iframe")) {
        content.setAttribute("role","alert");
        content.style.cssText="color:white;padding:16px";
      } else if(settings){const url=new URL(content.src);url.searchParams.set("open","settings");content.src=url.href;}
      else if(phone){
        const url=new URL(content.src);
        url.searchParams.set("phone",phone);
        url.searchParams.set("mode","phone");
        if(account)url.searchParams.set("account",account);
        content.src=url.href;
      }
      content.style.cssText+=";grid-row:1;grid-column:1;min-width:0;display:block;box-sizing:border-box";
      panel.append(content,close);
      document.body.append(panel);
      positionPanel();
      resizePanel=new ResizeObserver(positionPanel);
      const fields=document.querySelector(".js-card-fields");
      if (fields) resizePanel.observe(fields);
      window.addEventListener("resize",positionPanel);
      document.addEventListener("keydown",escapePanel);
      close.focus({preventScroll:true});
    }
    let sidebar;
    function mountSidebar() {
      const leads=document.querySelector('.nav__menu a[href^="/leads/"], #left_menu a[href^="/leads/"], .nav__list a[href^="/leads/"]');
      const deals=leads?.closest("li,.nav__menu__item,.nav__list-item");
      const menu=deals?.parentElement;
      if (!menu) return;
      const byTitle=name=>Array.from(menu.children).find(row=>
        row.querySelector(".nav__menu__item__title")?.textContent.trim().toLowerCase()===name);
      const wazzup=menu.querySelector('a[href*="/amo_wazzup/"]')?.closest("li,.nav__menu__item,.nav__list-item") ||
        byTitle("wazzup");
      const anchor=wazzup?.parentElement===menu ? wazzup : deals;
      const existing=byTitle("bechat");
      if(existing!==sidebar && existing?.querySelector('a[href^="/widget_page/"]')){
        sidebar?.remove();sidebar=null;
        if(anchor.nextElementSibling!==existing)anchor.after(existing);
        return;
      }
      if (anchor.nextElementSibling===sidebar) return;
      if (!sidebar) {
        if (menu.querySelector('[data-bechat-sidebar]')) return;
        sidebar=document.createElement(anchor.tagName.toLowerCase());
        sidebar.className="nav__menu__item nav__menu__item__icon-integration";
        // amoCRM reads data-entity from every menu item on route changes.
        sidebar.dataset.entity="bechat";
        sidebar.dataset.bechatSidebar="1";
        const link=document.createElement("a");
        const url=source(false);
        link.href=url ? new URL(url).origin+"/" : "#bechat";
        link.className="nav__menu__item__link bechat-sidebar";
        link.title="BeChat — переписки по сделкам";
        const glyph=document.createElement("div");
        glyph.className="nav__menu__item__icon";
        glyph.innerHTML=badge;
        const label=document.createElement("div");
        label.className="nav__menu__item__title";
        label.textContent="BeChat";
        link.append(glyph,label);
        link.addEventListener("click",event=>{
          if(event.ctrlKey || event.metaKey || event.shiftKey || event.altKey)return;
          event.preventDefault();
          event.stopPropagation();
          show("workspace");
        });
        sidebar.append(link);
      }
      anchor.after(sidebar);
    }
    function workspacePage(holder){
      for (const old of holder.find(".bechat-workspace iframe")) {
        frames.delete(old);
        authorizedFrames.delete(old);
      }
      holder.empty().append($("<div>",{class:"bechat-workspace"}).css({height:"calc(100vh - 60px)",minHeight:400})
        .append(frame(false,false,true)));
    }
    this.callbacks = {
      render: function () {
        if (/^\/(leads|contacts)\/detail\/\d+/.test(location.pathname)) {
          widgetStyles();
          self.render_template({
            caption: { class_name: "bechat-caption", html: "BeChat · BeQuick" },
            body: "",
            render:
              '<div class="bechat-actions"><button type="button" class="bechat-open">Написать сообщение</button><button type="button" class="bechat-settings" title="Настройки BeChat" aria-label="Настройки BeChat"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M3 7h7m4 0h7M3 17h11m4 0h3"/><circle cx="12" cy="7" r="2.2"/><circle cx="16" cy="17" r="2.2"/></svg></button></div>',
          });
        }
        return true;
      },
      init: function () {
        widgetStyles();dressCaption();
        if (location.pathname.startsWith("/leads/detail/") && typeof self.add_action === "function")
          self.add_action("phone", data => show("phone", data?.value));
        $(document).off("change"+ns,".js-card-fields :input").on("change"+ns,".js-card-fields :input",invalidateCard);
        window.addEventListener("message", onIdentity);
        observer?.disconnect();
        const card=location.pathname.startsWith("/leads/detail/");
        observer=new MutationObserver(()=>{mountSidebar();if(card)mountFeed();});
        observer.observe(document.body,{childList:true,subtree:true,...(card?{attributes:true,attributeFilter:["class","data-point","data-value"]}:{})});
        mountSidebar();
        if(card)mountFeed();
        return true;
      },
      bind_actions: function () {
        $(document)
          .off("click" + ns, ".bechat-open")
          .on("click" + ns, ".bechat-open", ()=>show())
          .off("click"+ns,".bechat-settings").on("click"+ns,".bechat-settings",()=>show("settings"));
        return true;
      },
      settings: function () {
        return true;
      },
      onSave: function () {
        return true;
      },
      advancedSettings: function () {
        workspacePage($("#list_page_holder"));
        return true;
      },
      initMenuPage: function (params) {
        if (params?.location==="widget_page" && params.item_code==="bechat") {
          workspacePage($(document.getElementById("work-area-"+self.get_settings().widget_code)));
        }
        return true;
      },
      destroy: function () {
        observer?.disconnect();clearTimeout(cardTimer);
        sidebar?.remove();sidebar=null;
        clearMenuRequests();
        document.querySelectorAll(".bechat-phone-choices").forEach(el=>el.remove());
        document.querySelectorAll(".bechat-contact-photos").forEach(el=>el.remove());
        resetHistory();
        feed?.remove();
        feed = null;
        window.removeEventListener("message", onIdentity);
        for(const p of delegated.values()) clearTimeout(p.timer);
        delegated.clear(); authorizedFrames.clear(); frames.clear();
        $(document).off(ns);
        leave();
        $(".bechat-workspace").remove();
        return true;
      },
    };
    return this;
  };
});
