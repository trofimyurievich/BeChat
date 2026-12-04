"use strict";
const messengerTypes = {
  Telegram: "Личный профиль Telegram",
  WhatsApp: "Личный номер WhatsApp",
  MAX: "Личный профиль MAX",
  ВКонтакте: "Личная страница ВКонтакте",
};
function isFounder() {
  return profile.founder === true;
}

function chatChannels() {
  return serverChannels;
}
function bindSettingsForm(fn) {
  const el = $("#modalbody form");
  el.addEventListener("submit", (e) => {
    e.preventDefault();
    const button = el.querySelector('[type="submit"]');
    if (button.disabled) return;
    button.disabled = true;
    guarded(async () => {
      try {
        await fn(Object.fromEntries(new FormData(el)));
      } finally {
        button.disabled = false;
      }
    });
  });
}
function optionField(label, name, values, current) {
  return (
    '<label class="formfield"><span>' +
    esc(label) +
    '</span><select name="' +
    esc(name) +
    '">' +
    Object.entries(values)
      .map(
        ([v, l]) =>
          '<option value="' +
          esc(v) +
          '" ' +
          (v === current ? "selected" : "") +
          ">" +
          esc(l) +
          "</option>",
      )
      .join("") +
    "</select></label>"
  );
}
function actionRow(name, label, detail, ico = "chat") {
  return (
    '<button class="modalbtn account-row" type="button" data-setting="' +
    esc(name) +
    '">' +
    icon(ico) +
    "<span><b>" +
    esc(label) +
    "</b><small>" +
    esc(detail) +
    "</small></span>" +
    icon("right") +
    "</button>"
  );
}
function settingsNav() {
  return modalBtn("settings", "back", "Назад");
}
let pollRefreshTimer;
const settingsSections = [
  ["accounts", "user", "Аккаунты", "Личные мессенджеры"],
  ["themes", "image", "Оформление", "Оформление"],
  ["polls", "poll", "Мои опросы", "Мои опросы", "Ответы и результаты за последние три дня"],
  ["sms", "chat", "SMS организации", "SMS организации"],
  ["setup", "file", "Данные amoCRM", "Идентификаторы amoCRM"],
  ["exit", "lock", "Выйти", "Выйти из BeChat?", "Для повторного входа потребуется авторизация в amoCRM."],
];
function smsSummary(sms) {
  if(!sms?.connected)return "Ожидает подключения учредителем";
  const numbers=(sms.senders||[]).map(sim=>sim.name+" · "+(sim.online?"На связи":"Не в сети"));
  if(sms.sender)numbers.unshift(sms.sender);
  return numbers.join(", ") || "Подключено · нет права отправки";
}
async function showSettings(section) {
  clearTimeout(pollRefreshTimer);
  ++pairingVersion;
  clearTimeout(pairingTimer);
  const [, , , title, subtitle] = settingsSections.find(([key]) => key === section);
  const focusInSettings = document.activeElement?.closest(".settings-nav");
  const nav = settingsSections.map(([key, ico, label]) =>
    `<button type="button" data-section="${key}" aria-current="${key === section}">${icon(ico)}${label}</button>`).join("");
  const sections = settingsSections.map(([key, , label]) =>
    `<option value="${key}"${key === section ? " selected" : ""}>${label}</option>`).join("");
  modal("Настройки", `<nav class="settings-nav" aria-label="Разделы настроек">${nav}
    <label><select aria-label="Раздел настроек">${sections}</select></label>
    <footer><button type="button" data-setting="profiles" aria-label="${esc(profile.name)} ${esc(profile.role)}. Мои профили" title="Мои профили">${profile.avatar ? `<img alt="" src="${esc(profile.avatar)}">` : icon("user")}<span>${esc(profile.name)} <small>${esc(profile.role)}</small></span></button></footer></nav>
    <section class="settings-page" aria-labelledby="settings-title"><h3 id="settings-title">${title}</h3>${subtitle ? `<p>${subtitle}</p>` : ""}
    <div id="settings-content"></div></section>`, "settings");
  const panel = $("#settings-content");
  const picker = $(".settings-nav select");
  picker.addEventListener("change", () => guarded(() => showSettings(picker.value)));
  if (focusInSettings) {
    const current = picker.getClientRects().length ? picker : $(".settings-nav [aria-current=true]");
    current.focus();
  }
  if (section === "polls") return showMyPolls(panel);
  if (section === "themes") panel.innerHTML = themeOptions();
  if (section === "setup") panel.innerHTML = `<p>ID аккаунта: ${esc(window.BECHAT_CONFIG?.accountId || "—")}</p><p>Мой ID в amoCRM: ${esc(profile.crmUserId)}</p>`;
  if (section === "sms") panel.innerHTML = `<p class="modalrow">${esc(smsSummary(state.sharedSms))}</p>` +
    (isFounder() ? modalBtn("sms-settings", "settings", "Управление SMS") : "");
  if (section === "exit") panel.innerHTML = modalBtn("logout", "lock", "Выйти из BeChat");
  if (section !== "accounts") return;
  await loadSettingsAccounts(panel);
}
async function loadSettingsAccounts(panel) {
  const keepFocus = panel.contains(document.activeElement);
  panel.innerHTML = '<p class="minor" role="status" tabindex="-1">Загружаем аккаунты…</p>';
  if (keepFocus) panel.firstElementChild.focus();
  const current = () => panel.isConnected && activeModal === "settings" && $("#modal").open;
  try {
    const rows = await api("accounts");
    if (!current()) return;
    const restoreFocus = panel.contains(document.activeElement);
    panel.innerHTML = rows.map(row => `<button type="button" class="provider-row" data-setting="account:${esc(row.channel)}">
      ${channelBadge(row.channel)}<b>${esc(row.channel)}</b><span class="provider-status" data-connected="${row.ready === true}">${row.ready ? icon("check") : icon("right")}${row.ready ? "Подключён" : row.id ? "Настроить" : "Подключить"}</span></button>`).join("")
      || '<p class="minor" tabindex="-1">Доступных аккаунтов пока нет.</p>';
    if (restoreFocus) panel.firstElementChild.focus();
  } catch (error) {
    if (!current()) return;
    const restoreFocus = panel.contains(document.activeElement);
    panel.innerHTML = `<p role="alert">${esc(error.message)}</p><button class="secondary" type="button">Повторить загрузку</button>`;
    const retry = panel.querySelector("button");
    retry.onclick = () => loadSettingsAccounts(panel);
    if (restoreFocus) retry.focus();
  }
}
async function showMyPolls(panel) {
  const current = () => panel.isConnected && activeModal === "settings" && $("#modal").open;
  const date = new Intl.DateTimeFormat("ru-RU", { dateStyle: "short", timeStyle: "short" });
  panel.innerHTML = '<div></div><div tabindex="-1"></div>';
  const [status, results] = panel.children;
  let loading = false;

  async function update(showLoading = false) {
    if (loading || !current()) return;
    clearTimeout(pollRefreshTimer);
    loading = true;
    if (showLoading) {
      const restoreFocus = status.contains(document.activeElement);
      status.innerHTML = '<p class="minor" role="status" tabindex="-1">Загружаем результаты опросов…</p>';
      if (restoreFocus) status.firstElementChild.focus();
    }

    try {
      const { polls } = await api("my-polls");
      if (!current()) return;
      const restoreFocus = status.contains(document.activeElement);
      const createPollHint = profile.role !== "Наблюдатель" && state.chats.some(chat => !chat.readOnly)
        ? " Чтобы создать опрос, откройте меню вложений в диалоге с правом отправки."
        : "";
      results.innerHTML = polls.map(poll =>
        `<article class="poll-result"><h3>${esc(poll.title)}</h3><small>Голосов: ${poll.total} · до ${esc(date.format(poll.until))}</small>` +
        poll.items.map(item => {
          const percent = poll.total ? Math.round(100 * item.count / poll.total) : 0;
          const label = esc(item.label);
          return `<div class="poll-option"><div><span>${label}</span><b>${item.count} · ${percent}%</b></div><progress aria-label="Доля голосов: ${label}" value="${percent}" max="100"></progress></div>`;
        }).join("") + "</article>"
      ).join("") || `<p class="formhint">Пока нет активных опросов.${createPollHint}</p>`;
      status.replaceChildren();
      if (restoreFocus) results.focus();
    } catch {
      if (!current() || status.querySelector("button")) return;
      const restoreFocus = status.contains(document.activeElement);
      const stale = results.hasChildNodes() ? " Показаны последние полученные данные." : "";
      status.innerHTML = `<p role="alert">Не удалось загрузить результаты опросов.${stale}</p><button class="secondary" type="button">Повторить загрузку</button>`;
      const retry = status.querySelector("button");
      retry.addEventListener("click", () => update(true));
      if (restoreFocus) retry.focus();
    } finally {
      loading = false;
      if (current()) pollRefreshTimer = setTimeout(update, 15000);
    }
  }

  await update(true);
}
function openPersonalAccounts(){return showSettings("accounts");}
let profileRequest = 0;
async function openMessengerProfiles(channel = "") {
  const run = ++profileRequest;
  const origin = $("#modalbody").firstElementChild;
  const current = () => run === profileRequest && origin?.isConnected && $("#modal").open;
  $("#modal-status").textContent = "Загружаем профили…";
  let rows;
  try {
    rows = await api("accounts");
  } catch (error) {
    if (current()) toast(error.message);
    return;
  }
  if (!current()) return;
  if (!rows.length) {
    return modal("Мой профиль", '<p class="minor">Доступных аккаунтов пока нет.</p>' + settingsNav(), "messenger-profile");
  }
  const selected = rows.find(row => row.channel === channel) || rows.find(row => row.ready) || rows[0];
  const controls = '<nav class="profile-channel-nav" aria-label="Мессенджеры">' + rows.map(row =>
    '<button type="button" class="actionlink" data-setting="profile:'+esc(row.channel)+'" aria-pressed="'+(row.channel === selected.channel)+'">'+
    channelBadge(row.channel)+" "+esc(row.channel)+'</button>').join("")+"</nav>";
  const draw = (body) => modal("Мой профиль", controls+'<section class="messenger-profile">'+body+'</section>'+settingsNav(),"messenger-profile");
  const state = accountsLabel => '<div class="profile-banner"><strong>'+esc(selected.channel)+'</strong><p role="status">'+esc(accountsLabel)+'</p></div>';
  if (!selected.ready) return draw(state(selected.description) + actionRow("account:"+selected.channel, "Открыть подключение", "", chIcon(selected.channel)));
  draw(state("Загружаем профиль…"));
  try {
    const data = await api("account-profile?" + new URLSearchParams({channel:selected.channel}));
    if (run !== profileRequest || activeModal !== "messenger-profile") return;
    const picture = data.photo ? '<img class="profile-image" src="'+esc(data.photo)+'" width="92" height="92" alt="">' :
      '<span class="profile-image profile-placeholder">'+icon(chIcon(selected.channel))+'</span>';
    const details = [[data.phone, "Телефон"], [data.username && "@"+data.username, "Имя пользователя"],
      [data.birthday, "День рождения"], [data.about, "О себе"]].filter(([value]) => value);
    draw('<div class="profile-banner">'+picture+'<h3>'+esc(data.name)+'</h3><span>'+icon(chIcon(selected.channel))+
      ' '+esc(selected.channel)+' · Подключён</span></div><dl>'+details.map(([value, name]) =>
      '<div><dt>'+esc(name)+'</dt><dd>'+esc(value)+'</dd></div>').join("")+'</dl>');
  } catch (error) {
    if (run === profileRequest && activeModal === "messenger-profile") draw(state(error.message));
  }
}
const pairingHints = {
  Telegram:
    "В Telegram на телефоне откройте «Настройки → Устройства → Подключить устройство» и отсканируйте код.",
  WhatsApp:
    "В WhatsApp на телефоне откройте «Связанные устройства → Привязка устройства» и отсканируйте код.",
  MAX: "На телефоне откройте сканер QR в MAX и подтвердите вход в свой профиль.",
  ВКонтакте:
    "Войдите на странице VK ID и разрешите BeChat доступ к сообщениям своей страницы.",
};
let pairingTimer,
  pairingVersion = 0;
async function openAccount(channel, update = false) {
  if (!Object.hasOwn(messengerTypes, channel)) return;
  clearTimeout(pairingTimer);
  const pageId = "personal-" + channel,
    version = ++pairingVersion;
  const visible = () => version === pairingVersion && activeModal === pageId && $("#modal").open;
  const poll = (delay = 1500) => {
    pairingTimer = setTimeout(() => {
      if (visible()) guarded(() => openAccount(channel, true));
    }, delay);
  };
  let a;
  try {
    a = (await api("accounts")).find((row) => row.channel === channel);
  } catch (err) {
    if (!update || !visible()) throw err;
    toast("Нет ответа от сервера. Повторяем проверку подключения.");
    poll(3500);
    return;
  }
  if (
    !a ||
    version !== pairingVersion ||
    (update && (activeModal !== pageId || !$("#modal").open))
  )
    return;
  const back = actionRow(
    "accounts",
    "Назад",
    "Настройки аккаунта",
    "back",
  );
  const disconnect =
    a.id && editable()
      ? actionRow(
          "disconnect:" + channel,
          a.ready || a.status==="offline" ? "Отключить аккаунт" : "Отменить подключение",
          "Завершить сеанс BeChat",
          "close",
        )
      : "";
  const intro =
    '<p class="minor">' +
    esc(messengerTypes[channel]) +
    " · Подключение с сервера BeChat</p>";
  let body = "";
  if (a.personalBlocked)
    body = (a.ready ? '<div class="modalrow"><b>'+esc(a.label)+'</b><small>Подключён</small></div>' : "") +
      '<p class="pair-notice">'+esc(a.description)+'</p>';
  else if (a.ready)
    body =
      '<div class="modalrow"><b>' +
      esc(a.label) +
      "</b><small>Подключён</small></div>";
  else if (a.requirement)
    body = '<p class="pair-notice">' + esc(a.requirement) + "</p>";
  else if(a.status==="offline")
    body='<p role="status" class="pair-notice">Восстанавливаем связь. Данные входа сохранены.</p>';
  else if (a.status==="new" || a.status==="failed") {
    body =
      (a.status === "new"
        ? ""
        : '<p role="status" class="minor">' + esc(a.description) + "</p>") +
      (editable()
        ? '<form class="pair-form"><p>' +
          esc(pairingHints[channel]) +
          '</p>' + (channel === "MAX" ? '<label class="formfield"><span>Способ входа</span><select name="method"><option value="qr">По QR-коду</option><option value="phone">По номеру телефона</option></select></label><label class="formfield" id="pair-phone-wrap" style="display:none"><span>Номер в MAX с кодом страны</span><input type="tel" name="phone" autocomplete="tel" placeholder="+7…" disabled></label>' : '') +
          '<p class="minor">После входа появится доступная история личных диалогов.</p><button class="primary" type="submit">' +
          (a.status === "new"
            ? "Подключить личный аккаунт"
            : "Повторить подключение") +
          "</button></form>"
        : "");
  } else if (a.status === "password" || a.status === "code") {
    if (update && $("#pair-answer")?.dataset.step === a.status && !a.codeRejected) { poll(); return; }
    if (update && a.codeRejected && $("#pair-answer")?.dataset.rejected==="1") {poll();return;}
    const code = a.status === "code";
    body = '<form>' + (a.codeRejected ? '<p class="pair-notice" role="alert">MAX не принял код. Проверьте цифры в последней SMS и введите ещё раз.</p>' : '') + '<label class="formfield"><span>' + (code ? "Код подтверждения от MAX" : "Пароль двухэтапной проверки " + esc(channel)) +
      '</span><input id="pair-answer" data-step="' + a.status + '" name="answer" ' +
      (code ? 'type="text" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{4,10}"' : 'type="password" autocomplete="off"') +
      ' required></label><button class="primary" type="submit">Подтвердить</button></form>';
  } else if (a.authorize) {
    body =
      "<p>" +
      esc(pairingHints[channel]) +
      '</p><a class="primary pair-link" href="' +
      esc(a.authorize) +
      '" rel="noopener noreferrer" target="_blank">Продолжить в VK ID</a>';
  } else if (a.qr) {
    body =
      '<figure class="pair-code"><img src="' +
      esc(a.qr) +
      '" width="224" height="224" alt="QR для подключения личного аккаунта"><figcaption>' +
      esc(pairingHints[channel]) +
      "</figcaption></figure>";
  } else
    body =
      '<p role="status" class="pair-notice">' + esc(a.description) + "</p>";
  modal(channel, intro + body + disconnect + back, pageId);
  const answer=$("#pair-answer");
  if (answer) {
    answer.dataset.rejected=a.codeRejected?"1":"0";
    if (a.status==="code" && a.digits) {answer.pattern="[0-9]{"+a.digits+"}";answer.maxLength=a.digits;}
  }
  const method = $("#modalbody select[name=method]");
  if (method) {
    method.value=a.method==="phone" || a.status==="new"?"phone":"qr";
    method.onchange = () => {
    const phone = $("#modalbody input[name=phone]");
    const usePhone = method.value === "phone";
    phone.disabled = !usePhone;
    phone.required = usePhone;
    $("#pair-phone-wrap").style.display = usePhone ? "" : "none";
    $("#modalbody .pair-form > p").textContent=usePhone ? "Введите номер профиля. Код может прийти в MAX, по SMS или звонком. Для действующей сессии MAX может попросить установить пароль для входа." : pairingHints[channel];
    if (usePhone && document.activeElement===method) phone.focus();
    };
    method.onchange();
  }
  if ($("#modalbody form"))
    bindSettingsForm(async (values) => {
      ++pairingVersion; clearTimeout(pairingTimer);
      if (a.status === "password" || a.status === "code")
        await api("accounts", "POST", {
          op: "answer",
          channel,
          answer: a.status==="code" ? values.answer.trim() : values.answer,
        });
      else
        await api("accounts", "POST", {
          op: "connect",
          channel,
          method: values.method || "qr",
          phone: values.phone,
          history: true,
        });
      await openAccount(channel);
    });
  if (a.ready && update) {
    await refresh();
    render();
    return;
  }
  if (["offline", "starting", "qr", "oauth", "code", "password", "confirming"].includes(a.status)) poll();
}
document.addEventListener("click", (e) => {
  const b = e.target.closest("[data-setting]");
  if (!b) return;
  guarded(async () => {
    const [op, channel] = b.dataset.setting.split(":");
    if (op === "accounts") {
      ++pairingVersion;
      clearTimeout(pairingTimer);
      return openPersonalAccounts();
    }
    if (op === "my-polls") return showSettings("polls");
    if (op === "profiles" || op === "profile") return openMessengerProfiles(channel);
    if (op === "account") return openAccount(channel);
    if (op === "disconnect") {
      const a = (await api("accounts")).find((x) => x.channel === channel);
      if (!a) return;
      modal(
        "Отключить " + channel + "?",
        '<p class="minor">BeChat прекратит отправку и приём сообщений этого аккаунта. История останется доступна.</p>' +
          actionRow("remove:" + channel, "Отключить", a.label, "close") +
          actionRow("account:" + channel, "Назад", channel, "chat"),
      );
      return;
    }
    if (op === "remove") {
      const a = (await api("accounts")).find((x) => x.channel === channel);
      if (!a) return;
      {
        await api("accounts", "POST", { op: "disconnect", id: a.id });
        await refresh();
      }
      return openPersonalAccounts();
    }
  });
});
