"use strict";
document.addEventListener(
  "pointerdown",
  () => {
    document.documentElement.dataset.inputMethod = "pointer";
  },
  true,
);
document.addEventListener(
  "keydown",
  (e) => {
    if (e.key === "Tab")
      document.documentElement.dataset.inputMethod = "keyboard";
  },
  true,
);
const $ = (s) => document.querySelector(s);
const esc = (s) =>
  String(s ?? "").replace(
    /[&<>"']/g,
    (k) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        k
      ],
  );
const ctx = new URLSearchParams(location.search);
const dealMode = ["leads","contacts"].includes(ctx.get("entity")) && /^[1-9]\d{0,15}$/.test(ctx.get("entityId") || "");
const workspaceMode = !dealMode;
let workspaceScope = "mine";
const requestedChannel = dealMode && ["Telegram","WhatsApp","MAX","ВКонтакте","SMS"].includes(ctx.get("channel")) ? ctx.get("channel") : "";
const phoneMode = dealMode && ctx.get("mode") === "phone" && /^\+[1-9]\d{6,14}$/.test(ctx.get("phone") || "");
const requestedSender = phoneMode ? ctx.get("account") || "" : "";
document.body.classList.toggle("phone-deal",phoneMode);
function dealParams() {
  if (!dealMode) return {};
  const phone = ctx.get("phone");
  return {entity:ctx.get("entity"), entityId:ctx.get("entityId"), ...(phone ? {phone} : {})};
}
function scopedPath(path, chat) {
  const isChatRequest = /^\/api\/(chats\/|sender-photo\/|avatar\/|voice-text\/|files\/|workbook\/|feedback$)/.test(path);
  const lead = workspaceMode && isChatRequest ? (chat || c())?.currentDeal : "";
  const params = new URLSearchParams(dealMode ? dealParams() : lead ? {lead} : {});
  if (!params.size) return path;
  return path + (path.includes("?") ? "&" : "?") + params;
}
const sid = () =>
  crypto.randomUUID?.() ||
  String(Date.now()) + Math.random().toString(36).slice(2);
const profile = { name: "", role: "" };
let token = "",
  state = { chats: [], templates: [], options:[] },
  active = "",
  folder = "inbox",
  tab = "all",
  query = "",
  detailsOpen = false,
  note = false,
  attachment = null,
  reply = null,
  searchTerm = null,
  sending = false,
  motion = true,
  serverChannels = [],
  crm = false,
  crmOrigin = "",
  activeModal = "",
  lastRender = "",
  busy = 0;
const modeDrafts = {}, drafts = {}, noteDrafts = {},
  draftBag = (internal=note) => internal ? noteDrafts : drafts,
  formatDrafts = new Map(), draftKey = () => active+"|"+String(note),
  attempts = {}, fileIdentities = new WeakMap(),
  editable = () => profile.role !== "Наблюдатель" && !c()?.readOnly;
try {
  token = sessionStorage.getItem("bechat-session-v2") || "";
  motion = localStorage.getItem("bechat-motion") !== "off";
} catch {}
const c = () => state.chats.find((x) => x.id === active);
const chIcon = channel => ({ SMS:"sms", WhatsApp:"whatsapp", Telegram:"telegram", MAX:"max", "ВКонтакте":"vk" })[channel] || "chat";
const messengerMark = channel => '<span class="avatar messenger-mark ' + chIcon(channel) + '" aria-hidden="true">' +
  channelBadge(channel) + '</span>';
const channelAssets={Telegram:"telegram",WhatsApp:"whatsapp",MAX:"max","ВКонтакте":"vk"};
const assetUrl = path => path+(document.documentElement.dataset.build ? '?build='+encodeURIComponent(document.documentElement.dataset.build) : '');
const channelBadge = channel => '<span class="channel-badge" aria-hidden="true">'+icon(chIcon(channel))+
  (channelAssets[channel] ? '<img data-badge hidden alt="" src="'+assetUrl('/assets/channels/'+channelAssets[channel]+'.png')+'">' : '')+'</span>';
document.addEventListener("load",event=>{
  const img=event.target;
  if(!(img instanceof HTMLImageElement))return;
  if(img.matches("[data-badge],[data-avatar]")) {
    img.hidden=false;
    img.parentElement?.classList.add(img.hasAttribute("data-avatar")?"has-photo":"has-icon");
  }
  const imageBubble=img.matches("img[data-photo]") && img.closest(".compact-photo");
  if(imageBubble && img.naturalWidth && img.naturalHeight) {
    const size = { width: img.naturalWidth, ratio: img.naturalWidth / img.naturalHeight };
    const preview = thumbnails.get(img.dataset.photo);
    if (preview) thumbnailSizes.set(preview, size);
    const thread = imageBubble.closest("#thread");
    const atEnd = thread && thread.scrollHeight - thread.clientHeight - thread.scrollTop < 2;
    setPhotoSize(imageBubble, size);
    if (atEnd) thread.scrollTop = thread.scrollHeight;
  }
},true);
const time = (t) =>
  new Date(t).toLocaleTimeString("ru-RU", {
    hour: "2-digit",
    minute: "2-digit",
  });
const date = (t) =>
  new Date(t).toLocaleDateString("ru-RU", { day: "numeric", month: "long" });
const dayKey = (t) => new Date(t).toLocaleDateString("ru-RU");
const btn = (act, ico, title, cl = "icon") =>
  `<button class="${cl}" data-act="${act}" title="${esc(title)}" aria-label="${esc(title)}">${icon(ico)}</button>`;
const modalBtn = (act, ico, title, sub = "") =>
  `<button class="modalbtn" data-act="${act}">${icon(ico)}<span>${esc(title)}${sub ? `<small>${esc(sub)}</small>` : ""}</span></button>`;
const field = (label, name, value = "", type = "text", required = false) =>
  `<label class="formfield"><span>${esc(label)}</span><input type="${type}" name="${name}" value="${esc(value)}" ${required ? "required" : ""} maxlength="400"></label>`;
const area = (label, name, value = "") =>
  `<label class="formfield"><span>${esc(label)}</span><textarea name="${name}" maxlength="4000" required>${esc(value)}</textarea></label>`;
const select = (label, name, items, chosen) =>
  `<label class="formfield"><span>${esc(label)}</span><select name="${name}">${items.map((v, i) => `<option value="${i}" ${i === chosen ? "selected" : ""}>${esc(v)}</option>`).join("")}</select></label>`;
function form(action, body, label = "Сохранить") {
  return `<form data-form="${action}">${body}<button class="primary" type="submit">${label}</button></form>`;
}
const photos = new Map(), avatarRetry = new Map(), visibleAvatars = new Set();
let avatarTimer, avatarLoading = false;
const avatarObserver = new IntersectionObserver(entries=>{
  for(const entry of entries) {
    const node=entry.target.querySelector("img[data-avatar]");
    if(!node)continue;
    if(entry.isIntersecting)visibleAvatars.add(node);
    else visibleAvatars.delete(node);
  }
  scheduleAvatars();
},{rootMargin:"80px"});

function clearAvatars() {
  clearTimeout(avatarTimer);
  avatarTimer=undefined;
  avatarObserver.disconnect();
  visibleAvatars.clear(); photos.clear(); avatarRetry.clear();
}
function scheduleAvatars() {
  if (!avatarTimer && !avatarLoading && token && visibleAvatars.size)
    avatarTimer=setTimeout(loadAvatars,24);
}
async function loadAvatars() {
  avatarTimer=undefined;
  if (!token || dealFeedMode) return;
  const sourceToken=token, chats=new Map(state.chats.map(chat=>[chat.id,chat]));
  const ids=new Map();
  for (const node of visibleAvatars) {
    const chat=chats.get(node.dataset.avatar);
    if (!node.isConnected || !chat?.avatarVersion || node.hasAttribute("src")) {
      visibleAvatars.delete(node);
      if(node.parentElement)avatarObserver.unobserve(node.parentElement);
    } else if(ids.size<24 && (avatarRetry.get(chat.id)||0)<=Date.now()) ids.set(chat.id,chat.avatarVersion);
  }
  if (!ids.size) return;
  avatarLoading=true;
  const params=stateParams();
  params.set("avatars",[...ids.keys()].join(","));
  try {
    const response=await api("state?"+params);
    if(sourceToken!==token)return;
    for (const {id,digest,jpeg} of response.avatars||[]) {
      if (ids.get(id)!==digest || !jpeg) continue;
      photos.delete(id);
      photos.set(id,{digest,src:"data:image/jpeg;base64,"+jpeg});
    }
    while (photos.size>256) photos.delete(photos.keys().next().value);
  } catch {} finally {
    avatarLoading=false;
    if (sourceToken===token) {
      const retry=Date.now()+15000;
      for (const id of ids.keys()) if (photos.get(id)?.digest!==ids.get(id)) avatarRetry.set(id,retry);
      paintPhotos();
    }
    scheduleAvatars();
  }
}
let threadChat="";
const threadItems=new WeakMap();
const stableThreadMarkup=value=>value.replace(/(\?download=)[A-Za-z0-9_.-]+/g,"$1");
function paintThread(element, chatId, html) {
  const template=document.createElement("template");
  template.innerHTML=html;
  if(threadChat!==chatId){
    threadChat=chatId;
    element.replaceChildren(...template.content.children);
    for(const node of element.children)threadItems.set(node,stableThreadMarkup(node.outerHTML));
    return true;
  }
  const atBottom=element.scrollHeight-element.clientHeight-element.scrollTop<35;
  const current=new Map([...element.children].map((node,index)=>[node.dataset.mid||("#"+index+":"+node.className),node]));
  let cursor=element.firstElementChild, changed=false;
  const freshNodes=[...template.content.children];
  freshNodes.forEach((incoming,index)=>{
    const key=incoming.dataset.mid||("#"+index+":"+incoming.className);
    const existing=current.get(key);
    const fingerprint=stableThreadMarkup(incoming.outerHTML);
    const same=existing && threadItems.get(existing)===fingerprint;
    const node=same?existing:incoming;
    if(same){
      const oldLinks=existing.querySelectorAll("a[href*='?download=']");
      incoming.querySelectorAll("a[href*='?download=']").forEach((link,i)=>{
        if(oldLinks[i]?.getAttribute("href")!==link.getAttribute("href"))oldLinks[i]?.setAttribute("href",link.getAttribute("href"));
      });
      const videos=existing.querySelectorAll("video.chat-video");
      incoming.querySelectorAll("video.chat-video").forEach((video,i)=>{
        const player=videos[i],src=video.getAttribute("src");
        if(!player || !src)return;
        player.dataset.latestSrc=src;
        if(player.error && src!==player.getAttribute("src"))player.src=src;
      });
    } else {
      threadItems.set(node,fingerprint);
      if(existing && existing===cursor)cursor=cursor.nextElementSibling;
      existing?.remove();
      changed=true;
    }
    if(node!==cursor){
      if (!existing && node.dataset.mid && index===freshNodes.length-1 &&
          !aroundMessage && atBottom && motion && !reducedMotion.matches) {
        node.classList.add("be-enter");
        node.addEventListener("animationend",()=>node.classList.remove("be-enter"),{once:true});
      }
      element.insertBefore(node,cursor);changed=true;
    }
    cursor=node.nextElementSibling;
    current.delete(key);
  });
  for(const stale of current.values()){stale.remove();changed=true;}
  return changed;
}
document.addEventListener("error", event => {
  const player = event.target;
  if (!player.matches?.("video.chat-video")) return;
  const source = player.dataset.latestSrc;
  if (source && source !== player.getAttribute("src")) {
    player.src = source;
    return;
  }
  const action = player.parentElement?.querySelector(".video-fallback");
  if (!action) return;
  action.hidden = false;
  if (document.activeElement === player) action.focus();
  player.hidden = true;
}, true);
document.addEventListener("loadedmetadata", event => {
  const player = event.target;
  if (!player.matches?.("video.chat-video")) return;
  const action = player.parentElement?.querySelector(".video-fallback");
  if (!action || document.activeElement === action) return;
  player.hidden = false;
  action.hidden = true;
}, true);

const thumbnails=new Map();
// Geometry follows the cached preview lifetime, including eviction and sign-out.
const thumbnailSizes = new WeakMap();
function setPhotoSize(bubble, size) {
  bubble.style.setProperty("--photo-width", size.width + "px");
  bubble.style.setProperty("--photo-ratio", size.ratio);
}
function attachmentPreviewUrl(id) {
  if (!thumbnails.has(id)) {
    const loading=attachmentBlob({id}).then(blob=>URL.createObjectURL(blob)).catch(()=>{
      if(thumbnails.get(id)===loading)thumbnails.delete(id);
      return "";
    });
    thumbnails.set(id,loading);
  }
  return thumbnails.get(id);
}
const thumbnailObserver=new IntersectionObserver(entries=>{
  for(const entry of entries) {
    if(!entry.isIntersecting) continue;
    thumbnailObserver.unobserve(entry.target);
    const img=entry.target.matches("img") ? entry.target : entry.target.querySelector("img[data-photo]");
    if(!img || img.hasAttribute("src"))continue;
    const fid=img.dataset.photo;
    attachmentPreviewUrl(fid).then(src=>{
      if(!img.isConnected)return;
      if(src){
        img.addEventListener("load",()=>{img.hidden=false;img.parentElement?.removeAttribute("aria-busy");},{once:true});
        img.addEventListener("error",()=>{
          img.parentElement?.removeAttribute("aria-busy");
          img.parentElement?.classList.add("unavailable");
        },{once:true});
        img.src=src;
      }
      else {img.parentElement?.removeAttribute("aria-busy");img.parentElement?.classList.add("unavailable");}
    });
    if(thumbnails.size>100){
      const displayed=new Set([...document.querySelectorAll("img[data-photo][src]")].map(node=>node.dataset.photo));
      const key=[...thumbnails.keys()].find(key=>key!==fid && !displayed.has(key));
      if(key){thumbnails.get(key).then(src=>URL.revokeObjectURL(src));thumbnails.delete(key);}
    }
  }
});

const senderPhotos=new Map();
function paintSender(chat){
  if(!chat?.accountId || !$("#thread .sender-avatar"))return;
  const key=chat.accountId;
  if(!senderPhotos.has(key)){
    const request=api("sender-photo/"+encodeURIComponent(chat.id),"GET",undefined,chat)
      .then(result=>result.accountId===key?result.photo:"").catch(()=>null);
    senderPhotos.set(key,request);
  }
  const pending=senderPhotos.get(key);
  pending.then(photo=>{
    if(senderPhotos.get(key)!==pending || c()?.id!==chat.id || feedbackOpen)return;
    if(!photo){if(photo===null)senderPhotos.delete(key);return;}
    for(const node of document.querySelectorAll("#thread .sender-avatar:not(:has(img))")){
      const img=new Image();img.alt="";img.src=photo;node.replaceChildren(img);
    }
  });
}
function paintPhotos() {
  paintSender(c());
  for (const img of document.querySelectorAll("img[data-photo]:not([src])")) {
    const bubble = img.closest(".compact-photo");
    const size = bubble && thumbnailSizes.get(thumbnails.get(img.dataset.photo));
    if (size) setPhotoSize(bubble, size);
    thumbnailObserver.observe(img.closest(".picture-open") || img);
  }
  const chats=new Map(state.chats.map(chat=>[chat.id,chat]));
  for (const node of document.querySelectorAll("img[data-avatar]:not([src])")) {
    const chat=chats.get(node.dataset.avatar);
    if (!chat?.avatarVersion || !token) continue;
    const photo=photos.get(chat.id);
    if (photo?.digest===chat.avatarVersion) {
      avatarObserver.unobserve(node.parentElement);
      visibleAvatars.delete(node);
      node.src=photo.src;
    } else avatarObserver.observe(node.parentElement);
  }
}
function avatar(x, badge = false) {
  return `<span class="avatar contact-avatar" data-channel="${esc(x.channel)}" data-photo-version="${esc(x.avatarVersion||"")}">${channelBadge(x.channel)}${x.avatarVersion ? '<img hidden alt="" class="contact-photo" data-avatar="'+esc(x.id)+'">' : ""}${badge && x.avatarVersion ? `<i class="chan">${channelBadge(x.channel)}</i>` : ""}</span>`;
}
function toast(msg) {
  if ($("#modal").open) {
    $("#modal-status").textContent = msg;
    return;
  }
  $("#toast").textContent = msg;
  $("#toast").classList.add("show");
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => $("#toast").classList.remove("show"), 3200);
}
function modal(title, html, id = "") {
  activeModal = id;
  $("#modal").toggleAttribute("data-context-open",id==="row-actions"||id==="file-save-options");
  $("#modal").classList.toggle("settings-window",id==="settings");
  $("#modal").setAttribute("closedby", id==="login" ? "none" : "closerequest");
  $("#modal-status").textContent = "";
  $("#modal>header button").hidden = id === "login";
  $("#modaltitle").textContent = title;
  $("#modalbody").innerHTML = html;
  if ($("#modalbody img[data-photo]")) paintPhotos();
  if (!$("#modal").open) $("#modal").showModal();
}
function closeModal() {
  if (activeModal==="login" && !token) return;
  if ($("#modal").open) $("#modal").close();
  activeModal = "";
}

async function api(path, method = "GET", data, chat) {
  if (!token) {
    if (activeModal!=="login") showAmoLogin("Войдите в рабочий аккаунт amoCRM.");
    throw Error("Требуется вход через amoCRM");
  }
  const requestToken=token;
  const request = (value) => fetch(scopedPath("/api/" + path,chat), {
    method,
    ...(method==="POST" && path.endsWith("/messages") ? {signal:AbortSignal.timeout(120000)} :
      path.endsWith("/draft-suggestion") ? {signal:AbortSignal.timeout(35000)} :
      path==="feedback" || path==="my-polls" || path.startsWith("broadcasts") || path.startsWith("state?") || path==="deal-channels" || path==="deal-open"
        ? {signal:AbortSignal.timeout(30000)} : {}),
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer " + value,
    },
    body: data === undefined ? undefined : JSON.stringify(data),
  });
  let attemptToken=requestToken;
  let res=await request(attemptToken);
  if (res.status===401 && embeddedCRM) {
    const restored=token===requestToken ? await restoreBrowserSession(requestToken) : token;
    if (restored && token) {
      if (token===requestToken) {
        token=restored;
        try {sessionStorage.setItem("bechat-widget-session",restored);} catch {}
      }
      attemptToken=token;
      res=await request(attemptToken);
    }
  }
  if (!res.ok) {
    const val = await res.json().catch(() => null);
    if (res.status === 401 && token===attemptToken) {
      clearIdentity();
      showAmoLogin("Сессия завершена. Подтверждаем вход.");
      if(embeddedCRM) {widgetRetries=0;connectEmbedded().catch(e=>loginProblem(e.message));}
      nativeApp()?.postMessage({ type: "expired" });
    }
    throw Object.assign(Error(val?.error || "Сервис временно недоступен"), { http: res.status });
  }
  return res.json();
}
const initialHistorySize=200;
let historySearchFailed = false;
const temporaryFailure = error => [undefined,408,429,500,502,503,504].includes(error.http);
let refreshGeneration = 0, historyLimit = initialHistorySize, aroundMessage = "", knownRevision = "";
function stateParams() {
  const params = new URLSearchParams({view:dealFeedMode?"feed":phoneMode?"direct":"inbox",active,limit:String(historyLimit)});
  if (workspaceMode) params.set("workspace",workspaceScope);
  if (requestedChannel) params.set("channel",requestedChannel);
  return params;
}
// Inactive rows only carry one preview. Keep recent pages within the same revision.
const recentThreads=new Map();
const pendingThreads=new Map();
let warmTimer;
function rememberThread(chat) {
  recentThreads.delete(chat.id);
  recentThreads.set(chat.id,{scope:workspaceScope,chat});
  if(recentThreads.size>32)recentThreads.delete(recentThreads.keys().next().value);
}
function useHistory(target) {
  const entry=recentThreads.get(target.id);
  if (!entry || entry.scope!==workspaceScope || entry.chat.currentDeal!==target.currentDeal ||
      entry.chat.messages.at(-1)?.id!==target.messages.at(-1)?.id) return false;
  const {messages,hasEarlier,hasLater}=entry.chat;
  Object.assign(target,{messages,hasEarlier,hasLater});
  return true;
}
function fetchThreads(ids) {
  const session=token, scope=workspaceScope, revision=knownRevision;
  const params=stateParams();
  params.set("threads",ids.join(","));
  params.set("limit",String(initialHistorySize));
  const request=api("state?"+params).then(result=>{
    if(token!==session || scope!==workspaceScope || revision!==knownRevision || result.revision!==revision)return;
    for(const chat of result.chats) {
      if(ids.includes(chat.id) && state.chats.some(row=>row.id===chat.id && row.currentDeal===chat.currentDeal))
        rememberThread(chat);
    }
  }).catch(()=>{}).finally(()=>{
    for(const id of ids)if(pendingThreads.get(id)===request)pendingThreads.delete(id);
  });
  for(const id of ids)pendingThreads.set(id,request);
  return request;
}
let previousPage;
function warmEarlier(chat) {
  if(!chat?.hasEarlier || chat.loadingHistory || aroundMessage || historyLimit!==initialHistorySize ||
     chat.messages.length!==initialHistorySize || !knownRevision || dealFeedMode || feedbackOpen)return;
  if(previousPage?.id===chat.id && previousPage.revision===knownRevision && previousPage.scope===workspaceScope)return;
  const page={id:chat.id,revision:knownRevision,scope:workspaceScope};
  previousPage=page;
  const params=stateParams();
  params.set("threads",chat.id);
  params.set("limit","300");
  page.ready=api("state?"+params).then(result=>{
    const full=result.chats.find(item=>item.id===chat.id);
    if(previousPage===page && result.revision===page.revision && full?.currentDeal===chat.currentDeal &&
       full?.messages.at(-1)?.id===chat.messages.at(-1)?.id)page.chat=full;
  }).catch(()=>{if(previousPage===page)previousPage=undefined;});
}
function warmVisibleThreads() {
  if(!token || dealFeedMode || document.hidden || !knownRevision)return;
  warmEarlier(c());
  if(phoneMode)return;
  const list=$("#chatlist"), bounds=list.getBoundingClientRect();
  const ids=new Set();
  for(const row of list.querySelectorAll("[data-chat]")) {
    const id=row.dataset.chat;
    if(id===active || recentThreads.has(id) || pendingThreads.has(id))continue;
    const rect=row.getBoundingClientRect();
    if(rect.height && rect.bottom>=bounds.top && rect.top<=bounds.bottom+80)ids.add(id);
    if(ids.size===8)break;
  }
  if(ids.size)fetchThreads([...ids]);
}
function scheduleWarmup() {
  clearTimeout(warmTimer);
  warmTimer=setTimeout(warmVisibleThreads,60);
}
$("#chatlist").addEventListener("scroll",scheduleWarmup,{passive:true});
let archiveRefreshSession = "", archiveRefreshFailed = false;
function showArchiveRefreshError(failed) {
  archiveRefreshFailed = failed;
  for (const notice of document.querySelectorAll(".archive-refresh")) notice.hidden = !failed;
}
async function refresh(earlier) {
  const generation = ++refreshGeneration, session=token;
  const params=stateParams();
  if (earlier) params.set("limit",String(earlier.limit));
  const around=earlier ? earlier.around : aroundMessage;
  if (active && around) params.set("around",around);
  if (dealFeedMode && feedParams.get("timeline")==="1") params.set("timeline","1");
  if (query.trim()) params.set("q",query.trim());
  let s;
  try {
    s = await api("state?"+params);
  } catch (error) {
    if (earlier && error.http===503) {
      if (generation===refreshGeneration && token===session && active===earlier.id) {
        const button=$('#thread [data-act="earlier"]');
        if (button) {
          button.dataset.retry="true";
          button.textContent="Не удалось загрузить. Повторить";
        }
        toast("Не удалось загрузить более ранние сообщения");
      }
      return false;
    }
    if (!earlier && params.has("q") && temporaryFailure(error)) {
      if (generation === refreshGeneration && token === session && params.get("q") === query.trim()) {
        historySearchFailed = true;
        renderList();
      }
      return false;
    }
    if (archiveRefreshSession && archiveRefreshSession===session &&
        [undefined,429,500,502,503,504].includes(error.http)) {
      if (generation===refreshGeneration && token===session) showArchiveRefreshError(true);
      return false;
    }
    if (generation===refreshGeneration && token===session && [403,404,503].includes(error.http)) {
      archiveRefreshSession="";
      showArchiveRefreshError(false);
      recentThreads.clear();
      state={...state,chats:[],options:[]};
      if (active) selectDraft("");
      if ($("#modal")?.open && !["settings","login"].includes(activeModal)) closeModal();
      BeChatVoice.stop();
      render();
    }
    throw error;
  }
  if (generation !== refreshGeneration || token!==session) return false;
  if ((params.get("q") || "") !== query.trim()) return false;
  historySearchFailed = false;
  if (!earlier && archiveRefreshSession===session) {
    archiveRefreshSession="";
    showArchiveRefreshError(false);
  }
  if (earlier) {
    if (active!==earlier.id) return false;
    historyLimit=earlier.limit;
    aroundMessage=earlier.around;
  }
  for(const chat of s.chats)if(chat.typingMs>0)chat.typingUntil=Date.now()+chat.typingMs;
  const loadedBuild=document.documentElement.dataset.build;
  if (loadedBuild && s.uiBuild && loadedBuild!==s.uiBuild && !activeModal && !sending && !attachment &&
      !Object.values(drafts).some(Boolean) && !Object.values(noteDrafts).some(Boolean) &&
      !Object.values(modeDrafts).some(d=>d.attachment||d.reply) && !reply &&
      !document.querySelector("dialog[open],.attachment-menu,.animation-picker,.voice-strip:not([hidden])")) {
    location.reload();
    return;
  }
  if (!s.revision || knownRevision!==s.revision) {recentThreads.clear();previousPage=undefined;}
  knownRevision = s.revision;
  if (!dealFeedMode && !aroundMessage && s.revision) {
    const allowed=new Set(s.chats.map(x=>x.id));
    for(const id of recentThreads.keys())if(!allowed.has(id))recentThreads.delete(id);
    const selected=s.chats.find(x=>x.id===s.selected);
    if(selected)rememberThread(selected);
  }
  if(profile.crmUserId!==s.profile.crmUserId)loadUnread(s.profile.crmUserId);
  Object.assign(profile, s.profile);
  serverChannels = s.channels;
  crm = s.crm;
  crmOrigin = s.crmOrigin || "";
  const channelMatches = item => !requestedChannel || item.channel === requestedChannel;
  state = { chats: s.chats.filter(channelMatches), templates: s.templates, sharedSms:s.sharedSms, options:(s.options || []).filter(channelMatches), team:s.team, searchQuery:params.get("q")||"" };
  if (!c()) {
    const previous=active;
    selectDraft(state.chats.find(chat=>chat.id===s.selected)?.id || state.chats[0]?.id || "");
    if (previous && previous!==active && !dealFeedMode) {
      if ($("#modal").open && !["settings","login","broadcast"].includes(activeModal)) closeModal();
      BeChatVoice.stop();
      document.querySelector(".threadsearch")?.remove();
      searchTerm=null;
      searchSequence++;
      aroundMessage=matchId="";
      historyLimit=initialHistorySize;
      // A list-only refresh must never leave the previous recipient's composer live.
      render();
    }
  }
}
let phonePanel = {}, openingPhone = false;
async function openPhoneChat(account = requestedSender) {
  if (!phoneMode || openingPhone || !token) return;
  const session = token;
  openingPhone = true;
  phonePanel = { loading:true };
  render();
  try {
    if (!account) {
      const { options, contact, emptyReason } = await api("deal-channels");
      if (session !== token) return;
      phonePanel = { options, contact, emptyReason };
      return;
    }
    const result = await api("deal-open","POST",{accountId:account});
    if (session !== token) return;
    selectDraft(result.id);
    await refresh();
    if (session !== token) return;
    phonePanel = { sender:result.sender, account };
    if (!c()) phonePanel.error = "Переписка недоступна. Проверьте права на сделку и канал.";
  } catch (error) {
    if (session === token) phonePanel = { error:error.message, account };
  } finally {
    openingPhone = false;
    if (session === token) {
      render();
      if (c() && editable()) $("#draft")?.focus({preventScroll:true});
    } else if (token) void openPhoneChat();
  }
}
async function patch(fields) {
  if (!editable()) throw Error("Требуются права менеджера");
  {
    await api("chats/" + encodeURIComponent(active), "PATCH", fields);
    await refresh();
  }
  render();
}
const controlMarkup = new WeakMap();
function renderControls(container, markup) {
  if (controlMarkup.get(container) === markup) return;
  controlMarkup.set(container, markup);
  const focused = container.contains(document.activeElement) && document.activeElement;
  container.innerHTML = markup;
  if (!focused) return;
  const key = ["act", "tab", "scope"].find(k => focused.dataset[k]);
  if (key) container.querySelector(`[data-${key}="${CSS.escape(focused.dataset[key])}"]`)?.focus({preventScroll:true});
}
function renderRail() {
  renderControls($("#railmain"), [
    ["inbox", "chat", "Чаты"],
    ["archive", "archive", "Архив"],
    ...(profile.role!=="Наблюдатель" && state.chats.some(x=>!x.readOnly) ? [["broadcast","send","Рассылка"]] : []),
  ]
    .map(([act, ico, label])=>`<button class="navbtn${folder===act?" sel":""}" data-act="${act}"${folder===act ? ' aria-current="page"' : ""}>${icon(ico)}<span>${label}</span></button>`)
    .join(""));
}
let chatListMarkup = "";
function renderChatRows(list, markup) {
  if(chatListMarkup===markup)return;
  chatListMarkup=markup;
  const portraits=new Map([...list.querySelectorAll(".chatrow[data-chat]")].map(row=>[row.dataset.chat,row.firstElementChild]));
  const template=document.createElement("template");
  template.innerHTML=markup;
  for(const row of template.content.querySelectorAll(".chatrow[data-chat]")){
    const old=portraits.get(row.dataset.chat);
    if(old && old.dataset.photoVersion===row.firstElementChild.dataset.photoVersion &&
       old.dataset.channel===row.firstElementChild.dataset.channel) row.firstElementChild.replaceWith(old);
  }
  const focused = list.contains(document.activeElement) && document.activeElement.dataset.chat;
  list.replaceChildren(template.content);
  return focused;
}
function setChatList(markup) {
  const list = $("#chatlist");
  const focused = renderChatRows(list, markup);
  scheduleWarmup();
  const previous = list.querySelector('.chatrow[aria-current="true"]');
  const selected = active ? list.querySelector(`[data-chat="${CSS.escape(active)}"]`) : null;
  if (previous !== selected) {
    previous?.classList.remove("sel");
    previous?.removeAttribute("aria-current");
    selected?.classList.add("sel");
    selected?.setAttribute("aria-current", "true");
  }
  if (focused) list.querySelector(`[data-chat="${CSS.escape(focused)}"]`)?.focus({preventScroll:true});
}
function deliveryIcon(status, decorative = false) {
  if (!Object.hasOwn(deliveryLabel, status)) return "";
  const name = { sent: "check", delivered: "checks", read: "select" }[status];
  const label = esc(deliveryLabel[status]);
  const attributes = decorative ? 'aria-hidden="true"' : `role="img" aria-label="${label}" title="${label}"`;
  return `<span class="receipt" ${attributes}>${icon(name)}</span>`;
}
function renderList() {
  const counts = state.chats.filter((x) => folder === "archive" ? x.archived : !x.archived),
    titles = { inbox: "Входящие", pinned: "Закреплённые", archive: "Архив" };
  $("#listtitle").textContent = dealMode ? requestedChannel || "Диалоги сделки" : folder==="archive" ? titles.archive : titles[folder];
  $('.heading [data-act="new"]').hidden=dealMode || workspaceMode || profile.role==="Наблюдатель";
  const scopes=$("#workspace-tabs");
  scopes.hidden=!workspaceMode || !state.team;
  renderControls(scopes, scopes.hidden?"":[["mine","Мои чаты"],["team","Чаты команды"]].map(([value,label])=>
    `<button type="button" class="tab${value===workspaceScope?" sel":""}" data-scope="${value}" aria-pressed="${value===workspaceScope}">${label}</button>`).join(""));
  renderControls($("#tabs"), [
    ["all", "Все", counts.length],
    ["unanswered", "Без ответа", counts.filter((x) => x.unanswered).length],
  ]
    .map(
      ([v, t, n]) =>
        `<button class="tab ${v === tab ? "sel" : ""}" data-tab="${v}" aria-pressed="${v === tab}">${t}<span>${n}</span></button>`,
    )
    .join(""));
  const normalize=value=>String(value||"").toLowerCase().replaceAll("ё","е");
  const q=normalize(query.trim());
  const historyStatus = !q ? "" : historySearchFailed
    ? '<div class="quickempty" role="status">Не удалось проверить историю<button class="modalbtn" data-act="retry-history">Повторить поиск</button></div>'
    : state.searchQuery !== query.trim() ? '<p class="quickempty" role="status">Ищем в истории…</p>' : "";
  const byContact=x=>[x.name,x.phone,x.smsNumber,x.channel,x.company,x.username,x.currentDealName]
    .some(field=>normalize(field).includes(q));
  const byMessage=x=>state.searchQuery===query.trim() && x.searchMatch || x.messages.some(m=>normalize(m.text).includes(q));
  const items = counts
    .filter(
      (x) =>
        (folder !== "pinned" || x.pinned) &&
        (tab !== "unanswered" || x.unanswered) &&
        (!q || byContact(x) || byMessage(x)),
    )
    .sort((a, b) =>
      (b.messages.at(-1)?.at || "").localeCompare(a.messages.at(-1)?.at || ""),
    );
  const list = (rows, label, pinned=false) => {
    return rows.length
      ? `<div class="sectioncap">${pinned ? icon("pin") : ""}${label}</div>` +
          rows
            .map((x) => {
              const m = x.messages.at(-1);
              const description = !m && dealMode
                ? [x.phone || x.smsNumber || (x.username ? "@"+x.username : ""),x.channel].filter(Boolean).join(" · ")
                : (x.simId ? x.smsSender + " · " : "") + (m?.side === "out" ? (x.readOnly ? "" : "Вы: ") : m?.side === "note" ? "Заметка: " : "") + (m?.text || m?.file?.name || m?.content?.[0]?.title || "Нет сообщений");
              return `<button class="chatrow" data-chat="${esc(x.id)}" title="${esc([x.currentDealName,x.phone||x.smsNumber,x.channel].filter(Boolean).join(" · "))}">${avatar(x,true)}${overdueBadge(x.overdueCount)}<span class="rowtext"><span class="rowhead"><b>${esc(x.name)}</b><time>${m?.side==="out"?deliveryIcon(m.status):""}${m ? (dayKey(m.at) === dayKey(Date.now()) ? time(m.at) : date(m.at)) : ""}</time></span><span class="rowdesc"><span class="snip">${esc(description)}</span>${manualUnread.has(x.id)?'<span class="unread-dot" aria-label="Непрочитано"></span>':""}${x.unread ? `<span class="count" title="Непрочитанные">${Number(x.unread)}</span>` : ""}</span></span></button>`;
            })
            .join("")
      : "";
  };
  const chats=q ? list(items.filter(byContact),"Контакты") + list(items.filter(x=>!byContact(x)&&byMessage(x)),"Сообщения") :
    list(items.filter(x=>x.pinned),"Закреплённые",true) + list(items.filter(x=>!x.pinned),folder==="archive"?"В архиве":"Переписка");
  const assistant = '<button type="button" class="feedback-entry '+(feedbackOpen?"sel":"")+'" data-act="feedback" aria-current="'+feedbackOpen+'">'+
    '<span class="avatar feedback-avatar"><img src="/bechat-mark.svg" alt=""></span>'+
    '<span class="feedback-copy"><strong>Обратная связь BeChat</strong><small>Сообщить об ошибке или предложить идею</small></span>'+
    '<span class="feedback-pin" aria-label="Закреплено">'+icon("pin")+'</span></button>';
  if (dealMode) {
    const contacts=new Map();
    state.options.forEach((account, option)=>account.recipients.forEach((recipient,index)=>{
      if (state.chats.some(chat=>(chat.accountId||chat.simId||"sms")===account.id &&
          ((chat.phone||chat.smsNumber)===recipient.address || (recipient.key.startsWith("tg:") && String(chat.username||"").toLowerCase()===recipient.key.slice(3))))) return;
      const key=recipient.contactId||recipient.name||recipient.key;
      if (!contacts.has(key)) contacts.set(key,{name:recipient.name||recipient.address,channels:new Map()});
      const channels=contacts.get(key).channels, addressKey=account.channel+"/"+recipient.address;
      if (!channels.has(addressKey)) channels.set(addressKey,[]);
      channels.get(addressKey).push({account,recipient,option,index});
    }));
    const options=[...contacts.values()].filter(({name,channels})=>!q || normalize(name).includes(q) || [...channels.keys()].some(key=>normalize(key).includes(q))).map(({name,channels})=>
      '<div class="deal-recipient"><strong>'+esc(name)+'</strong>'+[...channels.values()].map(choices=>{
        const {account,recipient,option,index}=choices[0];
        const attr=choices.length===1 ? 'data-option="'+option+'" data-recipient="'+index+'"' :
          'data-senders="'+esc(choices.map(choice=>choice.option+":"+choice.index).join(","))+'"';
        const label=account.channel==="SMS" ? "Написать SMS" : "Написать в "+account.channel;
        return '<button class="deal-start" type="button" '+attr+'>'+channelBadge(account.channel)+'<span class="deal-start-label">'+esc(label)+'</span><small>'+esc(recipient.address)+'</small></button>';
      }).join("")+'</div>').join("");
    renderControls($("#tabs"), "");
    setChatList(assistant + ((historyStatus + chats +
      (options ? '<div class="sectioncap">Начать переписку</div>'+options : "")) ||
      '<p class="quickempty">'+(q?"Совпадений нет":"У этой сделки пока нет доступных переписок.")+'</p>'));
    return;
  }
  setChatList(assistant + (historyStatus + chats || '<p class="quickempty">'+(q?"Совпадений нет":"Диалогов пока нет")+'</p>'));
}
function messageFiles(m) {
  return m.files?.length ? m.files : m.file ? [m.file] : [];
}
function isPicture(file) {
  return (/^image\/(?:png|webp|jpeg|gif)$/i.test(file.mime||"") || ["photo","sticker","gif"].includes(file.kind) && !/^video\//.test(file.mime||"") && !/\.tgs$/i.test(file.name)) ||
    ((!file.kind || file.kind==="file") && /\.(?:jpe?g|png|webp|gif)$/i.test(file.name));
}
function saveControl(file) {
  const label="Скачать "+esc(file.name);
  return '<button type="button" class="icon file-download" data-download="'+esc(file.id)+'" title="'+label+'" aria-label="'+label+'">'+icon("download")+'</button>';
}
function fileIcon(file) {
  const ext=file.name.split(".").at(-1).toLowerCase();
  const type={
    doc:"docx",docx:"docx",odt:"docx",rtf:"rtf",xls:"xlsx",xlsx:"xlsx",xlsm:"xlsx",xlsb:"xlsx",
    xlt:"xlsx",xltx:"xlsx",xltm:"xlsx",ods:"xlsx",csv:"csv",ppt:"pptx",pptx:"pptx",odp:"pptx",
    pdf:"pdf",txt:"txt",log:"txt",md:"txt",zip:"zip",rar:"zip","7z":"zip",gz:"zip",html:"html",htm:"html",
  }[ext] || (file.mime?.startsWith("audio/")?"audio":file.mime?.startsWith("video/")?"video":"");
  return '<span class="type-icon" aria-hidden="true"><span class="type-generic">'+esc(/^[a-z0-9]{1,5}$/.test(ext)?ext.toUpperCase():"ФАЙЛ")+'</span>'+
    (type?'<img data-badge hidden src="'+assetUrl('/assets/file-types/'+type+'.svg')+'" alt="" width="27" height="30">':"")+'</span>';
}
function reactionRow(message, chat) {
  const values = message.providerReactions || [];
  const local = message.reaction && !values.some(item => item.emoji === message.reaction);
  if (!values.length && !local) return "";
  const chips = values.map(({ emoji, count, peerReacted }) => {
    const portrait = chat.channel==="Telegram" && peerReacted && chat.avatarVersion
      ? `<span class="reaction-portrait">${avatar(chat)}</span>` : "";
    return `<span class="reaction-chip provider-reaction" title="${esc(emoji)} · ${count}"${portrait ? ` aria-label="${esc(emoji)} · ${esc(chat.name)}"` : ""}>${emojiText(emoji)}${portrait}${count > 1 ? `<small>${count}</small>` : ""}</span>`;
  }).join("");
  const ownChip = local
    ? `<button type="button" class="reaction-chip message-reaction" title="Снять реакцию в BeChat" aria-label="Снять реакцию ${esc(message.reaction)}">${emojiText(message.reaction)}</button>` : "";
  return `<span class="message-reactions" role="group" aria-label="Реакции">${chips}${ownChip}</span>`;
}
function fileHtml(m) {
  const files=messageFiles(m);
  const isVideo = file => playableType(file) === "video";
  const pictures=files.filter(file=>isPicture(file)||isVideo(file)||/\.tgs$/i.test(file.name));
  const media=pictures.map(file=>{
    if(/\.tgs$/i.test(file.name))return '<div class="picture-tile"><button type="button" class="picture-open sticker-open" data-file="'+esc(file.id)+'" aria-label="Открыть стикер"><span data-sticker="'+esc(file.id)+'"></span></button></div>';
    if(isVideo(file)){
      const loop=file.kind==="gif"||file.kind==="sticker";
      const source = file.download
        ? '<video class="chat-video" playsinline preload="'+(loop ? "none" : "metadata")+'" '+
          (loop ? "muted loop controls" : "controls")+' src="'+esc(file.download+"&inline=1")+
          '" aria-label="'+esc(file.name)+'"></video>'
        : "";
      const open = '<button type="button" class="video-fallback" data-file="'+esc(file.id)+
        '" aria-label="Открыть видео '+esc(file.name)+'"'+(source ? ' hidden' : '')+'>'+
        icon("play")+'<span>'+esc(file.name)+'</span></button>';
      return '<div class="picture-tile">'+source+open+'</div>';
    }
    const label=file.kind==="gif"?"Открыть GIF":file.kind==="sticker"?"Открыть стикер":"Открыть фотографию";
    return '<div class="picture-tile"><button type="button" class="picture-open" aria-busy="true" data-file="'+esc(file.id)+'" aria-label="'+label+'">'+
      '<img hidden class="bechat-photo" data-photo="'+esc(file.id)+'" alt="'+esc(file.name)+'"><span class="picture-fallback">'+icon("file")+label+'</span></button></div>';
  }).join("");
  const documents=files.filter(f=>!pictures.includes(f)).map(f=>{
    if(BeChatVoice.isVoice(f)) return BeChatVoice.markup(f,m.side==="in");
    const kind = playableType(f) ? f.kind : previewType(f);
    const label=({video:"Видео",audio:"Голосовое",music:"Музыка"})[kind] || (kind || f.name.split(".").at(-1)).toUpperCase();
    const details=f.size ? " · "+Math.max(1,Math.round(f.size/1024))+" КБ" : "";
    const content=fileIcon(f)+'<span><b>'+esc(f.name)+'</b><small>'+esc(label+details)+'</small></span>';
    const card=f.download && !kind ? '<a class="filecard" href="'+esc(f.download)+'" download="'+esc(f.name)+'" title="Скачать файл">'+content+'</a>' :
      '<button class="filecard" data-file="'+esc(f.id)+'" title="'+(kind?"Открыть предпросмотр":"Скачать файл")+'">'+content+'</button>';
    return '<div class="attachment-row">'+card+(kind?saveControl(f):"")+'</div>';
  }).join("");
  return (media ? '<div class="picture-grid'+(pictures.length>1?' album':'')+'">'+media+'</div>' : "") + documents;
}
function forwardLabel(message) {
  if (!message.forwarded) return "";
  const source = message.forwarded === "Пересланное сообщение" ? "" : ` от ${esc(message.forwarded)}`;
  return `<div class="replyquote">Переслано${source}</div>`;
}
function messageContent(m) {
  const attachments=fileHtml(m);
  const placeholder={"[Событие MAX]":"Событие из истории MAX","[Вложение]":"Вложение из истории","[Вложение MAX]":"Вложение из истории MAX"};
  const text=placeholder[m.text]||m.text;
  const caption=text ? '<div class="message-caption">'+formattedText(text,m.formats,true,m.id===matchId?searchTerm:"")+'</div>' : "";
  if(m.card?.href) return caption+'<a class="card-open" target="_blank" rel="noopener noreferrer" href="'+esc(m.card.href)+'">'+esc(({poll:"Открыть опрос",tasks:"Открыть список задач",article:"Читать статью"})[m.card.kind])+'</a>';
  return (messageFiles(m).some(isPicture) ? attachments+caption : caption+attachments) +
    BeChatText.content(m.content).map(nativeCard).join("");
}
function nativeCard(item) {
  const coordinates="latitude" in item ? item.latitude.toFixed(5)+", "+item.longitude.toFixed(5) : "";
  const point=coordinates ? "https://www.openstreetmap.org/?mlat="+item.latitude+"&mlon="+item.longitude+"#map=16/"+item.latitude+"/"+item.longitude : "";
  const seconds=Math.round(item.duration||0);
  const pad=value=>String(value).padStart(2,"0");
  const duration=seconds ? (seconds>=3600?Math.floor(seconds/3600)+":"+pad(Math.floor(seconds/60)%60):Math.floor(seconds/60))+":"+pad(seconds%60) : "";
  if(item.kind==="call")return `<section class="call-card">${icon("phone")}<div><strong>${esc(item.title)}</strong><small>${esc([item.detail,duration].filter(Boolean).join(" · "))}</small></div></section>`;
  return '<section class="native-content '+item.kind+'"><strong>'+esc(item.title)+'</strong>'+
    (item.detail||duration ? '<small>'+esc([item.detail,duration].filter(Boolean).join(" · "))+'</small>' : "")+
    (item.options ? '<ul>'+item.options.map(value=>'<li>'+esc(value.text)+(value.votes===undefined?"":'<span>'+value.votes+'</span>')+'</li>').join("")+'</ul>' : "")+
    (point||item.url?'<a class="actionlink" href="'+esc(point||item.url)+'" target="_blank" rel="noopener noreferrer">'+(point?esc(coordinates):"Открыть ссылку")+' '+icon("external")+'</a>':"")+
    '</section>';
}
const spanTags={bold:"strong",italic:"em",underline:"u",strike:"s",mono:"code"};
const emojiGraphemes=new Intl.Segmenter("ru",{granularity:"grapheme"});
const emojiToken=/[\p{Extended_Pictographic}\p{Regional_Indicator}\u20e3\p{Emoji_Modifier}]/u;
function emojiText(text) {
  if (!emojiToken.test(text)) return esc(text);
  return [...emojiGraphemes.segment(text)].map(({segment})=>emojiToken.test(segment) && !segment.includes("\ufe0e") ?
    '<span class="emoji-glyph">'+esc(segment)+'</span>' : esc(segment)).join("");
}
function formattedText(text,ranges,interactive=false,highlight="",draft=false) {
  const {spans,signals}=draft ? {spans:BeChatText.formats(text,ranges,null,true),signals:[]} : BeChatText.annotate(text,ranges);
  const hits=[];
  if(highlight?.trim()) {
    const needle=highlight.trim().toLocaleLowerCase("ru"),haystack=text.toLocaleLowerCase("ru");
    for(let i=haystack.indexOf(needle);i>=0 && hits.length<100;i=haystack.indexOf(needle,i+needle.length))
      hits.push({start:i,end:i+needle.length,type:"hit"});
  }
  const markup=(a,b)=>{
    const all=[...spans,...hits].filter(r=>r.start<b&&a<r.end);
    const cuts=[a,...new Set(all.flatMap(r=>[r.start,r.end]).filter(pos=>a<pos&&pos<b)),b].sort((x,y)=>x-y);
    return cuts.slice(1).map((end,i)=>{
      const start=cuts[i];
      let out=emojiText(text.slice(start,end));
      for (const type of new Set(all.filter(r=>r.start<=start&&end<=r.end).map(r=>r.type))) {
        const tag=type==="hit"?"mark":spanTags[type];
        if(tag)out="<"+tag+">"+out+"</"+tag+">";
        else if(draft && type==="link")out='<span class="draft-link">'+out+'</span>';
      }
      return out;
    }).join("");
  };
  let html="", cursor=0;
  for (const range of signals) {
    if(range.start<cursor)continue;
    html+=markup(cursor,range.start);
    const label=markup(range.start,range.end);
    if (range.type==="date") html+='<span class="msg-date">'+label+'</span>';
    else if (!interactive) html+='<span class="msg-date">'+label+'</span>';
    else {
      const address=esc(range.url),domain=esc(new URL(range.url).hostname);
      html+='<span class="message-link"><button type="button" class="link-copy" data-copy-link="'+address+'"'+
        (range.custom?' data-link-domain="'+domain+'"':'')+'>'+label+'</button><a class="link-visit" href="'+address+
        '" target="_blank" rel="noopener noreferrer" hidden>Открыть сайт '+icon("external")+'</a></span>';
    }
    cursor=range.end;
  }
  return html+markup(cursor,text.length);
}
let linkHoverTimer, linkHover;
function hideLinkDomain() {
  clearTimeout(linkHoverTimer);
  linkHover?.querySelector(".link-domain")?.remove();
  linkHover=null;
}
document.addEventListener("pointerover",event=>{
  const button=event.target.closest("[data-link-domain]");
  if (!button || event.pointerType!=="mouse" || linkHover===button)return;
  hideLinkDomain();
  linkHover=button;
  linkHoverTimer=setTimeout(()=>{
    if(linkHover!==button || !button.isConnected || !button.matches(":hover"))return;
    const text=document.createElement("small");
    text.className="link-domain";
    text.setAttribute("role","tooltip");
    text.textContent=button.dataset.linkDomain;
    button.append(text);
  },1200);
});
document.addEventListener("pointerout",event=>{
  if(linkHover && !linkHover.contains(event.relatedTarget))hideLinkDomain();
});
async function copyMessageLink(button) {
  const value=button.dataset.copyLink;
  try { await navigator.clipboard.writeText(value); }
  catch {
    const input=document.createElement("textarea");
    input.className="clipboard-target";input.value=value;
    document.body.append(input);input.select();
    const copied=document.execCommand("copy");
    input.remove();button.focus({preventScroll:true});
    if(!copied)throw Error("Не удалось скопировать ссылку");
  }
  button.nextElementSibling.hidden=false;
  toast("Ссылка скопирована");
}
const deliveryLabel = {sent:"Отправлено",delivered:"Доставлено",read:"Прочитано"};
let pendingSend;
function threadHtml(x) {
  if(x.loadingHistory)return '<div class="history-spinner" role="status" aria-label="Загрузка сообщений"></div>';
  const messages = pendingSend?.chatId===x.id && !x.hasLater && !x.messages.some(message=>message.id===pendingSend.message.id)
    ? [...x.messages,pendingSend.message] : x.messages;
  let prior = "";
  return (x.hasEarlier ? '<button class="actionlink" data-act="earlier">Загрузить более ранние сообщения</button>' : "") + (
    messages
      .map((m,index) => {
        let sep = "";
        const d = dayKey(m.at);
        if (d !== prior) {
          prior = d;
          sep = `<div class="day">${d === dayKey(Date.now()) ? "Сегодня, " : ""}${date(m.at)}</div>`;
        }
        const same=other=>other && m.side!=="note" && m.side===other.side &&
          (m.authorId||m.author||"")===(other.authorId||other.author||"") &&
          dayKey(other.at)===d && Math.abs(Date.parse(other.at)-Date.parse(m.at))<=5*60000;
        const before=same(messages[index-1]),after=same(messages[index+1]);
        const sender = m.author?.trim();
        const portrait=m.side==="note"?"":m.side==="in"?avatar(x):
          sender || x.accountId ? '<span class="avatar sender-avatar" title="' + esc(sender || "Аккаунт отправителя") + '">' +
            (sender ? esc(sender.split(/\s+/).slice(0, 2).map(word => word[0]).join("")) : icon("user")) + '</span>' : "";
        const files=messageFiles(m), hasPictures=files.some(isPicture);
        const singlePicture = files.length === 1 && hasPictures;
        const captionedPhoto = singlePicture && m.text && !["sticker", "gif"].includes(files[0].kind) &&
          !/^image\/gif$/i.test(files[0].mime || "") && !/\.gif$/i.test(files[0].name);
        const photoLayout = captionedPhoto ? " compact-photo captioned-photo" : singlePicture && !m.text ? " compact-photo" : "";
        const attachmentClass=hasPictures ? "filebubble picture-bubble"+photoLayout : m.file?"filebubble":"";
        const smsStatus = m.status === "queued" && x.smsOnline === false
          ? "Рабочий телефон или SIM недоступны" : BeChatSms.labels[m.status] || m.status;
        return `${sep}<div class="msg ${esc(m.side)}${before?" continues":""}${after?" grouped":""}" data-mid="${esc(m.id)}">${m.side!=="note"?'<div class="message-portrait">'+(after?"":portrait)+'</div>':""}<div tabindex="0" role="group" aria-haspopup="dialog" aria-keyshortcuts="Enter Shift+F10" class="bubble ${attachmentClass} ${m.id===matchId ? "hit" : ""}">${m.side === "note" ? "<small>Внутренняя заметка</small><br>" : ""}${m.quote ? `<div class="replyquote">${m.quoteAuthor ? '<strong>'+esc(m.quoteAuthor)+'</strong>' : ""}${esc(m.quote)}</div>` : ""}${forwardLabel(m)}${messageContent(m)}<div class="message-footer">${reactionRow(m,x)}<span class="meta">${x.channel === "SMS" && m.side === "out" ? esc(smsStatus) + " · " : ""}${m.edited ? "изменено · " : ""}${time(m.at)} ${m.side === "out" ? (deliveryLabel[m.status] && x.channel !== "SMS" ? '<span class="delivery-state '+esc(m.status)+'">'+deliveryLabel[m.status]+'</span>' : "") + (deliveryIcon(m.status, true) || icon(["sending", "queued", "scheduled", "unknown", "demo"].includes(m.status) ? "clock" : ["failed", "cancelled", "expired"].includes(m.status) ? "close" : "clock")) : ""}${x.channel !== "SMS" && ["failed", "unknown", "sending"].includes(m.status) ? { failed: "Ошибка", unknown: "Статус уточняется", sending: "Отправляется" }[m.status] : ""}</span></div></div></div>`;
      })
      .join("") || '<p class="quickempty">Здесь появятся сообщения диалога</p>'
  ) + (x.hasLater ? '<button class="actionlink history-latest" data-act="latest">К последним сообщениям</button>' : "");
}
let matchIndex=0, matchedCount=0, matchId="", searchSequence=0;
async function jumpToMessage(id) {
  const chat=active;
  const anchor=()=>$('#thread [data-mid="'+CSS.escape(id)+'"]');
  if (!anchor()) {
    aroundMessage=id;
    historyLimit=initialHistorySize;
    await refresh();
    if(active!==chat || aroundMessage!==id)return;
  }
  render(false);
  const target=anchor();
  target?.scrollIntoView({block:"center"});
  target?.classList.add("flash");
  setTimeout(()=>target?.classList.remove("flash"),1100);
}
async function findMatch(index=0) {
  const search=document.querySelector(".threadsearch"), chat=active, query=searchTerm?.trim();
  const generation=++searchSequence;
  if (!search || !chat) return;
  const counter=search.querySelector(".resultsinfo");
  const arrows=search.querySelectorAll("[data-search-step]");
  for (const arrow of arrows) arrow.disabled=true;
  if(!query) {
    matchedCount=0; matchId="";counter.textContent="";
    render(false);
    return;
  }
  counter.textContent = "Ищем…";
  const current = () => active===chat && generation===searchSequence && search.isConnected && searchTerm?.trim()===query;
  let result;
  try {
    result=await api("chats/"+encodeURIComponent(chat)+"/search?"+new URLSearchParams({q:query,hit:String(index)}));
  } catch (error) {
    if (!current()) return;
    if (!temporaryFailure(error)) { counter.textContent = ""; throw error; }
    matchId = "";
    matchedCount = 0;
    counter.innerHTML = 'Ошибка поиска <button class="actionlink sel" data-act="retry-match" data-index="'+index+'">Повторить поиск</button>';
    return;
  }
  if (!current()) return;
  matchIndex=result.index;
  matchedCount=result.count;
  matchId=result.id||"";
  counter.textContent=matchedCount ? (matchIndex+1)+" из "+matchedCount : "Совпадений нет";
  for (const arrow of arrows) arrow.disabled=matchedCount<=1;
  if (matchId) await jumpToMessage(matchId);
  else render(false);
}
function stepMatch(step) {
  if (matchedCount>1) return findMatch((matchedCount+matchIndex+step)%matchedCount);
}
const galleryFiles=new Map();
let gallerySequence=0;
async function showGallery(kind="visual",page=0) {
  const chat=active, generation=++gallerySequence;
  const views=[["visual","Фото и видео"],["documents","Документы"],["voice","Аудио"]];
  if (activeModal !== "gallery" || !$("#modal").open) {
    const tabs = '<div class="gallery-tabs">' + views.map(([key, label]) =>
      `<button type="button" class="tab" data-gallery="${key}:0">${label}</button>`).join("") + '</div>';
    modal("Файлы и медиа", tabs + '<section id="gallery-content"></section>', "gallery");
  }
  const panel = $("#gallery-content");
  if (panel.contains(document.activeElement)) {
    $("#modalbody [data-gallery='" + kind + ":0']").focus();
  }
  for (const tab of $("#modalbody").firstElementChild.querySelectorAll("[data-gallery]")) {
    const selected = tab.dataset.gallery === kind + ":0";
    tab.classList.toggle("sel", selected);
    tab.setAttribute("aria-pressed", selected);
  }
  panel.innerHTML = '<p class="minor loading-label" role="status">Загружаем вложения…</p>';
  const current = () => chat === active && generation === gallerySequence &&
    activeModal === "gallery" && $("#modal").open;
  let result;
  try {
    result = await api("chats/" + encodeURIComponent(chat) + "/media?" + new URLSearchParams({ kind, page: String(page) }));
  } catch (error) {
    if (current()) {
      panel.innerHTML = `<p role="alert">${esc(error.message)}</p>
        <button class="secondary" type="button" data-gallery="${kind}:${page}">Повторить загрузку</button>`;
    }
    return;
  }
  if (!current()) return;
  const { items, more } = result;
  for (const item of items) galleryFiles.set(item.id, item);
  const month=new Intl.DateTimeFormat("ru",{month:"long",year:"numeric"});
  const rows=items.map((file,index)=>{
    const group=kind==="visual" && (!index || month.format(new Date(file.at))!==month.format(new Date(items[index-1].at)));
    return (group?`<h3>${month.format(new Date(file.at))}</h3>`:"")+`<div class="gallery-item">${fileHtml({file})}<button class="actionlink" data-source="${esc(file.message)}">${esc(date(file.at))} · К сообщению ${icon("external")}</button></div>`;
  }).join("");
  panel.innerHTML = (rows?'<div class="gallery-items '+kind+'">'+rows+"</div>":'<p class="minor">Здесь пока нет вложений.</p>')+
    '<div class="gallery-tabs">'+(page?'<button class="tab" data-gallery="'+kind+':'+(page-1)+'">Предыдущая</button>':"")+
    (more?'<button class="tab" data-gallery="'+kind+':'+(page+1)+'">Следующая</button>':"")+"</div>";
  paintPhotos();
  BeChatVoice.mount();
}
let presenceTimer;
function avatarButton(chat) {
  return chat.avatarVersion ? '<button type="button" class="avatar-zoom" data-act="avatar" aria-label="Открыть фото контакта">'+avatar(chat)+'</button>' : avatar(chat);
}
function refreshPresence() {
  clearTimeout(presenceTimer);
  const label=$("#chat-presence");
  const presence=c()?.presence;
  const remaining=(c()?.typingUntil||0)-Date.now();
  if(label && remaining>0){
    label.hidden=false;
    label.classList.remove("online");
    label.textContent = "Печатает…";
    presenceTimer = setTimeout(refreshPresence, remaining);
    return;
  }
  if(!label)return;
  const now=Date.now(), at=Number(presence?.at)*1000;
  const online=presence?.kind==="online" && at>now;
  let value={
    recently:"Был(а) недавно", week:"Был(а) на этой неделе", month:"Был(а) в этом месяце",
  }[presence?.kind]||"";
  if(online) {
    value="В сети";
    presenceTimer=setTimeout(refreshPresence,Math.max(0,at-now));
  } else if(presence?.kind==="offline" && at>0) {
    const minutes=Math.max(0,Math.floor((now-at)/60000));
    if(minutes<1)value="Был(а) только что";
    else if(minutes<60){
      const relative=new Intl.RelativeTimeFormat("ru",{numeric:"always"});
      value="Был(а) "+relative.format(-minutes,"minute");
    } else if(minutes<1440)value="Был(а) "+Math.floor(minutes/60)+" ч назад";
    else {
      const yesterday=new Date(now);
      yesterday.setDate(yesterday.getDate()-1);
      value=dayKey(at)===dayKey(yesterday)?"Был(а) вчера в "+time(at):"Был(а) "+date(at)+" в "+time(at);
    }
    presenceTimer=setTimeout(refreshPresence,60000);
  }
  label.textContent = c()?.channel === "SMS" ? "" : value;
  label.hidden=!label.textContent;
  label.classList.toggle("online",online);
}
function renderHead() {
  const x = c();
  const sender = phoneMode ? phonePanel.sender?.label : x?.smsSender;
  const header = $("#chathead");
  const focused = header.contains(document.activeElement) ? document.activeElement : null;
  const markup = x
    ? (phoneMode ? '<button class="actionlink to-deal" data-act="to-deal">'+icon("back")+'К диалогам сделки</button>' : btn("back","back","К диалогам","icon mobileback")) +
      `<div class="idbutton">${avatarButton(x)}<span><strong>${crmOrigin && /^[1-9]\d*$/.test(x.contactId) ? '<a class="contact-link" target="_blank" rel="noopener noreferrer" href="'+esc(crmOrigin)+'/contacts/detail/'+x.contactId+'">'+esc(x.name)+'</a>' : esc(x.name)}</strong><span class="chantext">${channelBadge(x.channel)}${esc(x.channel)}${phoneMode ? " · " + esc(ctx.get("phone")) : sender ? " · " + esc(sender) : ""}<span id="chat-presence" class="chat-presence" hidden></span></span></span></div><span class="tools">${phoneMode ? btn("feedback","chat","Обратная связь BeChat") : ""}${btn("find","search","Поиск по сообщениям")}${btn("info","panel","Карточка контакта")}${x.readOnly ? "" : btn("more","more","Действия с диалогом")}</span>`
    : "";
  header.innerHTML = !x && phoneMode ? '<button class="actionlink to-deal" data-act="to-deal">'+icon("back")+'К диалогам сделки</button><span class="tools">'+btn("feedback","chat","Обратная связь BeChat")+"</span>" : markup;
  if (focused?.dataset.act) header.querySelector("[data-act='" + focused.dataset.act + "']")?.focus({ preventScroll: true });
  else if (focused?.matches(".contact-link")) header.querySelector(".contact-link")?.focus({ preventScroll: true });
  refreshPresence();
}
function renderCompose() {
  const composer=$("#composer");
  if (!c() || !editable()) {
    BeChatMedia.cancel();
    composer.innerHTML = c()?.readOnly ? '<div class="composewrap quickempty">Переписка доступна только для чтения</div>' : "";
    return;
  }
  if (BeChatMedia.preserve(active,note) || BeChatAttachments.preserve(active,note)) return;
  const draft = draftBag()[active] || "";
  const markup=
    `<div class="composewrap${note?" note-compose":""}"><div class="composeactions"><button class="actionlink ${!note ? "sel" : ""}" data-act="message" aria-pressed="${!note}">${icon("chat")}Сообщение</button><button class="actionlink ${note ? "sel" : ""}" data-act="note" aria-pressed="${note}">${icon("lock")}Заметка</button><button class="actionlink last" data-act="templates">${icon("bolt")}Шаблоны</button></div>${attachment || reply ? `<div class="attached">${icon(attachment ? "attach" : "reply")}${reply && !attachment ? `${reply.photo?`<img alt="" data-photo="${esc(reply.photo)}">`:""}<span><strong>${esc(reply.author)}</strong>${esc(reply.text)}</span>` : esc(attachment?.name)}${btn("clearattach", "close", "Убрать")}</div>` : ""}<div class="format-tools" role="toolbar" aria-label="Форматирование текста" hidden></div><div class="composebox">${c().channel === "SMS" && !note ? btn("sms-time", "clock", "Запланировать SMS") : btn("attach", "attach", "Прикрепить файл")}<div id="draft" class="draft-input" role="textbox" aria-multiline="true" aria-label="${note ? "Текст заметки" : "Текст сообщения"}" contenteditable="plaintext-only" data-placeholder="${note ? "Заметка для коллег…" : "Сообщение…"}"></div>${!note && profile.aiDrafts ? btn("ai-draft","bolt","Предложить ответ","icon ai-draft") : ""}${btn("emoji", "smile", "Эмодзи")}${note?'<button class="primary save-note" data-act="send">Сохранить заметку</button>':btn("send","send","Отправить","icon send")}</div>${c().channel === "SMS" && !note ? '<div class="sms-meter" id="sms-meter"></div>' : ""}</div>`;
  const previous=$("#draft"), sameDraft=previous?.dataset.key===draftKey();
  if (sameDraft && composerLayout===markup) {
    if (draft!==draftValue()) writeDraft(previous,draft);
    BeChatMedia.sync();
    updateSmsMeter();
    return;
  }
  const focused=sameDraft && document.activeElement===previous, selection=focused && draftSelection(previous);
  const action=sameDraft && composer.contains(document.activeElement) && document.activeElement.dataset.act;
  composer.innerHTML=markup;
  composerLayout=markup;
  const replyPhoto = composer.querySelector("img[data-photo]");
  if (replyPhoto) thumbnailObserver.observe(replyPhoto);
  const input=$("#draft");
  input.dataset.key=draftKey();
  writeDraft(input,draft);
  if(focused) {
    input.focus({preventScroll:true});
    if(selection)setDraftSelection(input,selection.start,selection.end);
  }
  const clip = $('#composer [data-act="attach"]');
  if (clip) { clip.setAttribute("aria-haspopup","menu"); clip.setAttribute("aria-expanded","false"); }
  if (!note && c().channel !== "SMS") $('#composer [data-act="emoji"]').setAttribute("aria-expanded","false");
  BeChatMedia.mount();
  if (action) {
    const restored=composer.querySelector('[data-act="'+action+'"]');
    (restored && !restored.hidden ? restored : input).focus({preventScroll:true});
  }
  updateSmsMeter();
  showFormatTools();
}
let composerLayout = "";
const draftValue = (input=$("#draft"))=>input?.textContent || "";
function writeDraft(input,text) {
  const html=formattedText(text,formatDrafts.get(draftKey())||[],false,"",true)+(text.endsWith("\n")?"<br>":"");
  if(input.innerHTML!==html)input.innerHTML=html;
  input.dataset.empty=String(!text);
}
function draftSelection(input=$("#draft")) {
  const selection=document.getSelection();
  if (!input || !selection?.rangeCount || !input.contains(selection.anchorNode) || !input.contains(selection.focusNode)) return null;
  const range=selection.getRangeAt(0), prefix=document.createRange();
  prefix.selectNodeContents(input);
  prefix.setEnd(range.startContainer,range.startOffset);
  const start=prefix.toString().length;
  return {start,end:start+range.toString().length};
}
function setDraftSelection(input,start,end=start) {
  const walker=document.createTreeWalker(input,NodeFilter.SHOW_TEXT), range=document.createRange();
  range.selectNodeContents(input);
  range.collapse(false);
  let node, offset=0, foundStart=false;
  while((node=walker.nextNode())) {
    const stop=offset+node.length;
    if(!foundStart && start<=stop) {range.setStart(node,start-offset);foundStart=true;}
    if(foundStart && end<=stop) {range.setEnd(node,end-offset);break;}
    offset=stop;
  }
  const selection=document.getSelection();
  selection.removeAllRanges();
  selection.addRange(range);
}
function syncDraft(input,value,selection,redraw) {
  if (input.dataset.key!==draftKey() || !input.isConnected) return;
  const key=draftKey(), previous=formatDrafts.get(key)||[];
  formatDrafts.set(key,BeChatText.edited(draftBag()[active]||"",value,previous));
  draftBag()[active]=value;
  input.dataset.empty=String(!value);
  if (redraw && (previous.length || value!==draftValue(input) || !value || value.endsWith("\n"))) {
    writeDraft(input,value);
    if(selection)setDraftSelection(input,Math.min(value.length,selection.start),Math.min(value.length,selection.end));
  }
  showFormatTools();
  BeChatMedia.sync();
  updateSmsMeter();
}
function replaceDraftSelection(text) {
  const input=$("#draft");
  if(!input || sending)return;
  const value=draftValue(input);
  const {start,end}=draftSelection(input)||{start:value.length,end:value.length};
  const inserted=text.replace(/\r\n?/g,"\n").slice(0,4000-value.length+end-start).replace(/[\uD800-\uDBFF]$/,"");
  const caret=start+inserted.length;
  syncDraft(input,value.slice(0,start)+inserted+value.slice(end),{start:caret,end:caret},true);
}
const formatLabels={bold:"Полужирный",italic:"Курсив",underline:"Подчёркнутый",strike:"Зачёркнутый",link:"Гиперссылка",mono:"Моноширинный",clear:"Убрать форматирование"};
const formatMarks={bold:"<b>Ж</b>",italic:"<em>К</em>",underline:"<u>Ч</u>",strike:"<s>З</s>",link:icon("external"),mono:"<code>Т</code>",clear:"×"};
let selectedText;
function supportedFormats() {
  const channel=note?"Telegram":c()?.channel;
  return BeChatText.supported[channel]||[];
}
function showFormatTools() {
  const input=$("#draft"), tools=$(".format-tools");
  if (!tools || !input || document.activeElement!==input) return;
  const {start=0,end=0}=draftSelection(input)||{};
  if(start===end) {
    tools.hidden=true;selectedText=null;
    return;
  }
  selectedText={key:draftKey(),value:draftValue(input),start,end};
  const available=supportedFormats(), ranges=formatDrafts.get(draftKey())||[];
  tools.innerHTML=[...BeChatText.styles,"clear"].map(type=>{
    const disabled=type!=="clear" && !available.includes(type);
    const description=disabled ? formatLabels[type]+" · "+c().channel+" не поддерживает этот формат" : formatLabels[type];
    return `<span title="${esc(description)}"><button type="button" class="icon" data-style="${type}" aria-label="${esc(description)}" aria-pressed="${ranges.some(r=>r.type===type&&r.start<=start&&r.end>=end)}" ${disabled?"disabled":""}>${formatMarks[type]}</button></span>`;
  }).join("");
  tools.hidden=false;
}
function applyDraftFormat(type, url) {
  const input=$("#draft"), selection=selectedText;
  if(!input || !selection || selection.key!==draftKey() || selection.value!==draftValue(input))return;
  const {start,end}=selection, old=formatDrafts.get(draftKey())||[];
  const existing=old.find(r=>r.type===type&&r.start<=start&&r.end>=end);
  const ranges=old.flatMap(r=>{
    if((type!=="clear"&&r.type!==type) || r.start>=end || start>=r.end)return [r];
    return [r.start<start?{...r,end:start}:null,r.end>end?{...r,start:end}:null].filter(Boolean);
  });
  if(type!=="clear" && (!existing || url))ranges.push({type,start,end,...(url?{url}:{})});
  formatDrafts.set(draftKey(),BeChatText.formats(selection.value,ranges,note?"Telegram":c().channel,true));
  writeDraft(input,selection.value);
  input.focus({preventScroll:true});
  setDraftSelection(input,start,end);
  showFormatTools();
}
document.addEventListener("selectionchange",showFormatTools);
document.addEventListener("beforeinput",event=>{
  if(event.target.id!=="draft" || event.isComposing)return;
  if(event.inputType==="insertParagraph" || event.inputType==="insertLineBreak") {
    event.preventDefault();
    replaceDraftSelection("\n");
  }
});
document.addEventListener("paste",event=>{
  if(event.target.id!=="draft")return;
  event.preventDefault();
  replaceDraftSelection(event.clipboardData?.getData("text/plain")||"");
});
document.addEventListener("drop",event=>{
  if(event.target.closest("#draft"))event.preventDefault();
});
document.addEventListener("pointerdown",event=>{
  if(event.target.closest(".format-tools [data-style]"))event.preventDefault();
});
const knownDealTitles=new Map(), requestedDealTitles=new Set();
window.addEventListener("message",event=>{
  if(event.source!==parent || event.origin!==window.BECHAT_CONFIG?.crmOrigin ||
      event.data?.type!=="bechat:crm:lead-names:result")return;
  for(const [id,name] of Object.entries(event.data.names||{}))
    if(requestedDealTitles.has(id) && typeof name==="string" && name.trim())knownDealTitles.set(id,name.slice(0,240));
  if(detailsOpen && !feedbackOpen)renderDetails();
});
function overdueBadge(count) {
  if (!Number.isSafeInteger(count) || count<=0) return "";
  const label="Просроченные задачи: "+count;
  return '<span class="overdue-badge" title="'+label+'" aria-label="'+label+'">'+count+'</span>';
}

const taskDeadline = new Intl.DateTimeFormat("ru",{day:"numeric",month:"short",hour:"2-digit",minute:"2-digit"});

function crmTaskList(chat) {
  const tasks=chat.crmTasks||[];
  if (!tasks.length) {
    return '<p class="crm-task-empty">'+(chat.tasksPending ? "Сверяем задачи с amoCRM…" : "Нет открытых задач")+'</p>';
  }
  return [[true,"Просроченные"],[false,"Активные"]].map(([overdue,label])=>{
    const group=tasks.filter(task=>task.overdue===overdue);
    if (!group.length) return "";
    const items=group.map(task=>{
      const title=chat.linkedLeadNames?.[task.lead] || "Сделка №"+task.lead;
      const href=esc(crmOrigin)+"/leads/detail/"+esc(task.lead);
      const deadline=taskDeadline.format(task.deadline*1000);
      return '<li><a class="crm-task" data-crm-task="'+esc(task.id)+'" href="'+href+'" target="_blank" rel="noopener noreferrer">'+
        '<strong>'+esc(task.title||"Задача без описания")+'</strong><span class="crm-task-meta">'+
        '<time datetime="'+new Date(task.deadline*1000).toISOString()+'">'+esc(deadline)+'</time>'+
        '<span class="crm-task-deal">'+esc(title)+'</span></span></a></li>';
    });
    return '<div class="crm-task-group'+(overdue?' overdue':'')+'"><h3>'+label+'</h3><ul>'+items.join("")+'</ul></div>';
  }).join("")+(chat.tasksPending ? '<p class="crm-task-empty">Обновляем список задач…</p>' : "");
}

function dealCards(chat) {
  const current = chat.currentDeal || (ctx.get("entity")==="leads"?ctx.get("entityId"):"");
  const ids=[...new Set([current,...(chat.linkedLeads||[])].filter(id=>/^[1-9]\d{0,15}$/.test(String(id))).map(String))];
  if(!ids.length) return '<small class="deal-empty">По данным контакта пока нет совпадения в amoCRM.</small>';
  ids.sort((a,b)=>Number(b===current)-Number(a===current));
  const unresolved=ids.filter(id=>!requestedDealTitles.has(id) && !chat.linkedLeadNames?.[id]).slice(0,30);
  if(embeddedCRM && window.BECHAT_CONFIG?.crmOrigin && unresolved.length){
    for(const id of unresolved)requestedDealTitles.add(id);
    parent.postMessage({type:"bechat:crm:lead-names",ids:unresolved},window.BECHAT_CONFIG.crmOrigin);
  }
  const cards=ids.map(id=>{
    const title=(id===current && chat.currentDealName)||knownDealTitles.get(id)||chat.linkedLeadNames?.[id]||
      (String(chat.leadId)===id && chat.deal ? chat.deal : "Сделка №"+id);
    const badge=overdueBadge(chat.overdueByDeal?.[id]);
    return crmOrigin ? '<a class="dealbox" href="'+esc(crmOrigin)+'/leads/detail/'+id+'" target="_blank" rel="noopener"><strong>'+esc(title)+'</strong>'+badge+'<span class="dealfoot">Открыть в amoCRM '+icon("external")+'</span></a>' : '<div class="dealbox"><strong>'+esc(title)+'</strong>'+badge+'</div>';
  });
  return cards[0]+(cards.length>1 ? '<details class="detail-extra"><summary>Другие сделки · '+(cards.length-1)+'</summary>'+cards.slice(1).join("")+'</details>' : "");
}
function renderDetails() {
  const d = $("#details"),
    x = c();
  d.className =
    "details" +
    (!detailsOpen ? " closed" : innerWidth <= 1180 ? " overlay" : "");
  if (!x || !detailsOpen) {
    d.innerHTML = "";
    delete d.dataset.chat;
    return;
  }
  const focused = d.dataset.chat === x.id && d.contains(document.activeElement) ? document.activeElement : null;
  const taskId = focused?.dataset.crmTask;
  const action = focused?.dataset.act;
  d.dataset.chat = x.id;
  const sections=new Set([...d.querySelectorAll("details[open]")].map(item=>item.querySelector("summary")?.textContent));
  d.innerHTML = `<div class="detailshead"><b>Карточка контакта</b>${btn("detailsclose", "close", "Закрыть карточку")}</div><div class="problock">${avatarButton(x)}<h2>${esc(x.name)}</h2><small class="chantext">${channelBadge(x.channel)}${esc(x.channel)}</small></div><section class="detailsection"><div class="sectioncap">${icon("brief")}Сделка</div>${dealCards(x)}<div class="fielditem"><label>Ответственный</label><span>${esc(x.responsibleName || "—")}</span></div></section><section class="detailsection">${modalBtn("media","attach","Файлы и медиа")}${[
    ["Контакт", x.username ? "@" + x.username : x.phone || x.smsNumber || "—"],
  ]
    .map(
      ([k, v]) =>
        `<div class="fielditem"><label>${k}</label><span>${esc(v)}</span></div>`,
    )
    .join(
      "",
    )}${editable() && x.channel !== "SMS" && (x.phone || (x.channel === "WhatsApp" && x.peer)) && chatChannels().includes("SMS") ? modalBtn("contact-sms", "mail", "Написать SMS") : ""}</section><details class="detailsection"><summary>Теги</summary>${editable() ? btn("tags", "plus", "Изменить теги") : ""}<div class="pillset">${(x.tags || []).map((t) => `<span class="chip">${esc(t)}</span>`).join("") || "<small>Нет тегов</small>"}</div></details><details class="detailsection"><summary>Задачи</summary>${crmTaskList(x)}</details>`;
  for(const item of d.querySelectorAll("details")) item.open=sections.has(item.querySelector("summary")?.textContent);
  // A refresh may reorder tasks or update their text. A task ID survives both.
  const next = taskId ? d.querySelector(`[data-crm-task="${CSS.escape(taskId)}"]`) :
    action ? d.querySelector(`[data-act="${CSS.escape(action)}"]`) : null;
  next?.focus({preventScroll:true});
}
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
function syncMotion() {
  const running = motion && !reducedMotion.matches;
  document.body.classList.toggle("no-motion", !running);
}
reducedMotion.addEventListener("change", syncMotion);
function render(scroll = true) {
  if (archiveRefreshFailed && archiveRefreshSession!==token) showArchiveRefreshError(false);
  if (dealFeedMode) { renderDealFeed(); return; }
  if (!phoneMode) {
    renderRail();
    renderList();
  }
  if (feedbackOpen) { window.beChatMessageMenu?.sync(); return; }
  $("#dialog").dataset.channel=c()?.channel||"";
  renderHead();
  document.querySelector(".pinbar")?.remove();
  const pm = c()?.messages.find((m) => m.id === c()?.pinMessage);
  if (pm)
    $("#chathead").insertAdjacentHTML(
      "afterend",
      `<button class="pinbar" data-act="jump">${icon("pin")}<span><b>Закреплённое сообщение</b><small>${esc(pm.file?.name || pm.text)}</small></span>${icon("down")}</button>`,
    );
  const el = $("#thread"),
    pos = el.scrollTop;
  const changed=paintThread(el,active,c()?threadHtml(c()):phoneMode ? emptyPhoneChat() : '<p class="quickempty">Выберите диалог или начните новый</p>');
  renderCompose();
  renderDetails();
  if(phoneMode)scheduleWarmup();
  if(changed){
    el.scrollTop=scroll?el.scrollHeight:pos;
    BeChatVoice.mount();
  }
  window.beChatMessageMenu?.sync();
  syncMotion();
  paintPhotos();
  BeChatStickers.mount();
  readVisibleChat();
}
const readRequests=new Map();
function readVisibleChat() {
  const chat=c(), thread=$("#thread");
  if (dealFeedMode || feedbackOpen || document.hidden || chat?.loadingHistory || !chat?.unread || chat.hasLater || aroundMessage ||
      !thread?.getClientRects().length || !thread.clientHeight ||
      thread.scrollHeight-thread.scrollTop-thread.clientHeight>32 ||
      readRequests.has(chat.id)) return;
  const last=chat.messages.findLast(message=>message.side==="in" && !message.historical);
  if (!last) return;
  const session=token;
  readRequests.set(chat.id,last.id);
  void api("chats/"+encodeURIComponent(chat.id)+"/read","POST",{message:last.id},chat).then(()=>{
    const current=state.chats.find(row=>row.id===chat.id);
    if (token===session && current?.messages.findLast(message=>message.side==="in" && !message.historical)?.id===last.id) {
      current.unread=0;
      renderList();
    }
  }).catch(()=>{}).finally(()=>{
    if (readRequests.get(chat.id)===last.id) readRequests.delete(chat.id);
  });
}
let loadingEarlier=false;
$("#thread").addEventListener("scroll",event=>{
  readVisibleChat();
  const el=event.currentTarget;
  if(!loadingEarlier && !el.querySelector('[data-act="earlier"][data-retry]') && !feedbackOpen && !aroundMessage && c()?.hasEarlier && !c().loadingHistory &&
     el.scrollTop<el.clientHeight && el.scrollHeight>el.clientHeight*2 && historyLimit<2000)
    guarded(()=>handle("earlier"));
},{passive:true});
document.addEventListener("visibilitychange",()=>readVisibleChat());

function emptyPhoneChat() {
  const { loading, error, options, contact, emptyReason } = phonePanel;
  if (loading || !token || !error && !options) return '<p class="quickempty loading-label" role="status">Открываем чат…</p>';
  const retry = '<button class="primary" type="button" data-act="phone-retry">Повторить</button>';
  if (error) return '<section class="phone-choice"><h2>Не удалось открыть переписку</h2><p role="alert">'+esc(error)+'</p>'+retry+
    (phonePanel.account ? '<button class="secondary" type="button" data-act="phone-choose">Выбрать другой аккаунт</button>' : '')+'</section>';
  const header = '<section class="phone-choice"><h2>'+esc(contact.name)+'</h2>'+
    (contact.name === contact.phone ? '' : '<p>'+esc(contact.phone)+'</p>');
  if (!options.length) return header+'<h3>Нет доступных каналов</h3><p>'+
    esc(emptyReason || "Проверьте доступ к каналам BeChat для этой сделки.")+'</p>'+retry+'</section>';
  return header+'<h3>Выберите канал и аккаунт</h3>'+
    options.map(option=>'<button class="chatrow" type="button" data-sender="'+esc(option.id)+'">'+messengerMark(option.channel)+
      '<span class="rowtext"><b>'+esc(option.channel)+'</b><small>'+esc(option.label || (option.corporate ? "Общий аккаунт" : "Личный аккаунт"))+
      (option.writable ? '' : ' · Только чтение')+'</small></span></button>').join("")+'</section>';
}
function replyDraft(message) {
  const picture=messageFiles(message).find(isPicture);
  return { id: message.id, author:message.author || (message.side==="out"?"Вы":c()?.name), photo:picture?.id, text: (message.text || message.file?.name || "Вложение").slice(0, 220) };
}
function replyFields(draft) {
  return draft ? { quote: draft.text, replyTo: draft.id } : {};
}
// The server may also change the selection when a deal leaves the accessible list.
function selectDraft(id, internal=false) {
  if (active===id && note===internal) return;
  if (active !== id) {previousPage=undefined;closeFilePreview(false);}
  if (active && (attachment || reply)) modeDrafts[draftKey()]={attachment,reply};
  BeChatAttachments.close();
  BeChatMedia.cancel();
  active=id;
  note=internal;
  const saved=modeDrafts[draftKey()];
  attachment=saved?.attachment||null;
  reply=saved?.reply||null;
  delete modeDrafts[draftKey()];
}
function openChat(id) {
  feedbackOpen=false;
  if(manualUnread.has(id))markUnread(id,false);
  galleryFiles.clear();
  BeChatAttachments.close();
  BeChatMedia.cancel();
  if(active!==id)BeChatVoice.stop();
  selectDraft(id);
  clearTimeout(renderList.timer);
  const target=c();
  const cold=target && !useHistory(target) && target.hasEarlier && target.messages.length===1;
  if(cold)target.loadingHistory=true;
  historyLimit = Math.max(initialHistorySize,target?.messages.length||0);
  aroundMessage = "";
  searchTerm = null;
  searchSequence++;
  matchId=""; matchedCount=0;
  note = false;
  document.body.classList.add("chat-open");
  document.querySelector(".threadsearch")?.remove();
  render();
  const thread = $("#thread");
  thread.scrollTop = thread.scrollHeight;
  if(cold) {
    const pending=pendingThreads.get(id) || fetchThreads([id]);
    void pending.then(()=>{
      if(c()!==target || feedbackOpen || aroundMessage || !target.loadingHistory || !useHistory(target))return;
      delete target.loadingHistory;
      render();
    });
  }
  guarded(async()=>{
    try { await refresh(); }
    finally {
      if(active===id && !feedbackOpen) {
        if(target?.loadingHistory)delete target.loadingHistory;
        render();
      }
    }
  });
}
function selectedForm() {
  return new FormData($("#modalbody form"));
}
function templateMenu() {
  modal(
    draftValue() ? "Добавить шаблон в конец текста" : "Шаблоны сообщений",
    state.templates
      .map(
        (t) =>
          `<div class="modalrow"><button class="modalbtn" data-template="${esc(t.id)}" data-draft-key="${esc(draftKey())}">${icon("bolt")}<span>${esc(t.title)}<small>${esc(t.text)}</small></span></button>${editable() ? `<button class="icon" aria-label="Редактировать шаблон" data-edit="${esc(t.id)}">${icon("compose")}</button>` : ""}</div>`,
      )
      .join("") +
      (editable() ? modalBtn("newtemplate", "plus", "Создать шаблон") : ""),
    "templates",
  );
}
function templateForm(id) {
  const t = state.templates.find((x) => x.id === id) || {
    id: "",
    title: "",
    text: "",
  };
  modal(
    "Шаблон",
    form(
      "template",
      `<input type="hidden" name="id" value="${esc(t.id)}">` +
        field("Название", "title", t.title, "text", true) +
        area("Текст · переменная {имя}", "text", t.text),
    ),
  );
}

async function attachmentBlob(file, signal) {
  {
    const response = await fetch(scopedPath("/api/files/" + encodeURIComponent(file.id)), {
      headers: { Authorization: "Bearer " + token },
      signal,
    });
    if (!response.ok) {
      let reason;
      try {reason=(await response.json()).error;} catch {}
      throw Error(reason || "Ошибка получения файла · "+response.status);
    }
    return response.blob();
  }
}
async function activateAttachment(id, button, save = false) {
  const galleryItem = button?.closest(".gallery-item") && galleryFiles.get(id);
  const file = galleryItem || c()?.messages.flatMap(messageFiles).find(f=>f.id===id) || galleryFiles.get(id);
  if (!file) return;
  if (!save && /\.tgs$/i.test(file.name)) {
    modal("Стикер",'<div class="sticker-view" data-sticker="'+esc(file.id)+'"></div>',"sticker-preview");
    BeChatStickers.mount();
    return;
  }
  if (!save && isPicture(file)) {
    const img=button?.querySelector("img[data-photo]");
    return BeChatPhotoViewer.open({
      name:file.name, filename:file.name,
      source:img?.complete && img.naturalWidth ? img.src : attachmentPreviewUrl(file.id),
    });
  }
  if (!save && (playableType(file) || previewType(file))) return openFilePreview(file, button);
  const src=isPicture(file) && await thumbnails.get(file.id);
  const cached=src && await fetch(src).then(res=>res.ok?res.blob():null).catch(()=>null);
  downloadBlob(cached || await attachmentBlob(file), file.name);
}

function openContactPhoto(chat) {
  const path=scopedPath("/api/avatar/"+encodeURIComponent(chat.id)+"?size=large",chat);
  const photo=photos.get(chat.id);
  return BeChatPhotoViewer.open({
    name:chat.name, filename:chat.name.replace(/[\\/:*?"<>|]/g,"-")+".jpg",
    source:photo?.digest===chat.avatarVersion ? photo.src : "",
    async full(signal) {
      const response=await fetch(path,{headers:{Authorization:"Bearer "+token},signal});
      if(!response.ok)return null;
      return {blob:await response.blob(),large:response.headers.get("X-BeChat-Avatar")==="large"};
    },
  });
}
async function send() {
  if (sending || !editable() || !c() || $("#draft")?.dataset.key!==draftKey()) return;
  const x = c(),
    raw = draftBag()[active] || "",
    txt = raw.trim(),
    f = attachment,
    q = reply,
    isNote = note;
  if (!txt && !f) return;
  if (x.channel === "SMS" && !isNote && f)
    throw Error("Для SMS доступен только текст");

  sending = true;
  $("#draft").contentEditable = "false";
  const trimStart=raw.length-raw.trimStart().length;
  const formats=BeChatText.formats(txt,(formatDrafts.get(draftKey())||[]).map(r=>({...r,
    start:Math.max(0,r.start-trimStart),end:Math.min(txt.length,r.end-trimStart)})),isNote?"Telegram":x.channel);
  if (f && !f.card && !fileIdentities.has(f)) fileIdentities.set(f,sid());
  const fingerprint = JSON.stringify([
    txt,
    formats,
    fileIdentities.get(f),
    f?.card, f?.beChatKind,
    q,
    isNote,
    x.channel === "SMS" ? smsSchedule[active] : null,
  ]);
  const key=draftKey(), session=token;
  let attempt = attempts[key];
  if (attempt?.fingerprint !== fingerprint)
    attempt = attempts[key] = { id: sid(), fingerprint };
  if(!isNote)prepareSound(x.channel);
  const msg = {
    id: attempt.id,
    side: isNote ? "note" : "out",
    text: txt,
    formats,
    ...replyFields(q),
    at: new Date().toISOString(),
    status: "sending",
    ...(x.channel === "SMS" && !isNote
      ? {
          status: "queued",
          sms: BeChatSms.measure(q ? "❝ " + q.text + "\n\n" + txt : txt),
          smsAt: smsSchedule[active] || undefined,
        }
      : {}),
  };
  pendingSend={chatId:x.id,message:{...msg,author:profile.name,authorId:profile.crmUserId}};
  if(active===x.id && !feedbackOpen && !aroundMessage)render();
  try {
    if(f?.card) msg.card=f.card;
    else if (f) {
      if (!attempt.upload) {
        const r = await fetch("/api/files", {
          method: "POST",
          headers: {
            Authorization: "Bearer " + token,
            "X-Filename": encodeURIComponent(f.name),
            "Content-Type": "application/octet-stream",
          },
          body: f,
          signal: AbortSignal.timeout(120000),
        });
        const j = await r.json();
        if (!r.ok) throw Error(j.error);
        if (!j.id) throw Error("Сервер не подтвердил загрузку файла.");
        attempt.upload = f.beChatKind ? {...j,kind:f.beChatKind} : j;
      }
      msg.file = attempt.upload;
    }
    {
      if (session!==token) return;
      const result=await api("chats/" + encodeURIComponent(x.id) + "/messages", "POST", msg,x);
      if (session!==token) return;
      if (result?.id!==msg.id) throw Error("Сервер не подтвердил сообщение. Проверьте историю.");
      const chat=state.chats.find(row=>row.id===x.id);
      if (chat && !chat.hasLater && result.status!=="removed") {
        chat.messages=chat.messages.filter(message=>message.id!==result.id);
        chat.messages.push(result);
      }
      pendingSend=undefined;
      if(!isNote && active===x.id && ["sent","delivered","read"].includes(result.status))
        playSent(x.channel,result.id);
    }
    // The POST has completed. A failed history fetch must not offer a new send.
    if (!isNote && x.channel==="SMS" && smsSchedule[x.id]===msg.smsAt) delete smsSchedule[x.id];
    const saved=modeDrafts[key];
    if (saved?.attachment===f && saved?.reply===q) delete modeDrafts[key];
    delete attempts[key];
    if ((draftBag(isNote)[x.id]||"").trim()===txt) {
      delete draftBag(isNote)[x.id];
      formatDrafts.delete(x.id+"|"+String(isNote));
    }
    if (active === x.id && note === isNote && attachment===f && reply===q) {
      attachment = null;
      reply = null;
    }
    if(!feedbackOpen)render(active===x.id && !aroundMessage);
    if (session===token && draftKey()===key && !feedbackOpen && !activeModal) $("#draft")?.focus();
  } finally {
    sending = false;
    if (pendingSend?.message.id===msg.id) {
      pendingSend=undefined;
      if (session===token && active===x.id && !feedbackOpen)render(false);
    }
    if ($("#draft")) $("#draft").contentEditable = "plaintext-only";
  }
}
let feedbackOpen=false, feedbackSequence=0, feedbackAttempt=null;
async function showFeedback(kind="") {
  feedbackOpen=true;
  clearTimeout(presenceTimer);
  const sequence=++feedbackSequence;
  BeChatAttachments.close();
  BeChatMedia.cancel();
  BeChatVoice.stop();
  document.body.classList.add("chat-open");
  document.querySelector(".pinbar")?.remove();
  document.querySelector(".threadsearch")?.remove();
  $("#details").className="details closed";
  renderList();
  $("#chathead").innerHTML=btn("feedback-back","back","Вернуться к переписке","icon feedback-back")+
    '<span class="idbutton"><span class="avatar feedback-avatar"><img src="/bechat-mark.svg" alt=""></span><span><strong>Обратная связь BeChat</strong><span class="chantext">Бот</span></span></span>';
  const el=$("#thread");
  paintThread(el,"feedback",'<p class="quickempty loading-label" role="status">Загружаем историю…</p>');
  $("#composer").innerHTML="";
  let overview;
  try {
    overview=await api("feedback");
  } catch {
    if (!feedbackOpen || sequence!==feedbackSequence) return;
    paintThread(el,"feedback",'<p class="quickempty" role="status">Не удалось загрузить историю обращений.</p>');
    $("#composer").innerHTML='<div class="feedback-composer">'+
      modalBtn("feedback-retry","down","Загрузить историю снова")+'</div>';
    $("#composer [data-act=feedback-retry]").onclick=()=>guarded(()=>showFeedback(kind));
    return;
  }
  if(!feedbackOpen || sequence!==feedbackSequence)return;
  const {items, available}=overview;
  const history=items.map(item=>'<div class="feedback-out"><span>'+esc(item.body)+'</span><small>'+
    (item.kind==="bug"?"Ошибка":"Идея")+' · '+esc(time(item.at))+' · '+(item.delivered?"Доставлено":available===false?"Ожидает подключения канала":"В очереди")+
    (item.leadName?' · '+esc(item.leadName):"")+'</small></div>').join("");
  const actions='<div class="feedback-actions">'+modalBtn("feedback-bug","chat","Сообщить об ошибке")+modalBtn("feedback-idea","plus","Предложить идею")+'</div>';
  const composer=kind?form("feedback-"+kind,'<label class="formfield"><span>'+(kind==="bug"?"Что произошло?":"Что можно улучшить?")+'</span><textarea name="body" required maxlength="2200" rows="2" placeholder="Напишите сообщение…"></textarea></label>','Отправить'):"";
  const intro=available===false ? "Отправка обращений временно недоступна." :
    "Выберите, что хотите отправить команде BeChat.";
  paintThread(el,"feedback",'<div class="feedback-dialog"><div class="feedback-in">'+intro+'</div>'+history+'</div>');
  $("#composer").innerHTML=available===false ? "" : '<div class="feedback-composer">'+actions+composer+'</div>';
  el.scrollTop=el.scrollHeight;
}
async function handle(act, trigger) {
  if (act === "retry-history") {
    $("#query").focus();
    clearTimeout(renderList.timer);
    if (await refresh() !== false) render(false);
    return;
  }
  if (act === "retry-match") {
    $("#threadq").focus();
    return findMatch(Number(trigger.dataset.index));
  }
  if (act === "ai-draft") {
    const chat = c(), id = active;
    const input = $("#draft"), button = $("#composer .ai-draft");
    if (!input || !button || !chat || !editable() || note || !profile.aiDrafts || button.disabled) return;
    const original = draftValue(input);
    const status = document.createElement("span");
    status.className = "draft-thinking";
    status.setAttribute("role", "status");
    status.textContent = "Думаю";
    button.before(status);
    button.disabled = true;
    const changed = () => { status.remove(); button.disabled = false; };
    input.addEventListener("input", changed, {once:true});
    const current = () => status.isConnected && input === $("#draft") && active === id && !note && editable();
    try {
      const result = await api("chats/"+encodeURIComponent(id)+"/draft-suggestion","POST",{},chat);
      if (!current() || draftValue(input) !== original) return;
      const text = original ? original+"\n"+result.text : result.text;
      if (text.length > 4000) return toast("Черновик не помещается в сообщение. Сократите текст и повторите.");
      const focus = document.activeElement;
      const restoreFocus = focus === button || focus === input || focus === document.body;
      syncDraft(input,text,restoreFocus ? {start:text.length,end:text.length} : null,true);
      if (restoreFocus) input.focus({preventScroll:true});
    } catch (error) {
      if (current()) toast(error.message);
    } finally {
      input.removeEventListener("input", changed);
      if (status.isConnected) changed();
    }
    return;
  }
  if(act==="broadcast")return openBroadcast();
  if(act==="feedback")return showFeedback();
  if(act==="feedback-back"){feedbackOpen=false;document.body.classList.remove("chat-open");render();return;}
  if(act==="feedback-bug"||act==="feedback-idea")return showFeedback(act.slice(9));
  if(act==="to-deal") {
    const url=new URL(location.href);
    for (const key of ["mode","phone","account","channel"]) url.searchParams.delete(key);
    location.replace(url.href);
    return;
  }
  if(act==="avatar" && c()?.avatarVersion) return openContactPhoto(c());
  if(act==="latest") {
    aroundMessage="";
    historyLimit=initialHistorySize;
    await refresh();
    render();
    return;
  }
  if (act === "earlier") {
    if(loadingEarlier)return;
    loadingEarlier=true;
    const id=active, el=$("#thread");
    try {
      const page=previousPage;
      if(page?.id===id && historyLimit===initialHistorySize && !aroundMessage && page.chat &&
         page.scope===workspaceScope && page.revision===knownRevision && page.chat.currentDeal===c().currentDeal) {
        const {messages,hasEarlier}=page.chat;
        Object.assign(c(),{messages,hasEarlier});
        historyLimit=300;
        previousPage=undefined;
      } else {
        const pageRequest=historyLimit>=2000
          ? {id,around:c().messages[0].id,limit:initialHistorySize}
          : {id,around:aroundMessage,limit:Math.min(2000,historyLimit+200)};
        if (await refresh(pageRequest)===false) return;
      }
      if(active!==id || feedbackOpen)return;
      const retry=el.querySelector('[data-act="earlier"][data-retry]');
      if (retry) threadItems.delete(retry);
      const height=el.scrollHeight, top=el.scrollTop;
      render(false);
      el.scrollTop=top+el.scrollHeight-height;
    } finally {loadingEarlier=false;}
    return;
  }
  if (act === "close") {
    if (activeModal !== "login") closeModal();
    return;
  }
  if (["inbox", "archive", "pinned"].includes(act)) {
    feedbackOpen=false;
    folder = act;
    tab = "all";
    query = "";
    $("#query").value = "";
    document.body.classList.remove("chat-open");
    render();
    return;
  }
  if (act === "archive-refresh") {
    if (!archiveRefreshFailed || archiveRefreshSession!==token || trigger.disabled) return;
    trigger.disabled=true;
    try {
      if (await refresh()!==false) {
        render(false);
        if (!document.activeElement || document.activeElement===document.body || document.activeElement===trigger) {
          const fallback=trigger.closest(".inbox") ? $("#chatlist") : $("#thread");
          fallback?.focus({preventScroll:true});
        }
      }
    } finally { trigger.disabled=false; }
    return;
  }
  if (act === "back") {
    document.body.classList.remove("chat-open");
    ($("#chatlist .chatrow.sel") || $("#chatlist")).focus();
    return;
  }
  if (act === "sms-settings") return openSmsCenter();
  if (act === "sms-time") return openSmsScheduler();
  if (act === "channels") {
    const chans = chatChannels();
    modal(
      "Каналы связи",
      chans
        .map(
          (n) =>
            `<div class="modalrow"><span class="chantext">${icon(chIcon(n))}${esc(n)}</span><small>${"Настроен"}</small></div>`,
        )
        .join("") +
        actionRow(
          "accounts",
          "Мои мессенджеры",
          "Подключение аккаунтов сотрудника",
          "network",
        ) +
        `<div class="modalrow"><b>amoCRM</b><small>${crm ? "Настроена" : "Требуется настройка"}</small></div>` +
        "",
    );
    return;
  }
  if (act === "settings") return showSettings("accounts");
  if (act === "themes") return showSettings("themes");
  if (act === "logout") {
    await api("logout", "POST", {});
    clearIdentity();
    nativeApp()?.postMessage({ type: "logout" });
    showAmoLogin();
    return;
  }
  if (act === "templates") {
    templateMenu();
    return;
  }
  if (act === "newtemplate") {
    templateForm("");
    return;
  }
  if (act === "contact-sms") {
    const x = c();
    if (!x || !editable() || !chatChannels().includes("SMS")) return;
    await handle("new");
    const f = $("#modalbody form");
    f.elements.name.value = x.name;
    f.elements.peer.value = x.phone || x.peer;
    f.querySelector("bechat-channel-picker").choose(
      chatChannels().indexOf("SMS"),
    );
    f.elements.peer.focus();
    return;
  }
  if (act === "new") {
    if (dealMode) {
      $("#chatlist")?.querySelector(".deal-start")?.focus();
      return;
    }
    const channels = chatChannels();
    if (!editable()) throw Error("Требуются права менеджера");
    if (!channels.length) return openPersonalAccounts();
    modal(
      "Новый диалог",
      form(
        "new",
        field("Имя контакта (необязательно)", "name", "", "text") +
          channelSelector(channels) +
          field("Аккаунт или телефон", "peer", "", "text", true) +
          '<p id="recipient-hint" class="minor"></p>',
        "Создать диалог",
      ),
    );
    const f = $("#modalbody form"),
      picker = f.elements.channel;
    function labelRecipient() {
      const ch = channels[Number(picker.value)],
        sms = ch === "SMS";
      f.elements.name.required = false;
      f.elements.peer.type = "tel";
      f.elements.peer.autocomplete = "tel";
      f.elements.peer.placeholder = "+7 999 123-45-67";
      f.elements.peer.closest("label").querySelector("span").textContent = "Номер телефона";
      $("#recipient-hint").textContent = sms ? "Сообщение уйдёт с общего номера или имени организации." :
        ch === "ВКонтакте" ? "Поиск среди контактов ВКонтакте с доступным номером." : "Найдём собеседника в " + ch + " по номеру с кодом страны.";
    }
    picker.addEventListener("change", labelRecipient);
    labelRecipient();
    return;
  }
  if (!c()) return;
  const x = c();
  if (act === "jump") {
    const target = [...document.querySelectorAll("[data-mid]")].find(
      (el) => el.dataset.mid === x.pinMessage,
    );
    target?.scrollIntoView({
      block: "center",
      behavior: motion ? "smooth" : "auto",
    });
    target?.classList.add("flash");
    setTimeout(() => target?.classList.remove("flash"), 1000);
    return;
  }
  if (act === "media") {
    trigger?.focus({ preventScroll: true });
    return showGallery();
  }
  if (act === "pinmessage") {
    modal(
      "Закрепить сообщение",
      x.messages
        .filter((m) => m.side !== "note")
        .slice(-25)
        .reverse()
        .map(
          (m) =>
            `<button class="modalbtn" data-pin="${esc(m.id)}">${icon("pin")}${esc(m.text || m.file?.name)}</button>`,
        )
        .join("") +
        (x.pinMessage
          ? '<button class="modalbtn" data-pin="none">Снять закрепление</button>'
          : ""),
    );
    return;
  }
  if (act === "info" || act === "detailsclose") {
    detailsOpen = act === "info" ? !detailsOpen : false;
    renderDetails();
    paintPhotos();
    return;
  }
  if (act === "message" || act === "note") {
    BeChatAttachments.close();
    BeChatMedia.cancel();
    selectDraft(active,act==="note");
    renderCompose();
    $("#draft").focus();
    return;
  }
  if (act === "attach") {
    BeChatAttachments.toggle();
    return;
  }
  if (act === "clearattach") {
    attachment = null;
    reply = null;
    renderCompose();
    return;
  }
  if (act === "send") {
    await send();
    return;
  }
  if (act === "emoji") return BeChatMedia.picker();
  if (act === "find") {
    const existing = document.querySelector(".threadsearch");
    if (existing) {
      existing.remove();
      searchTerm = null;
      searchSequence++;
      matchId="";matchedCount=0;
      render(false);
      return;
    }
    $("#chathead").insertAdjacentHTML(
      "afterend",
      `<div class="search threadsearch" role="search">${icon("search")}<input class="inlineinput" id="threadq" aria-label="Поиск по сообщениям" placeholder="Найти в переписке" maxlength="200"><span class="resultsinfo" role="status"></span><button class="icon" data-search-step="-1" aria-label="К более новому совпадению" disabled>${icon("up")}</button><button class="icon" data-search-step="1" aria-label="К более раннему совпадению" disabled>${icon("down")}</button>${btn("find", "close", "Закрыть поиск")}</div>`,
    );
    $("#threadq").focus();
    return;
  }
  if (act === "more") {
    modal(
      "Действия с диалогом",
      editable()
        ? modalBtn("pinchat", "pin", x.pinned ? "Открепить" : "Закрепить") +
            modalBtn(
              "answer",
              "mail",
              x.unanswered ? "Отметить отвеченным" : "Вернуть в «Без ответа»",
            ) +
            modalBtn(
              "archivechat",
              "archive",
              x.archived ? "Вернуть из архива" : "Переместить в архив",
            ) +
            (x.channel === "WhatsApp"
              ? modalBtn(
                  "wabapreset",
                  "templates",
                  "Одобренный шаблон WhatsApp",
                )
              : "")
        : modalBtn("find", "search", "Поиск"),
    );
    return;
  }
  if (act === "archivechat") {
    if (!editable()) throw Error("Требуются права менеджера");
    const id = x.id, session = token, archived = !x.archived;
    const action = trigger;
    action.disabled=true;
    try {
      await api("chats/"+encodeURIComponent(id),"PATCH",{archived},x);
      if (token!==session) return;
      const updated=state.chats.find(chat=>chat.id===id);
      if (updated) updated.archived=archived;
      if (active===id && action.isConnected && action.closest("#modal")?.open) closeModal();
      archiveRefreshSession=session;
      render(false);
      if (await refresh()!==false) render(false);
    } finally { action.disabled=false; }
    return;
  }
  if (["pinchat", "answer"].includes(act)) {
    const ops = {
      pinchat: { pinned: !x.pinned },
      answer: { unanswered: x.unanswered ? 0 : 1 },
    };
    await patch(ops[act]);
    closeModal();
    return;
  }
  if (act === "reply") {
    modal(
      "Ответить на сообщение",
      x.messages
        .filter((m) => m.side !== "note")
        .slice(-20)
        .reverse()
        .map(
          (m) =>
            `<button class="modalbtn" data-quote="${esc(m.id)}">${icon("reply")}<span>${esc(m.text || m.file?.name)}</span></button>`,
        )
        .join(""),
    );
    return;
  }
  if (act === "tags") {
    trigger?.focus({preventScroll:true});
    modal(
      "Теги контакта",
      form(
        "tags",
        field("Теги через запятую", "tags", (x.tags || []).join(", ")),
      ),
      "tags",
    );
    return;
  }
  if (act === "task") {
    modal(
      "Новая задача",
      form(
        "task",
        field("Что нужно сделать", "text", "", "text", true),
        "Добавить",
      ),
    );
    return;
  }
  if (act === "wabapreset") {
    const session=token;
    const names = await api("wa-templates");
    if (session!==token || active!==x.id || !editable() || !$("#modal").open) return;
    if (!names.length) throw Error("На сервере нет одобренных шаблонов");
    modal(
      "Одобренные шаблоны",
      names
        .map(
          (t) =>
            `<button class="modalbtn" data-wa="${esc(t.name)}" data-wa-chat="${esc(x.id)}">${icon("templates")}${esc(t.name)}</button>`,
        )
        .join(""),
    );
    return;
  }
}
async function submit(action, fd) {
  const get = (k) => String(fd.get(k) || "").trim(),
    x = c();
  if(action==="broadcast")return startBroadcast(fd);
  if(action==="draft-link"){
    const url=BeChatText.link(get("url"));
    if(!url)throw Error("Укажите адрес сайта с HTTP или HTTPS");
    closeModal();
    return applyDraftFormat("link",url);
  }
  if(action==="feedback-bug"||action==="feedback-idea"){
    const body=get("body");
    if(!body)throw Error("Напишите сообщение");
    const kind=action.slice(9);
    const scope=scopedPath("/api/feedback"), session=token;
    if (feedbackAttempt?.kind!==kind || feedbackAttempt.body!==body || feedbackAttempt.scope!==scope)
      feedbackAttempt={id:sid(),kind,body,scope};
    const attempt=feedbackAttempt;
    await api("feedback","POST",{id:attempt.id,kind,body});
    if (session!==token) return;
    if (feedbackAttempt===attempt) feedbackAttempt=null;
    if (feedbackOpen) return showFeedback();
  }
  if (!editable()) throw Error("Требуются права менеджера");
  if (action === "new") {
    const channel = chatChannels()[Number(fd.get("channel"))];
    const chat = {
      id: sid(),
      name: get("name"),
      peer: get("peer"),
      channel,
      unanswered: 0,
      messages: [],
      tags: [],
      tasks: [],
      owner: profile.name,
      stage: 0,
    };
    if (channel === "SMS") {
      chat.peer = BeChatSms.normalize(chat.peer);
      chat.name = chat.name || chat.peer;
      chat.smsNumber = chat.peer;
    }
    chat.peer = BeChatSms.normalize(chat.peer);
    chat.name ||= chat.peer;
    {
      const v = await api("chats", "POST", {
        ...chat,
        lookup:"phone",
        entity: ctx.get("entity"),
        entityId: ctx.get("entityId"),
      });
      chat.id = v.id;
      await refresh();
    }
    closeModal();
    folder = "inbox";
    tab = "all";
    query = "";
    $("#query").value = "";
    openChat(chat.id);
    return;
  }
  if (action === "template") {
    const t = {
      id: get("id") || sid(),
      title: get("title"),
      text: get("text"),
    };
    if (!t.title || !t.text) throw Error("Заполните название и текст");
    {
      await api("templates", "POST", t);
      await refresh();
    }
    templateMenu();
    return;
  }
  if (!x) return;
  if (action === "tags") {
    const editor = $("#modalbody form[data-form='tags']");
    await patch({
      tags: [
        ...new Set(
          get("tags")
            .split(",")
            .map((t) => t.trim())
            .filter(Boolean),
        ),
      ],
    });
    if (active !== x.id || activeModal !== "tags" || !$("#modal").open || !editor?.isConnected) return;
    closeModal();
    $("#details [data-act='tags']")?.focus({preventScroll:true});
    return;
  }
  if (action === "task") {
    if (!get("text")) throw Error("Введите задачу");
    {
      await api("chats/" + encodeURIComponent(active) + "/tasks", "POST", {
        text: get("text"),
      });
      await refresh();
      render();
    }
  }
  closeModal();
}
async function guarded(fn) {
  busy++;
  try {
    await fn();
  } catch (e) {
    toast(e.message);
  } finally {
    busy--;
  }
}
document.addEventListener("click", (e) =>
  guarded(async () => {
    const target = e.target.closest("button");
    if (!target) return;
    if (!token && !target.closest("#modal")) {showAmoLogin(); if(embeddedCRM) await beginSignIn(); return;}
    const a = target.dataset;
    if(a.section) return showSettings(a.section);
    if(a.chooseTheme) {
      chooseTheme(a.chooseTheme);
      return;
    }
    if (a.copyLink) return copyMessageLink(target);
    if (a.style) {
      if(a.style==="link") {
        modal("Гиперссылка",form("draft-link",field("Адрес сайта","url","","text",true),"Вставить ссылку"),"draft-link");
      } else applyDraftFormat(a.style);
      return;
    }
    if (a.searchStep) return stepMatch(Number(a.searchStep));
    if (a.gallery) {
      const [kind,page]=a.gallery.split(":");
      return showGallery(kind,Number(page));
    }
    if (a.source) { closeModal(); return jumpToMessage(a.source); }
    if (a.scope && a.scope!==workspaceScope) {
      const old=workspaceScope;
      workspaceScope=a.scope;
      aroundMessage="";
      feedbackOpen=false;
      document.querySelector(".threadsearch")?.remove();
      searchTerm=null;searchSequence++;matchId="";matchedCount=0;
      try { await refresh();openChat(active); }
      catch(error){ workspaceScope=old;throw error; }
      return;
    }
    if (a.senders) {
      const choices=a.senders.split(",").map(value=>{
        const [option,index]=value.split(":").map(Number);
        const account=state.options[option],recipient=account?.recipients[index];
        return recipient ? `<button class="modalbtn" data-option="${option}" data-recipient="${index}">${channelBadge(account.channel)}<span>${esc(account.label || account.channel)}</span></button>` : "";
      });
      modal("Аккаунт отправителя",choices.join(""));
      return;
    }
    if (phoneMode && a.sender) return openPhoneChat(a.sender);
    if (phoneMode && a.act === "phone-retry") return openPhoneChat(phonePanel.account);
    if (phoneMode && a.act === "phone-choose") return openPhoneChat("");
    if (a.option !== undefined) {
      if (profile.role === "Наблюдатель" || target.disabled) return;
      const option = state.options?.[Number(a.option)];
      const recipient = option?.recipients[Number(a.recipient)];
      if (!recipient) return;
      target.disabled = true;
      try {
        const { id } = await api("chats", "POST", {accountId:option.id,channel:option.channel,peer:recipient.address});
        await refresh();
        closeModal();
        openChat(id);
      } finally { target.disabled = false; }
      return;
    }
    if (a.act) return handle(a.act, target);
    if (a.chat) return openChat(a.chat);
    if (a.tab) {
      tab = a.tab;
      renderList();
      return;
    }
    if (a.pin) {
      await patch({ pinMessage: a.pin === "none" ? "" : a.pin });
      closeModal();
      return;
    }
    if(a.download){
      if(target.disabled)return;
      target.disabled=true;
      target.setAttribute("aria-busy","true");
      try {await activateAttachment(a.download,target,true);}
      finally {target.disabled=false;target.removeAttribute("aria-busy");}
      return;
    }
    if(a.file)return activateAttachment(a.file,target);
    if (a.edit) return templateForm(a.edit);
    if (a.template && c() && editable()) {
      const t = state.templates.find((t) => t.id === a.template);
      const input = $("#draft");
      if (!input || input.dataset.key !== a.draftKey || draftKey() !== a.draftKey || sending)
        return toast("Редактор изменился. Откройте шаблоны заново.");
      if (!t) return toast("Шаблон больше недоступен.");
      const text = t.text.replaceAll("{имя}", () => c().name.split(" ")[0]).replace(/\r\n?/g, "\n");
      const current = draftValue(input);
      const addition = current && !current.endsWith("\n") ? "\n" + text : text;
      if (current.length + addition.length > 4000)
        return toast("Шаблон не помещается. Сократите текст или выберите другой шаблон.");
      closeModal();
      input.focus();
      setDraftSelection(input, current.length);
      // One native undo step. Escaped text keeps line breaks in draft.textContent.
      if (!document.execCommand("insertHTML", false, esc(addition)))
        toast("Не удалось вставить шаблон. Черновик сохранён.");
      return;
    }
    if (a.wa) {
      if (target.disabled || !$("#modal").open || a.waChat!==active || !editable() || c()?.channel!=="WhatsApp") return;
      const chat=c(), session=token;
      target.disabled=true;
      a.waId ||= sid();
      try {
        const result=await api("chats/" + encodeURIComponent(chat.id) + "/messages", "POST", {
          id:a.waId, side:"out", text:a.wa, template:a.wa,
        },chat);
        if (session!==token) return;
        if (result?.id!==a.waId) throw Error("Проверьте отправку шаблона в истории.");
        if (target.isConnected) closeModal();
      } finally {
        target.disabled=false;
      }
      await refresh();
      render();
      return;
    }
    if (a.emoji) {
      draftBag()[active] = (draftBag()[active] || "") + a.emoji;
      closeModal();
      renderCompose();
      $("#draft").focus();
      return;
    }
    if (a.quote) {
      const m = c()?.messages.find((m) => m.id === a.quote);
      if (!m || m.side === "note") return;
      reply = replyDraft(m);
      closeModal();
      renderCompose();
      $("#draft").focus();
    }
  }),
);
document.addEventListener("submit", (e) => {
  if (!e.target.dataset.form) return;
  e.preventDefault();
  const el = e.target,
    button = el.querySelector("[type=submit]");
  if (button.disabled) return;
  button.disabled = true;
  guarded(async () => {
    try {
      await submit(el.dataset.form, new FormData(el));
    } finally {
      button.disabled = false;
    }
  });
});
document.addEventListener("input", (e) => {
  if (e.target.id === "draft") {
    const value=draftValue(e.target), selection=draftSelection(e.target);
    const composing=e.isComposing;
    syncDraft(e.target,composing?value:value.slice(0,4000).replace(/[\uD800-\uDBFF]$/,""),selection,!composing);
  }
  if (e.target.id === "query") {
    query = e.target.value;
    historySearchFailed = false;
    refreshGeneration++;
    renderList(); paintPhotos();
    clearTimeout(renderList.timer);
    renderList.timer=setTimeout(()=>guarded(async()=>{await refresh();render(false);}),250);
  }
  if (e.target.id === "threadq") {
    searchTerm = e.target.value;
    $(".threadsearch .resultsinfo").textContent = "";
    for (const arrow of document.querySelectorAll("[data-search-step]")) arrow.disabled = true;
    matchId="";
    matchedCount=0;
    searchSequence++;
    clearTimeout(findMatch.timer);
    findMatch.timer=setTimeout(()=>guarded(()=>findMatch()),200);
  }
});
document.addEventListener("change", (e) =>
  guarded(async () => {
    if (e.target.id === "fileinput") {
      const f = e.target.files[0];
      e.target.value = "";
      if (!f || e.target.dataset.chat!==active || e.target.dataset.mode!==String(note)) return;
      const purpose=e.target.dataset.purpose, name=f.name.toLowerCase();
      f.beChatKind=purpose==="media" && /\.(jpe?g|png|webp)$/.test(name)?"photo":
        purpose==="media" && /\.(mp4|mov|webm)$/.test(name)?"video":
        purpose==="music" && /\.(mp3|ogg|m4a|wav)$/.test(name)?"music":undefined;
      if (f.size > 8 * 1024 * 1024)
        throw Error("Максимальный размер файла — 8 МБ");
      attachment = f;
      renderCompose();
    }
    if (e.target.id === "motion") {
      motion = e.target.checked;
      localStorage.setItem("bechat-motion", motion ? "on" : "off");
      syncMotion();
    }
    if (e.target.dataset.task) {
      const id = e.target.dataset.task,
        done = e.target.checked;
      {
        await api("chats/" + encodeURIComponent(active) + "/tasks", "PATCH", {
          id,
          done,
        });
        await refresh();
        render(false);
      }
    }
  }),
);
document.addEventListener("keydown", (e) => {
  if (e.isComposing) return;
  if (e.target.id==="threadq" && ["Enter","ArrowUp","ArrowDown"].includes(e.key)) {
    e.preventDefault();
    guarded(()=>stepMatch(e.key==="ArrowUp" || e.shiftKey ? -1 : 1));
    return;
  }
  if (e.target.id === "draft" && e.key === "Enter" && !e.shiftKey) {
    e.preventDefault();
    guarded(send);
  }
  if (
    e.key === "/" &&
    !$("#modal").open &&
    !["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement.tagName) &&
    !document.activeElement.isContentEditable
  ) {
    e.preventDefault();
    $("#query").focus();
  }
});
const mainDialog = $("#modal");
let backdropPress = false;
function onBackdrop(event) {
  if (event.target !== mainDialog) return false;
  const rect = mainDialog.getBoundingClientRect();
  return event.clientX < rect.left || event.clientX >= rect.right ||
    event.clientY < rect.top || event.clientY >= rect.bottom;
}
mainDialog.addEventListener("pointerdown", event => {
  backdropPress = event.button === 0 && onBackdrop(event);
});
mainDialog.addEventListener("click", event => {
  if (activeModal !== "login" && backdropPress && event.button === 0 && onBackdrop(event))
    closeModal();
  backdropPress = false;
});
mainDialog.addEventListener("close",()=>{
  backdropPress = false;
  if(!$("#modal").open){activeModal="";++pairingVersion;clearTimeout(pairingTimer);clearTimeout(pollRefreshTimer);}
});
$("#modal").addEventListener("cancel", (e) => {
  if (activeModal === "login") e.preventDefault();
});
document.addEventListener("dblclick", (e) => {
  const id = e.target.closest("[data-mid]")?.dataset.mid;
  if (!id || !editable()) return;
  const m = c().messages.find((z) => z.id === id);
  if (!m || m.side === "note") return;
  reply = replyDraft(m);
  renderCompose();
  $("#draft")?.focus();
});
async function boot() {
  await bootIdentity();
  const pause = ms => new Promise(done=>setTimeout(done,ms));
  while (true) {
    if (!token || !profile.crmUserId || document.hidden) {await pause(400); continue;}
    try {
      const before = knownRevision;
      const update = await api("changes?since="+encodeURIComponent(before));
      if (!token || document.hidden) continue;
      while (busy || sending) await pause(120);
      const el=$("#thread"), bottom=el.scrollHeight-el.clientHeight-el.scrollTop<35;
      const old = JSON.stringify(state);
      await refresh();
      if(!feedbackOpen && old!==JSON.stringify(state)){
        render(bottom);
      }
      if (update.revision!==before) await pause(180);
    } catch {await pause(1200);}
  }
}
boot();

window.addEventListener("message",event=>{
  if (!embeddedCRM || dealFeedMode || event.source!==parent || event.origin!==window.BECHAT_CONFIG?.crmOrigin ||
      event.data?.type!=="bechat:panel:settings" || !token || !profile.crmUserId) return;
  guarded(()=>handle("settings"));
});
