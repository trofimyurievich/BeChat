"use strict";
// The server owns the plan and delivery state. A network failure is not a rejection.
const batchLabels = {
  pending: "Не отправлено", sending: "Отправляется", sent: "Отправлено",
  delivered: "Доставлено", read: "Прочитано", queued: "В очереди",
  accepted: "Принято шлюзом", scheduled: "Запланировано", failed: "Отклонено",
  expired: "Истёк срок", cancelled: "Отменено", demo: "Демо · без отправки",
  unknown: "Результат неизвестен. Проверьте переписку.",
};
function batchStatus(row, status) {
  row.status = batchLabels[status] || batchLabels.unknown;
  row.confirmed = ["sent","delivered","read","queued","accepted","scheduled"].includes(status);
  row.retryable = status === "pending";
}
async function deliverBatch(batch, send, update) {
  if (batch.running) return;
  batch.running = true;
  try {
    update();
    for (const [index, row] of batch.rows.entries()) {
      if (row.confirmed || row.retryable === false) continue;
      row.status = batchLabels.sending;
      update(index);
      try {
        const result = await send(row, batch.text);
        if (result.id !== row.id) throw Error("Нет подтверждения");
        batchStatus(row, result.status);
      } catch (error) {
        row.status = batchLabels.unknown + (error instanceof TypeError ? "" : " " + error.message);
        row.retryable = true; // First re-read the server journal before resuming.
      }
      update(index);
    }
  } finally {
    batch.running = false;
    update();
  }
}
let broadcast = null;
const batchAccount = chat => chat.accountId || chat.smsRoute || "";
const recipientLabel = (x) =>
  [x.name, x.channel, x.accountLabel || x.smsSender || x.accountId]
    .filter(Boolean)
    .join(" · ");

function restoreBatch(batch) {
  const chats = new Map(state.chats.map(chat => [chat.id,chat]));
  for (const row of batch.rows) {
    const chat = chats.get(row.chat);
    batchStatus(row, row.status);
    row.label = chat && batchAccount(chat) === row.account
      ? recipientLabel(chat) : "Диалог недоступен · " + row.chat;
    if (!chat || batchAccount(chat) !== row.account || chat.readOnly || chat.archived) {
      if (row.retryable) row.status = "Не отправлено. Проверьте доступ к диалогу и аккаунту.";
      row.retryable = false;
    }
    row.chat = chat;
  }
  return batch;
}
function recipientPicker(rows) {
  const filter = rows.length > 1
    ? '<label class="formfield"><input type="search" aria-label="Поиск получателей" placeholder="Поиск получателей" autocomplete="off"></label>' : "";
  return '<div class="recipient-picker">' + filter + '<div class="recipient-list">' +
    rows.join("") + '</div><p class="minor" role="status" hidden>Совпадений нет</p></div>';
}

document.getElementById("modalbody").addEventListener("input", event => {
  const input = event.target;
  if (!input.matches(".recipient-picker input[type=search]")) return;
  const picker = input.closest(".recipient-picker");
  const list = picker.querySelector(".recipient-list");
  const query = input.value.trim().toLowerCase();
  let visible = 0;
  for (const row of list.children) {
    row.hidden = !row.textContent.toLowerCase().includes(query);
    if (!row.hidden) visible++;
  }
  picker.querySelector("[role=status]").hidden = visible > 0;
  list.scrollTop = 0;
});

async function openBroadcast(id = "", resume = false) {
  if (broadcast?.running) return batchResults(broadcast);
  const session = token;
  modal("Личная рассылка", '<p id="batch-loading" role="status">Сверяем результаты…</p>', "broadcast");
  const loading = $("#batch-loading");
  let result;
  try {
    result = await api("broadcasts" + (id ? "?id=" + encodeURIComponent(id) : ""));
  } catch (error) {
    if (session !== token || !loading.isConnected) return;
    loading.textContent = "Не удалось сверить результаты. " + error.message;
    loading.insertAdjacentHTML("afterend", '<button class="modalbtn" id="reload-batch">Повторить проверку</button>');
    $("#reload-batch").onclick = () => guarded(() => openBroadcast(id));
    return;
  }
  if (session !== token || !loading.isConnected || !$("#modal").open) return;
  if (result.batch) {
    broadcast = restoreBatch(result.batch);
    batchResults(broadcast);
    if (resume && !broadcast.finished) return runBatch(broadcast);
    return;
  }
  broadcast = null;
  if (id) {
    closeModal();
    return toast("Рассылка недоступна. Откройте список заново.");
  }
  const choices = state.chats
    .filter(x => !x.readOnly && !x.archived)
    .map(x => `<label class="recipient"><input type="checkbox" name="chat" value="${esc(x.id)}" data-account="${esc(batchAccount(x))}">${esc(recipientLabel(x))}</label>`);
  const recent = (result.history || []).map(item =>
    `<button class="modalbtn" data-history="${esc(item.id)}">${esc(new Date(item.created).toLocaleString("ru"))} · получателей ${item.total}</button>`);
  modal(
    "Личная рассылка",
    (choices.length ? form(
      "broadcast",
      area("Сообщение", "text") +
        "<p>Каждый получит отдельное сообщение через указанный аккаунт.</p>" +
        recipientPicker(choices) +
        '<p role="alert"></p>',
      "Отправить выбранным",
    ) : "<p>Нет доступных получателей вне архива.</p>") +
      (recent.length ? "<details><summary>Завершённые рассылки</summary>" + recent.join("") + "</details>" : ""),
    "broadcast",
  );
  const filter = $("#modalbody .recipient-picker input[type=search]");
  if (filter) filter.onkeydown = event => {
    if (event.key === "Enter") event.preventDefault();
  };
  for (const button of document.querySelectorAll("#modalbody [data-history]"))
    button.onclick = () => guarded(() => openBroadcast(button.dataset.history));
}
async function startBroadcast(fd) {
  const text = String(fd.get("text") || "").trim();
  const choices = [...document.querySelectorAll("#modalbody .recipient input:checked")];
  const rows = choices.map(input => ({ chat:input.value, account:input.dataset.account }));
  const alert = $("#modalbody [role=alert]");
  const chats = new Map(state.chats.map(chat => [chat.id,chat]));
  if (!text || !rows.length || rows.some(row => {
    const chat = chats.get(row.chat);
    return !chat || chat.readOnly || chat.archived || row.account !== batchAccount(chat);
  })) {
    alert.textContent = "Введите сообщение и выберите доступных получателей.";
    return;
  }
  const id = sid(), session = token;
  try {
    const { batch } = await api("broadcasts", "POST", { id, text, rows });
    if (session !== token || !alert.isConnected || !$("#modal").open) return;
    if (batch?.id !== id) throw Error("Сервер не подтвердил сохранение рассылки.");
    broadcast = restoreBatch(batch);
    batchResults(broadcast);
  } catch (error) {
    if (session === token && alert.isConnected)
      alert.textContent = error.message + " Откройте рассылку заново для сверки.";
    return;
  }
  return runBatch(broadcast);
}
function batchResults(batch) {
  modal(
    "Результат рассылки",
    '<div id="batch-results" aria-live="polite"></div>',
    "batch",
  );
  paintBatch(batch);
}
function paintBatch(batch, index) {
  const holder = $("#batch-results");
  if (!holder || batch !== broadcast) return;
  if (index !== undefined) {
    holder.children[index + 1].querySelector("b").textContent = batch.rows[index].status;
    return;
  }
  holder.innerHTML = `<p>${esc(batch.text)}</p>` + batch.rows
    .map(row => `<p>${esc(row.label)}<br><b>${esc(row.status)}</b></p>`)
    .join("");
  if (batch.running) return;
  if (batch.finished) {
    holder.insertAdjacentHTML("beforeend", '<button class="modalbtn" id="back-batch">К рассылкам</button>');
    $("#back-batch").onclick = () => guarded(() => openBroadcast());
    return;
  }
  if (batch.rows.some(row => row.retryable)) {
    holder.insertAdjacentHTML(
      "beforeend",
      '<p>После сверки отправим только те сообщения, которые сервер ещё не принял.</p><button class="primary" id="retry-batch">Сверить и продолжить</button>',
    );
    $("#retry-batch").onclick = () => guarded(() => openBroadcast(batch.id, true));
  }
  holder.insertAdjacentHTML(
    "beforeend",
    '<button class="modalbtn" id="check-batch">Обновить результаты</button><button class="modalbtn" id="finish-batch">Завершить рассылку</button>',
  );
  $("#check-batch").onclick = () => guarded(() => openBroadcast(batch.id));
  const finish = $("#finish-batch");
  finish.onclick = () => guarded(async () => {
    if (batch.rows.some(row => row.retryable) && !finish.dataset.confirm) {
      finish.dataset.confirm = "true";
      finish.textContent = "Завершить без отправки оставшихся";
      return;
    }
    for (const button of holder.querySelectorAll("button")) button.disabled = true;
    try {
      await api("broadcasts/finish", "POST", { id:batch.id });
    } catch {
      if (holder.isConnected) {
        for (const button of holder.querySelectorAll("button")) button.disabled = false;
        finish.textContent = "Повторить завершение";
        toast("Нет ответа сервера. Проверьте результаты или повторите завершение.");
      }
      return;
    }
    if (broadcast !== batch) return;
    broadcast = null;
    if (holder.isConnected) closeModal();
  });
}
async function runBatch(batch) {
  const session = token;
  await deliverBatch(
    batch,
    ({ chat, id }, text) => {
      if (session !== token || broadcast !== batch)
        throw Error("Сеанс завершён");
      return api(
        "chats/" + encodeURIComponent(chat.id) + "/messages",
        "POST",
        { id, side: "out", text, broadcast:batch.id },
        chat,
      );
    },
    index => paintBatch(batch, index),
  );
  if (session === token) {
    await refresh();
    render(false);
  }
}
const manualUnread = new Set();
function loadUnread(uid) {
  manualUnread.clear();
  try {
    for (const id of JSON.parse(
      localStorage.getItem("bechat-unread:" + uid) || "[]",
    ))
      manualUnread.add(id);
  } catch {}
}
function markUnread(id, value) {
  if (value) manualUnread.add(id);
  else manualUnread.delete(id);
  try {
    localStorage.setItem(
      "bechat-unread:" + profile.crmUserId,
      JSON.stringify([...manualUnread]),
    );
  } catch {}
  renderList();
  paintPhotos();
}
function conversationMenu(row) {
  const chat = state.chats.find((x) => x.id === row.dataset.chat);
  if (!chat || $("#modal").open) return;
  const unread = manualUnread.has(chat.id) || chat.unread>0;
  const pin =
    !chat.readOnly && !chat.corporate && profile.role !== "Наблюдатель";
  modal(
    chat.name,
    (pin
      ? '<button class="modalbtn" id="row-pin">' +
        icon("pin") +
        (chat.pinned ? "Открепить" : "Закрепить") +
        "</button>"
      : "") +
      '<button class="modalbtn" id="row-unread">' +
      icon("chat") +
      (unread ? "Отметить прочитанным" : "Отметить непрочитанным") +
      "</button>",
    "row-actions",
  );
  $("#row-unread").onclick = ()=>guarded(async()=>{
    markUnread(chat.id,!unread);
    closeModal();
    if (unread && chat.unread) {
      const last=chat.messages.findLast(message=>message.side==="in" && !message.historical);
      await api("chats/"+encodeURIComponent(chat.id)+"/read","POST",{message:last?.id,all:true},chat);
      await refresh();
      render(false);
    }
  });
  if (pin)
    $("#row-pin").onclick = () =>
      guarded(async () => {
        closeModal();
        await api(
          "chats/" + encodeURIComponent(chat.id),
          "PATCH",
          { pinned: !chat.pinned },
          chat,
        );
        await refresh();
        render(false);
      });
}
const listHost = document.getElementById("chatlist");
// WebKit may fire contextmenu on mouse-down. Opening a modal before release
// lets the same gesture dismiss it as a click on the backdrop.
let secondaryPress = null;
listHost.addEventListener("contextmenu", (event) => {
  const row = event.target.closest(".chatrow[data-chat]");
  if (!row) return;
  event.preventDefault();
  if (secondaryPress?.row === row) {
    secondaryPress.open = true;
    return;
  }
  if (event.pointerType === "touch") heldRow = row;
  conversationMenu(row);
});
listHost.addEventListener("keydown", (event) => {
  if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10"))
    return;
  const row = event.target.closest(".chatrow[data-chat]");
  if (row) {
    event.preventDefault();
    conversationMenu(row);
  }
});
const tones = {
  Telegram: [760, 1100],
  WhatsApp: [510, 770],
  MAX: [620, 930],
  ВКонтакте: [880, 660],
};
let soundContext;
const sounded = new Set();
function prepareSound(channel) {
  if (!tones[channel] || !window.AudioContext) return;
  try {
    soundContext ??= new AudioContext();
    soundContext.resume().catch(() => {});
  } catch {}
}
function playSent(channel, id) {
  if (!tones[channel] || !soundContext || sounded.has(id)) return;
  sounded.add(id);
  if (sounded.size > 500) sounded.delete(sounded.values().next().value);
  const ctx = soundContext,
    t = ctx.currentTime;
  const source = ctx.createOscillator(),
    gain = ctx.createGain();
  source.frequency.setValueAtTime(tones[channel][0], t);
  source.frequency.exponentialRampToValueAtTime(tones[channel][1], t + 0.09);
  gain.gain.setValueAtTime(0.001, t);
  gain.gain.exponentialRampToValueAtTime(0.055, t + 0.012);
  gain.gain.exponentialRampToValueAtTime(0.001, t + 0.12);
  source.connect(gain).connect(ctx.destination);
  source.start(t);
  source.stop(t + 0.13);
}

// A hold opens the same menu as the secondary button. Consume only its own click.
let heldRow = null,
  holdStart = null;
function cancelRowHold() {
  clearTimeout(holdStart?.timer);
  holdStart = null;
}
listHost.addEventListener("pointerdown", (event) => {
  cancelRowHold();
  heldRow = null;
  const row = event.target.closest(".chatrow[data-chat]");
  secondaryPress = row && event.button === 2 ? {row, id:event.pointerId} : null;
  if (!row || event.button !== 0 || !event.isPrimary) return;
  holdStart = {
    x: event.clientX,
    y: event.clientY,
    timer: setTimeout(() => {
      if (!row.isConnected) return;
      heldRow = row;
      conversationMenu(row);
    }, 520),
  };
});
// The browser can retarget a compatibility click to the button that just
// appeared beneath the finger. Cancel that click on the original touch target.
listHost.addEventListener("touchend", (event) => {
  if (heldRow?.contains(event.target) && event.cancelable) event.preventDefault();
  heldRow = null;
}, { passive: false });
listHost.addEventListener("pointermove", (event) => {
  if (
    holdStart &&
    Math.hypot(event.clientX - holdStart.x, event.clientY - holdStart.y) > 9
  )
    cancelRowHold();
});
for (const name of ["pointerup", "pointercancel", "blur"])
  window.addEventListener(name, (event) => {
    cancelRowHold();
    if (!secondaryPress || (name !== "blur" && secondaryPress.id !== event.pointerId)) return;
    const {row, open} = secondaryPress;
    secondaryPress = null;
    if (name === "pointerup" && open && row.isConnected) conversationMenu(row);
  }, true);
listHost.addEventListener(
  "click",
  (event) => {
    if (event.detail && heldRow?.contains(event.target)) {
      event.preventDefault();
      event.stopImmediatePropagation();
      heldRow = null;
    }
  },
  true,
);
