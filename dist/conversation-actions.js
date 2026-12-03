"use strict";
// Retry with the same server message ID. A lost response must never create a second send.
async function deliverBatch(batch, send, update) {
  if (batch.running) return;
  batch.running = true;
  try {
    for (const row of batch.rows) {
      if (row.confirmed) continue;
      row.status = "Отправляется";
      update();
      try {
        const result = await send(row, batch.text);
        if (result.id !== row.id) throw Error("Нет подтверждения");
        row.confirmed = [
          "sent",
          "delivered",
          "read",
          "queued",
          "scheduled",
        ].includes(result.status);
        row.status =
          {
            sent: "Отправлено",
            delivered: "Доставлено",
            read: "Прочитано",
            queued: "В очереди",
            scheduled: "Запланировано",
          }[result.status] || "Нет подтверждения";
      } catch (error) {
        row.status = error.message;
      }
      update();
    }
  } finally {
    batch.running = false;
    update();
  }
}
let broadcast = null;
const recipientLabel = (x) =>
  [x.name, x.channel, x.accountLabel || x.smsSender || x.accountId]
    .filter(Boolean)
    .join(" · ");
function openBroadcast() {
  if (broadcast) return batchResults(broadcast);
  const choices = state.chats
    .filter((x) => !x.readOnly && !x.archived)
    .map(
      (x) =>
        `<label class="recipient"><input type="checkbox" name="chat" value="${esc(x.id)}">${esc(recipientLabel(x))}</label>`,
    );
  modal(
    "Личная рассылка",
    form(
      "broadcast",
      area("Сообщение", "text", "", true) +
        "<p>Каждый получит отдельное сообщение через указанный аккаунт.</p>" +
        choices.join("") +
        '<p role="alert"></p>',
      "Отправить выбранным",
    ),
    "broadcast",
  );
}
function startBroadcast(fd) {
  const text = String(fd.get("text") || "").trim();
  const rows = [...new Set(fd.getAll("chat"))].map((id) =>
    state.chats.find((x) => x.id === id && !x.readOnly),
  );
  if (!text || !rows.length || rows.some((x) => !x)) {
    $("#modalbody [role=alert]").textContent =
      "Введите сообщение и выберите доступных получателей.";
    return;
  }
  broadcast = {
    text,
    rows: rows.map((chat) => ({ chat, id: sid(), status: "Ожидает" })),
  };
  batchResults(broadcast);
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
function paintBatch(batch) {
  const holder = $("#batch-results");
  if (!holder || batch !== broadcast) return;
  holder.innerHTML = batch.rows
    .map(
      (row) =>
        `<p>${esc(recipientLabel(row.chat))}<br><b>${esc(row.status)}</b></p>`,
    )
    .join("");
  if (batch.running) return;
  if (batch.rows.some((row) => !row.confirmed)) {
    holder.insertAdjacentHTML(
      "beforeend",
      '<p>Повтор проверит прежние ID. При неизвестном результате проверьте переписку до новой рассылки.</p><button class="primary" id="retry-batch">Повторить неподтверждённые</button>',
    );
    $("#retry-batch").onclick = () => guarded(() => runBatch(batch));
  }
  holder.insertAdjacentHTML(
    "beforeend",
    '<button class="modalbtn" id="finish-batch">Завершить рассылку</button>',
  );
  $("#finish-batch").onclick = () => {
    broadcast = null;
    closeModal();
  };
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
        { id, side: "out", text },
        chat,
      );
    },
    () => paintBatch(batch),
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
  const unread = manualUnread.has(chat.id);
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
  $("#row-unread").onclick = () => {
    markUnread(chat.id, !unread);
    closeModal();
  };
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
listHost.addEventListener("contextmenu", (event) => {
  const row = event.target.closest(".chatrow[data-chat]");
  if (!row) return;
  event.preventDefault();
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
listHost.addEventListener("pointermove", (event) => {
  if (
    holdStart &&
    Math.hypot(event.clientX - holdStart.x, event.clientY - holdStart.y) > 9
  )
    cancelRowHold();
});
for (const name of ["pointerup", "pointercancel", "blur"])
  window.addEventListener(name, cancelRowHold, true);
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
