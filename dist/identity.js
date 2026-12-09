"use strict";
const embeddedCRM =
  window.parent !== window &&
  new URLSearchParams(location.search).get("embed") === "1";
const nativeApp = () => window.webkit?.messageHandlers?.bechatIdentity;
let widgetAttempt = null, widgetRetries = 0, fallback = null;
function pendingIdentity() {
  if ($("#modal").open && activeModal==="login") $("#modal").close();
  activeModal="";
  document.body.classList.add("bechat-auth-pending");
}
function loginProblem(message) {
  if (typeof dealFeedMode!=="undefined" && dealFeedMode) {
    document.body.classList.remove("bechat-auth-pending");
    finishBrandLoading();
    const panel=document.getElementById("deal-conversations");
    if($("#modal").open) $("#modal").close();
    panel.innerHTML='<p>Ожидаем подтверждение от amoCRM.</p><footer><button type="button" data-feed="open">Открыть BeChat</button></footer>';
    return;
  }
  if (document.getElementById("bechat-loading")) {
    void finishBrandLoading().then(()=>{if(!token && !widgetAttempt)loginProblem(message);});
    return;
  }
  document.body.classList.remove("bechat-auth-pending");
  if (!document.querySelector("#auth-status") || !document.querySelector("#modal")?.open) showAmoLogin(message);
  else authStatus(message);
  const button=document.getElementById("amo-signin");
  if (embeddedCRM && button) {
    button.hidden=false;
    button.textContent="Войти в отдельном окне amoCRM";
    button.onclick=()=>guarded(openCrmWindow);
  }
}
function widgetFailure(message) {
  if (widgetRetries++ < 1) { setTimeout(()=>{if(!token && !widgetAttempt) beginSignIn().catch(()=>loginProblem(message));},450); }
  else loginProblem(message);
}
async function openCrmWindow() {
  const child=window.open("about:blank","_blank","popup,width=760,height=740");
  if (!child) return loginProblem("Разрешите всплывающее окно для входа через amoCRM.");
  fallback?.child.close();
  const proof=await makeProof();
  const attempt={...proof,child};
  fallback=attempt;
  const target=new URL("/auth/start",location.origin);
  target.search=new URLSearchParams({client:"embed",challenge:proof.challenge,nonce:proof.nonce});
  child.location.replace(target.href);
  authStatus("Завершите вход в открывшемся окне amoCRM.");
  const deadline=Date.now()+600000;
  try {
    while (fallback===attempt && !token && Date.now()<deadline) {
      await new Promise(resolve=>setTimeout(resolve,1500));
      if (fallback!==attempt || token) return;
      let response;
      try {
        response=await fetch("/auth/popup-result",{
          method:"POST",signal:AbortSignal.timeout(8000),headers:{"Content-Type":"application/json"},
          body:JSON.stringify({nonce:proof.nonce,verifier:proof.verifier})
        });
      } catch {
        continue;
      }
      if(response.status===202 || response.status>=500)continue;
      const result=await response.json();
      if(!response.ok)throw Error(result.error||"Не удалось подтвердить вход.");
      await redeem(result.ticket,proof.verifier,"embed");
      child.close();
      return;
    }
    if (fallback===attempt && !token)loginProblem("Время подтверждения истекло. Откройте окно входа ещё раз.");
  } catch(error) {
    if (fallback===attempt)loginProblem(error.message);
  } finally {
    if (fallback===attempt)fallback=null;
  }
}

const enc64 = (bytes) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes)))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
async function makeProof() {
  const verifier = enc64(crypto.getRandomValues(new Uint8Array(32)));
  return {
    verifier,
    challenge: enc64(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)),
    ),
    nonce: enc64(crypto.getRandomValues(new Uint8Array(32))),
  };
}
function clearIdentity() {
  ++refreshGeneration;
  fallback?.child.close();
  fallback=null;
  pendingSend=undefined;
  recentThreads.clear();
  pendingThreads.clear();
  previousPage=undefined;
  clearTimeout(warmTimer);
  senderPhotos.clear();
  broadcast=null;
  feedbackOpen=false;
  feedbackAttempt=null;
  ++feedbackSequence;
  detailsOpen=false;
  note=false;
  document.body.classList.remove("chat-open");
  document.querySelector(".threadsearch")?.remove();
  ++searchSequence;
  clearTimeout(findMatch.timer);
  clearTimeout(renderList.timer);
  searchTerm=null;
  matchId=aroundMessage="";
  query="";
  $("#query").value="";
  folder="inbox";
  tab="all";
  workspaceScope="mine";
  galleryFiles.clear();
  manualUnread.clear();
  clearTimeout(presenceTimer);
  token = "";
  if(typeof thumbnails!=="undefined"){for(const p of thumbnails.values())p.then(src=>{if(src)URL.revokeObjectURL(src);}); thumbnails.clear();}
  if (typeof photos!=="undefined") clearAvatars();
  try {
    sessionStorage.removeItem("bechat-widget-session");
    sessionStorage.removeItem("bechat-session-v2");
  } catch {}
  state = { chats: [], templates: [] };
  active = "";
  if(profile.avatar)URL.revokeObjectURL(profile.avatar);
  Object.assign(profile, { crmUserId:"", avatar:"", name: "", role: "", founder: false });
  BeChatVoice.clear();
  if(dealFeedMode){publishedHistory="";timelineGeneration++;loadingHistory="";feedParent("history",{lead:feedParams.get("entityId"),items:[]});}
  for (const store of [drafts,noteDrafts,modeDrafts, attempts, smsSchedule])
    for (const k of Object.keys(store)) delete store[k];
  formatDrafts.clear();
  attachment = null;
  reply = null;
  closeFilePreview(false);
  BeChatPhotoViewer.close();
  render();
}
function showAmoLogin(message = "", retrySession) {
  if (typeof dealFeedMode!=="undefined" && dealFeedMode) return loginProblem(message);
  if (document.getElementById("bechat-loading")) {
    void finishBrandLoading().then(()=>{if(!widgetAttempt)showAmoLogin(message,retrySession);});
    return;
  }
  document.body.classList.remove("bechat-auth-pending");
  modal(
    "Вход в BeChat",
    '<div class="identity-form"><p>' +
      (retrySession ? "Не удалось подключиться к BeChat. Проверьте сеть и повторите." : "Войдите в рабочий аккаунт amoCRM.") +
      '</p><button class="primary" type="button" id="amo-signin">' +
      (retrySession ? "Повторить подключение" : "Войти через amoCRM") +
      '</button><p class="minor" id="auth-status" role="status">' +
      esc(message) +
      "</p></div>",
    "login",
  );
  const button = document.querySelector("#amo-signin");
  button.onclick = () => guarded(async () => {
    button.disabled = true;
    try {
      if (retrySession) await retrySession();
      else await beginSignIn();
    } finally {
      button.disabled = false;
    }
  });
}
function authStatus(msg) {
  const el = document.querySelector("#auth-status");
  if (el) el.textContent = msg;
}
async function acceptSession(value) {
  if (!/^[\w-]{43}$/.test(value || ""))
    throw Object.assign(Error("Не удалось подтвердить вход"), { http: 401 });
  token = value;
  try {
    await refresh();
    const expected=embeddedCRM && new URLSearchParams(location.search).get("crmUser");
    if(expected && String(profile.crmUserId)!==expected) {clearIdentity();throw Error("Выберите в amoCRM сотрудника, открывшего сделку.");}
  } catch (e) {
    if (token === value) token = "";
    throw e;
  }
  if (embeddedCRM) {try {sessionStorage.setItem("bechat-widget-session",value);} catch {}}
  document.body.classList.remove("bechat-auth-pending");
  if (!embeddedCRM && !nativeApp())
    try {
      sessionStorage.setItem("bechat-session-v2", token);
    } catch {}
  if (widgetAttempt) {
    clearTimeout(widgetAttempt.timer);
    widgetAttempt = null;
  }
  closeModal();
  render();
  if (phoneMode) await openPhoneChat();
  if(token!==value)return;
  finishBrandLoading();
  if (embeddedCRM && !dealFeedMode && ctx.get("open")==="settings") {
    if(token===value)await handle("settings");
  }
  widgetRetries=0;
  if(embeddedCRM) {
    parent.postMessage({type:"bechat:sso:active",uid:profile.crmUserId},window.BECHAT_CONFIG.crmOrigin);
    reportBeChatTheme();
  }
}
async function redeem(code, verifier, client) {
  if (client==="widget" && typeof code==="string" && code.startsWith("resume.")) {
    const challenge=enc64(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(verifier)));
    let cached;
    try {cached=sessionStorage.getItem("bechat-widget-session");} catch {}
    const resume=async(session)=>fetch("/auth/widget-resume",{signal:AbortSignal.timeout(15000),method:"POST",credentials:"include",headers:{
      "Content-Type":"application/json",...(session?{Authorization:"Bearer "+session}:{})
    },body:JSON.stringify({assertion:code,challenge})});
    let result=await resume(cached);
    if ([401,403].includes(result.status) && cached) result=await resume("");
    for (const delay of [200,500,1000,1600]) {
      if (result.ok || !embeddedCRM || ![401,409].includes(result.status)) break;
      await new Promise(resolve=>setTimeout(resolve,delay));
      result=await resume("");
    }
    if(!result.ok) throw Error("Для этого браузера требуется подтверждение сотрудника через amoCRM.");
    code=(await result.json()).ticket;
  }
  const response = await fetch("/auth/exchange", {
    signal:AbortSignal.timeout(15000),
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ticket: code, verifier, client }),
  });
  const result = await response.json();
  if (!response.ok) throw Error(result.error || "Не удалось подтвердить вход");
  if (embeddedCRM) await acceptSession(result.token);
  else await resumeSession(result.token);
}
async function beginSignIn() {
  const cfg = window.BECHAT_CONFIG;
  if (!cfg?.crmOrigin) {
    if(embeddedCRM)return loginProblem("Не настроен вход из amoCRM.");
    authStatus("Откройте BeChat по адресу сервера организации.");
    return;
  }
  if (embeddedCRM) {
    if (widgetAttempt) clearTimeout(widgetAttempt.timer);
    const proof = await makeProof();
    widgetAttempt = proof;
    proof.timer = setTimeout(() => {
      if (widgetAttempt === proof) {
        widgetAttempt = null;
        widgetFailure("amoCRM не ответила на запрос автоматического входа.");
      }
    }, 9000);
    authStatus("Подтверждаем вход через виджет amoCRM…");
    window.parent.postMessage(
      {
        type: "bechat:sso:ready",
        challenge: proof.challenge,
        nonce: proof.nonce,
      },
      cfg.crmOrigin,
    );
    return;
  }
  if (nativeApp()) {
    nativeApp().postMessage({ type: "login" });
    return;
  }
  const p = await makeProof();
  try {
    sessionStorage.setItem(
      "bechat-oauth",
      JSON.stringify({ verifier: p.verifier, nonce: p.nonce }),
    );
  } catch {
    authStatus("Разрешите хранение данных для этого сайта и повторите вход.");
    return;
  }
  const target = new URL("/auth/start", location.origin);
  target.search = new URLSearchParams({
    client: "web",
    challenge: p.challenge,
    nonce: p.nonce,
  });
  location.assign(target.href);
}
window.addEventListener("message", async e=>{
  if (!embeddedCRM || !token || e.source!==parent || e.origin!==window.BECHAT_CONFIG?.crmOrigin ||
      e.data?.type!=="bechat:sso:delegate" || !/^[\w-]{43}$/.test(e.data.nonce||"") ||
      !/^[\w-]{43}$/.test(e.data.challenge||"")) return;
  let ticket=null;
  try {
    const r=await fetch("/auth/widget-ticket",{method:"POST",headers:{"Content-Type":"application/json",Authorization:"Bearer "+token},
      body:JSON.stringify({uid:e.data.uid,challenge:e.data.challenge})});
    if(r.ok) ticket=(await r.json()).ticket;
  } finally {parent.postMessage({type:"bechat:sso:delegated",nonce:e.data.nonce,ticket},e.origin);}
});
window.addEventListener("message", (e) => {
  if (
    !embeddedCRM ||
    e.source !== window.parent ||
    e.origin !== window.BECHAT_CONFIG?.crmOrigin ||
    !widgetAttempt ||
    e.data?.type !== "bechat:sso:result" ||
    e.data.nonce !== widgetAttempt.nonce
  )
    return;
  const attempt = widgetAttempt;
  widgetAttempt = null;
  clearTimeout(attempt.timer);
  if (!e.data.ticket) {
    widgetFailure(e.data.message || "Не удалось подтвердить вход из виджета.");
    return;
  }
  redeem(e.data.ticket, attempt.verifier, "widget").catch((err) =>
    widgetFailure(err.message),
  );
});
async function resumeSession(value) {
  try {
    await acceptSession(value);
  } catch (error) {
    if (error.http === 401) {
      clearIdentity();
      showAmoLogin("Сессия завершена. Войдите через amoCRM.");
      return false;
    }
    showAmoLogin("", () => resumeSession(value));
  }
  return true;
}
window.beChatNativeSession = async function (value) {
  if (!nativeApp()) return false;
  // Only a rejected session is removed from the native Keychain.
  return resumeSession(value);
};
window.beChatNativeStatus = (message) => {
  if (nativeApp()) authStatus(message);
};
let browserSessionRequest;
function restoreBrowserSession(previous) {
  const uid=ctx.get("crmUser") || profile.crmUserId;
  if (!embeddedCRM || !uid) return Promise.resolve("");
  if (browserSessionRequest) return browserSessionRequest;
  browserSessionRequest=(async()=>{
    const result=await fetch("/auth/browser-session",{
      method:"POST",credentials:"include",signal:AbortSignal.timeout(10000),
      headers:{"Content-Type":"application/json",...(previous?{Authorization:"Bearer "+previous}:{})},
      body:JSON.stringify({uid})
    });
    if ([401,403].includes(result.status)) return "";
    if (!result.ok) throw Error("Не удалось восстановить сессию BeChat. Повторите подключение.");
    const {token:value}=await result.json();
    if (!/^[\w-]{43}$/.test(value||"")) throw Error("Не удалось подтвердить сессию BeChat.");
    return value;
  })().finally(()=>{browserSessionRequest=undefined;});
  return browserSessionRequest;
}
async function connectEmbedded() {
  let cached;
  try {cached=sessionStorage.getItem("bechat-widget-session");} catch {}
  try {
    const resumed=await restoreBrowserSession(cached);
    if (resumed) {
      await acceptSession(resumed);
      return;
    }
  } catch(error) {
    // Successful amoCRM SSO can still open the widget while the staff API is unavailable.
    if (cached) {
      try {await acceptSession(cached);return;} catch {}
    }
  }
  await beginSignIn().catch(error=>loginProblem(error.message));
}
async function bootIdentity() {
  render();
  if (embeddedCRM) {
    token = "";
    pendingIdentity();
    await connectEmbedded();
    return;
  }
  const result = new URLSearchParams(location.hash.slice(1));
  if (result.has("ticket") || result.has("error")) {
    history.replaceState(null, "", location.pathname + location.search);
    if (window.opener && result.get("nonce")) {
      window.opener.postMessage({type:"bechat:oauth:done",nonce:result.get("nonce"),ticket:result.get("ticket")},location.origin);
      document.body.textContent="Вход обрабатывается. Вернитесь к карточке сделки.";
      return;
    }
    let pending;
    try {
      pending = JSON.parse(sessionStorage.getItem("bechat-oauth"));
      sessionStorage.removeItem("bechat-oauth");
    } catch {}
    showAmoLogin();
    if (!pending || pending.nonce !== result.get("nonce")) {
      authStatus("Эта попытка входа началась в другом окне. Войдите ещё раз.");
      return;
    }
    if (result.has("error")) {
      authStatus(
        result.get("error") === "account"
          ? "Выберите корпоративный аккаунт amoCRM."
          : "Вход не завершён. Проверьте, что администратор установил BeChat, и повторите попытку.",
      );
      return;
    }
    try {
      await redeem(result.get("ticket"), pending.verifier, "web");
    } catch (e) {
      authStatus(e.message);
    }
    return;
  }
  if (nativeApp()) {
    showAmoLogin();
    nativeApp().postMessage({ type: "ready" });
    return;
  }
  if (token) {
    await resumeSession(token);
    return;
  }
  showAmoLogin();
}
let brandFinish;
const loadingStep=setTimeout(()=>{
  const step=document.getElementById("bechat-loading-step");
  if(step && !dealFeedMode)step.hidden=false;
},5000);
function finishBrandLoading() {
  if(brandFinish)return brandFinish;
  clearTimeout(loadingStep);
  const loader=document.getElementById("bechat-loading");
  if(!loader)return Promise.resolve();
  if(dealFeedMode){loader.remove();return Promise.resolve();}
  brandFinish=(async()=>{
    const waitFor=async name=>{
      const animation=loader.getAnimations().find(value=>value.animationName===name);
      if(animation)await animation.finished.catch(()=>{});
    };
    await waitFor("brand-intro-opening");
    loader.classList.add("finish");
    await waitFor("brand-intro-clear");
    loader.remove();
  })();
  return brandFinish;
}

window.addEventListener("message",event=>{
  const data=event.data;
  if(!embeddedCRM || !token || event.source!==parent || event.origin!==window.BECHAT_CONFIG?.crmOrigin ||
     data?.type!=="bechat:employee-photo" || String(profile.crmUserId)!==data.uid || !(data.blob instanceof Blob))return;
  if(profile.avatar)URL.revokeObjectURL(profile.avatar);
  profile.avatar=URL.createObjectURL(data.blob);
  const holder=$("#modal.settings-window footer button");
  if(holder){const img=new Image();img.alt="";img.src=profile.avatar;holder.firstElementChild.replaceWith(img);}
});
