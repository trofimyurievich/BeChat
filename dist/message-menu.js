"use strict";
window.beChatMessageMenu = (() => {
  const quick = ["❤️", "🤝", "🔥", "❤️‍🔥", "🤣", "🤯", "👌"],
    extra = [
      "👍",
      "👎",
      "👏",
      "🎉",
      "🥰",
      "😁",
      "🤔",
      "💯",
      "🙏",
      "💙",
      "✨",
      "👀",
    ];
  const host = document.createElement("div");
  host.id = "message-menu";
  host.hidden = true;
  host.setAttribute("role", "dialog");
  host.setAttribute("aria-label", "Действия с сообщением");
  document.body.append(host);
  let target = null,
    origin = null,
    anchor = null,
    expanded = false,
    attachmentTarget = "",
    selectedChat = "",
    touchTimer = null,
    touchPoint = null,
    ignoreTouchClick = false;
  const selected = new Set();
  const message = (mid) => c()?.messages.find((m) => m.id === mid);
  const bubble = (mid) =>
    document.querySelector(`[data-mid="${CSS.escape(mid)}"] .bubble`);
  const preview = (m) => m.text || m.file?.name || "";
  function close(focus = false) {
    host.hidden = true;
    host.replaceChildren();
    origin?.classList.remove("context-active");
    if (focus && origin?.isConnected) origin.focus({ preventScroll: true });
    origin = null;
    target = null;
    attachmentTarget = "";
    anchor = null;
    delete host.dataset.chat;
    expanded = false;
  }
  function position() {
    if (host.hidden || !anchor) return;
    const viewport = window.visualViewport;
    const style = getComputedStyle(host);
    const inset = side => parseFloat(style.getPropertyValue("--safe-" + side)) || 0;
    const left = (viewport?.offsetLeft || 0) + inset("left") + 6;
    const top = (viewport?.offsetTop || 0) + inset("top") + 6;
    const right = (viewport?.offsetLeft || 0) + (viewport?.width || innerWidth) - inset("right") - 6;
    const bottom = (viewport?.offsetTop || 0) + (viewport?.height || innerHeight) - inset("bottom") - 6;
    host.style.maxWidth = Math.max(0, right - left) + "px";
    host.style.maxHeight = Math.max(0, bottom - top) + "px";
    const width = host.offsetWidth;
    const height = host.offsetHeight;
    const preferred = anchor.y + height <= bottom ? anchor.y : anchor.y - height;
    const x = Math.max(left, Math.min(anchor.x - 20, right - width));
    const y = Math.max(top, Math.min(preferred, bottom - height));
    host.style.left = x + "px";
    host.style.top = y + "px";
  }
  function paint() {
    const m = message(target);
    if (!m) {
      close();
      return;
    }
    const pinned = c().pinMessage === m.id;
    const writable = editable();
    const actions = [
      ["reply", "reply", "Ответить", writable && m.side !== "note"],
      ["edit", "edit", "Изменить", writable],
      [
        "pin",
        "pin",
        pinned ? "Открепить" : "Закрепить",
        writable && m.side !== "note",
      ],
      ["save-file", "download", "Сохранить как…", messageFiles(m).length>0],
      ["copy", "copy", "Копировать текст", !!m.text],
      ["forward", "forward", "Переслать", writable && m.side !== "note"],
      ["delete", "trash", "Удалить", writable],
      ["select", "select", "Выделить", true],
    ];
    host.dataset.channel=c()?.channel || "";
    const reaction = (e) =>
      `<button type="button" data-reaction="${e}" aria-label="Реакция ${e}" aria-pressed="${m.reaction === e}">${e === "❤️‍🔥" ? '<span class="burning-heart emoji-glyph" aria-hidden="true">🔥</span>' : emojiText(e)}</button>`;
    const when = dayKey(m.at) === dayKey(Date.now()) ? "сегодня" : date(m.at);
    const reactions = writable ? `<div class="reaction-tray" role="group" aria-label="Реакции BeChat">${quick.map(reaction).join("")}<button type="button" class="more-reactions" data-menu="expand" aria-label="Ещё реакции" aria-expanded="${expanded}">${icon("down")}</button>${expanded ? `<div class="reaction-extra">${extra.map(reaction).join("")}</div>` : ""}</div>` : "";
    host.innerHTML = `${reactions}
  <div class="message-menu-sheet">${actions.map(([a, i, t, ok]) => `<button type="button" data-menu="${a}" ${ok ? "" : "disabled"}>${icon(i)}<span>${t}</span></button>`).join("")}<div class="message-menu-time">${(m.side === "out" && deliveryIcon(m.status)) || icon("clock")}<time datetime="${esc(m.at)}">${when} в ${time(m.at)}</time></div></div>`;
    position();
  }
  function show(el, x, y, fromTouch = false, fileId = "") {
    const mid = el.closest("[data-mid]")?.dataset.mid;
    if (!message(mid)) return;
    close();
    if (fromTouch) ignoreTouchClick = true;
    origin = el;
    target = mid;
    attachmentTarget = fileId;
    host.dataset.chat = active;
    host.toggleAttribute("data-touch", fromTouch);
    anchor = { x, y, scrollTop: thread.scrollTop };
    host.style.left = "0px";
    host.style.top = "0px";
    host.hidden = false;
    el.classList.add("context-active");
    paint();
    if (motion && !reducedMotion.matches) {
      host.getAnimations().forEach(animation=>animation.cancel());
      host.animate([{opacity:0,translate:"0 5px",scale:".97"},{opacity:1,translate:"0",scale:"1"}],
        {duration:155,easing:"cubic-bezier(.2,.8,.2,1)"});
    }
    host
      .querySelector(".message-menu-sheet button:not(:disabled)")
      ?.focus({ preventScroll: true });
  }
  function resetSelection() {
    selected.clear();
    selectedChat = "";
    document.querySelector(".selection-bar")?.remove();
    document
      .querySelectorAll(".msg-selected")
      .forEach((el) => el.classList.remove("msg-selected"));
  }
  function sync() {
    if (!host.hidden && (host.dataset.chat !== active || !origin.isConnected || !message(target))) {
      const replacement = host.dataset.chat === active && bubble(target);
      close();
      replacement?.focus?.({ preventScroll: true });
    }
    if (selectedChat !== active) {
      resetSelection();
      return;
    }
    for (const id of selected) if (!message(id)) selected.delete(id);
    document.querySelector(".selection-bar")?.remove();
    if (!selected.size) return;
    document
      .querySelectorAll("#thread [data-mid]")
      .forEach((el) =>
        el.classList.toggle("msg-selected", selected.has(el.dataset.mid)),
      );
    $("#chathead").insertAdjacentHTML(
      "afterend",
      `<div class="selection-bar"><b>Выбрано: ${selected.size}</b><button type="button" data-selection="copy">${icon("copy")}Копировать</button><button type="button" data-selection="cancel" aria-label="Снять выделение">${icon("close")}</button></div>`,
    );
  }
  function toggle(mid) {
    selectedChat = active;
    if (selected.has(mid)) {
      selected.delete(mid);
      bubble(mid)?.closest(".msg").classList.remove("msg-selected");
    } else selected.add(mid);
    sync();
  }
  async function copyText(text) {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      toast("Текст скопирован");
    } catch {
      modal(
        "Копировать текст",
        '<label class="formfield"><span>Нажмите Ctrl+C или выберите «Копировать»</span><textarea readonly id="copy-message-text"></textarea></label>',
      );
      const field = $("#copy-message-text");
      field.value = text;
      field.focus();
      field.select();
    }
  }
  async function change(chatId, mid, op, value) {
    const chat = state.chats.find((x) => x.id === chatId),
      m = chat?.messages.find((m) => m.id === mid);
    if (!m || !editable()) return;
    {
      await api("chats/" + encodeURIComponent(chatId) + "/messages", "PATCH", {
        id: mid,
        op,
        value,
      });
      await refresh();
    }
    render(false);
  }
  function editMessage(chatId, m) {
    modal(
      "Изменить текст в BeChat",
      `<form id="message-edit">${area("Текст сообщения", "text", m.text)}<p class="minor">Правка будет видна вам в истории BeChat.</p><button class="primary mspace" type="submit">Сохранить</button></form>`,
    );
    const form = $("#message-edit");
    form.querySelector("textarea").focus();
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      const v = form.elements.text.value.trim();
      if (!v) {
        toast("Введите текст");
        return;
      }
      guarded(async () => {
        await change(chatId, m.id, "edit", v);
        closeModal();
      });
    });
  }
  function confirmHide(chatId, m) {
    modal(
      "Удалить сообщение?",
      `<p>Сообщение будет скрыто в вашей истории BeChat.</p><div class="message-confirm"><button type="button" data-act="close">Отмена</button><button type="button" class="primary" id="message-hide">Удалить у меня</button></div>`,
    );
    $("#message-hide").onclick = () =>
      guarded(async () => {
        await change(chatId, m.id, "hide", true);
        closeModal();
      });
  }
  async function forward(m) {
    const source = active, session = token;
    const choices = state.chats.filter((x) => x.id !== source && !x.archived && !x.readOnly && !(m.file && x.channel==="SMS"));
    modal(
      "Переслать в диалог",
      choices.length ? recipientPicker(choices.map(
          (x) =>
            `<button type="button" class="modalbtn" data-destination="${esc(x.id)}">${avatar(x)}<span>${esc(x.name)}<small>${esc(x.channel)}</small></span></button>`,
        )) : '<p class="minor">Нет других доступных диалогов.</p>',
    );
    const destButtons = $("#modalbody").querySelectorAll("[data-destination]");
    for (const b of destButtons)
      b.onclick = () =>
        guarded(async () => {
          destButtons.forEach((el) => (el.disabled = true));
          try {
            let file = null;
            if (m.file) {
              const f = m.file;
              let blob;
              {
                const res = await fetch(
                  scopedPath("/api/files/" + encodeURIComponent(f.id)),
                  { headers: { Authorization: "Bearer " + token } },
                );
                if (!res.ok) throw Error("Не удалось получить вложение");
                blob = await res.blob();
              }
              if (!blob) throw Error("Вложение недоступно");
              file = new File([blob], f.name, { type: f.type || blob.type });
            }
            if (!b.isConnected || !$("#modal").open || active!==source || session!==token) return;
            const dest = b.dataset.destination;
            const chat=state.chats.find(x=>x.id===dest);
            if (!chat || chat.archived || chat.readOnly) throw Error("Диалог больше недоступен");
            const saved=modeDrafts[dest+"|false"];
            if (saved?.attachment || saved?.reply)
              throw Error("В выбранном чате есть вложение или ответ. Завершите черновик перед пересылкой.");
            const txt = [drafts[dest], m.text].filter(Boolean).join("\n\n");
            if (txt.length > 4000)
              throw Error("В черновике недостаточно места для пересылки");
            closeModal();
            openChat(dest);
            drafts[dest] = txt;
            attachment = file;
            renderCompose();
            $("#draft")?.focus();
            toast("Пересылка подготовлена к отправке");
          } finally {
            destButtons.forEach((el) => (el.disabled = false));
          }
        });
  }
  host.addEventListener("pointermove", (e) => {
    if (e.pointerType === "mouse" || e.pointerType === "pen") host.removeAttribute("data-touch");
  });
  host.addEventListener("click", (e) =>
    guarded(async () => {
      const button = e.target.closest("button");
      if (!button || button.disabled) return;
      if (button.dataset.menu === "expand") {
        expanded = !expanded;
        paint();
        host.querySelector("[data-menu=expand]")?.focus();
        return;
      }
      const m = message(target),
        chatId = active;
      if (!m) return close();
      const action = button.dataset.menu,
        reaction = button.dataset.reaction;
      const files=messageFiles(m);
      const file=files.find(item=>item.id===attachmentTarget)||(files.length===1?files[0]:null);
      close(true);
      if (action==="save-file") {
        if (file) return activateAttachment(file.id,null,true);
        modal("Сохранить как…",files.map(item=>'<button class="modalbtn" type="button" data-save-choice="'+esc(item.id)+'">'+icon("download")+esc(item.name)+'</button>').join(""),"file-save-options");
        for (const option of $("#modalbody").querySelectorAll("[data-save-choice]")) {
          option.onclick=()=>guarded(()=>activateAttachment(option.dataset.saveChoice,null,true));
        }
        return;
      }
      if (reaction) {
        await change(
          chatId,
          m.id,
          "reaction",
          m.reaction === reaction ? "" : reaction,
        );
        return;
      }
      if (action === "reply") {
        selectDraft(active,false);
        reply = replyDraft(m);
        renderCompose();
        $("#draft")?.focus();
      }
      if (action === "edit") editMessage(chatId, m);
      if (action === "copy") await copyText(m.text);
      if (action === "pin")
        await patch({ pinMessage: c().pinMessage === m.id ? "" : m.id });
      if (action === "forward") await forward(m);
      if (action === "delete") confirmHide(chatId, m);
      if (action === "select") toggle(m.id);
    }),
  );
  const thread = $("#thread");
  thread.addEventListener("contextmenu", (e) => {
    const el = e.target.closest(".bubble");
    if (el) {
      e.preventDefault();
      clearTimeout(touchTimer);
      const file=e.target.closest("[data-file]") || e.target.closest(".picture-tile")?.querySelector("[data-file]");
      show(el,e.clientX,e.clientY,e.pointerType==="touch" || touchPoint!==null,file?.dataset.file);
    }
  });
  thread.addEventListener("keydown", (e) => {
    const el = e.target.closest(".bubble");
    if (!el || e.defaultPrevented) return;
    const contextKey = e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey);
    const enter = e.key === "Enter" && e.target === el && !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey;
    if (!contextKey && !enter) return;
    e.preventDefault();
    if (e.repeat) return;
    const r = el.getBoundingClientRect();
    show(el, r.left + 20, r.top + 15);
  });
  function cancelHold() {
    clearTimeout(touchTimer);
    touchPoint = null;
  }
  thread.addEventListener("pointerdown", (e) => {
    if (e.pointerType !== "touch") return;
    cancelHold();
    const el = e.target.closest(".bubble");
    if (!el) return;
    touchPoint = { x: e.clientX, y: e.clientY };
    touchTimer = setTimeout(() => show(el, e.clientX, e.clientY, true), 520);
  });
  thread.addEventListener("pointermove", (e) => {
    if (
      touchPoint &&
      Math.hypot(e.clientX - touchPoint.x, e.clientY - touchPoint.y) > 9
    )
      cancelHold();
  });
  for (const event of ["pointerup", "pointercancel"])
    thread.addEventListener(event, cancelHold);
  thread.addEventListener(
    "click",
    (e) => {
      const row = e.target.closest("[data-mid]");
      if (!row) return;
      if (!host.hidden || selected.size) {
        e.stopImmediatePropagation();
        e.preventDefault();
        if (host.hidden) toggle(row.dataset.mid);
        return;
      }
      if (e.target.closest(".message-reaction") && editable()) {
        guarded(() => change(active, row.dataset.mid, "reaction", ""));
        e.stopPropagation();
      }
    },
    true,
  );
  document.addEventListener("pointerdown", (e) => {
    ignoreTouchClick = false;
    if (!host.hidden && !host.contains(e.target)) close();
  }, true);
  // The press that opens the menu can release over one of its new buttons.
  document.addEventListener("mousedown", (e) => {
    if (ignoreTouchClick) e.preventDefault();
  }, true);
  document.addEventListener("click", (e) => {
    if (!ignoreTouchClick || (e.detail === 0 && e.pointerType !== "touch")) return;
    ignoreTouchClick = false;
    e.preventDefault();
    e.stopImmediatePropagation();
  }, true);
  document.addEventListener("keydown", (e) => {
    if (host.hidden) {
      if (selected.size && e.key === "Escape" && !$("#modal").open) {
        e.preventDefault();
        resetSelection();
      }
      return;
    }
    if (e.key === "Escape") {
      e.preventDefault();
      close(true);
      return;
    }
    if (!host.contains(e.target)) return;
    const buttons = [...host.querySelectorAll("button:not(:disabled)")];
    if (e.key === "Tab") {
      const boundary = e.shiftKey ? buttons[0] : buttons.at(-1);
      if (e.target === boundary) close(true);
      return;
    }
    if (
      ![
        "ArrowDown",
        "ArrowUp",
        "ArrowLeft",
        "ArrowRight",
        "Home",
        "End",
      ].includes(e.key)
    )
      return;
    e.preventDefault();
    const i = buttons.indexOf(document.activeElement);
    buttons[
      e.key === "Home"
        ? 0
        : e.key === "End"
          ? buttons.length - 1
          : (i +
              (["ArrowUp", "ArrowLeft"].includes(e.key) ? -1 : 1) +
              buttons.length) %
            buttons.length
    ].focus();
  });
  document.addEventListener("click", (e) => {
    const act = e.target.closest("[data-selection]")?.dataset.selection;
    if (act === "copy") {
      const txt = c()
        .messages.filter((m) => selected.has(m.id))
        .map(preview)
        .join("\n");
      guarded(() => copyText(txt));
    }
    if (act === "cancel") resetSelection();
  });
  thread.addEventListener(
    "scroll",
    () => {
      cancelHold();
      if (!host.hidden && anchor.scrollTop !== thread.scrollTop) close();
    },
    { passive: true },
  );
  window.addEventListener("resize", position);
  window.visualViewport?.addEventListener("resize", position);
  window.visualViewport?.addEventListener("scroll", position);
  window.addEventListener("blur", () => close());
  return { sync };
})();
