"use strict";
function previewType(file) {
  const ext = file.name?.split(".").at(-1).toLowerCase();
  if (["pdf","docx","xls","xlsx","xlsm","xlsb","xlt","xltx","xltm","ods","csv"].includes(ext)) return ext;
  return (
    {
      "application/pdf": "pdf",
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document":
        "docx",
    }[file.mime || file.type] || ""
  );
}
function playableType(file) {
  if (file.kind === "video" || /^video\/(mp4|webm)$/.test(file.mime || "")) return "video";
  if (file.kind === "audio" || file.kind === "music") return "audio";
  return "";
}

const reader = document.querySelector("#file-preview"),
  scrollPane = document.querySelector("#viewer-scroll"),
  paperTray = document.querySelector("#viewer-content"),
  notice = document.querySelector("#viewer-status"),
  pageInput = document.querySelector("#viewer-page"),
  viewerClose = document.querySelector("#viewer-close"),
  viewerRetry = document.querySelector("#viewer-retry");
const bookControls=document.querySelector("#workbook-controls"),
  sheetPicker=document.querySelector("#workbook-sheet"), sheetSearch=document.querySelector("#workbook-search");
let opened = null;
// The visible canvas and the browser's accessibility tree share the same source page.
function readableDocumentText() {
  const text = document.createElement("p");
  text.className = "viewer-readable-text";
  return text;
}
async function setReadableDocumentText(element, content, fallback) {
  let text = "";
  try {
    text = (await content).map(item => item.str ? item.str + (item.hasEOL ? "\n" : " ") : "")
      .join("").trim();
  } catch {
    // The canvas can still be readable when there is no extractable text.
  }
  if (element.isConnected) element.textContent = text || fallback;
}
function currentPreview(session) {
  return opened === session && reader.open;
}
function readerState(s, page, count, zoom) {
  if (!currentPreview(s)) return;
  s.page = page;
  s.count = count;
  s.zoom = zoom;
  if (document.activeElement !== pageInput) pageInput.value = page;
  pageInput.max = count;
  pageInput.disabled = false;
  document.querySelector("#viewer-total").textContent = "/ " + count;
  document.querySelector("#viewer-scale").textContent =
    Math.round(zoom * 100) + "%";
  for (const [action, disabled] of [
    ["prev", page <= 1],
    ["next", page >= count],
    ["minus", zoom <= 0.2],
    ["plus", zoom >= 3],
    ["fit", false],
  ])
    reader.querySelector('[data-view="' + action + '"]').disabled = disabled;
  notice.hidden = true;
}
function readerNotice(message, { askPassword = false, retry, loading = false } = {}) {
  notice.hidden = false;
  notice.classList.toggle("loading-label",loading);
  notice.querySelector("p").textContent = message;
  const form = document.querySelector("#viewer-password");
  form.hidden = !askPassword;
  if (!retry && document.activeElement === viewerRetry) viewerClose.focus();
  viewerRetry.hidden = !retry;
  viewerRetry.onclick = retry || null;
  if (askPassword) {
    form.elements.password.value = "";
    form.elements.password.focus();
  }
}
function disposePreview(restoreFocus = true) {
  const s = opened;
  opened = null;
  if (!s) return;
  s.abort.abort();
  s.cleanup?.();
  paperTray.replaceChildren();
  paperTray.removeAttribute("style");
  paperTray.className = "";
  bookControls.hidden=true;
  sheetPicker.replaceChildren();
  sheetSearch.reset();
  sheetSearch.querySelector("output").textContent="";
  document.querySelector("#viewer-password").reset();
  viewerRetry.onclick = null;
  if (restoreFocus) s.opener?.focus({ preventScroll: true });
}
function closeFilePreview(restoreFocus = true) {
  if (reader.open) reader.close();
  disposePreview(restoreFocus);
}
function currentFileLink(file) {
  const fresh = c()?.messages.flatMap(messageFiles).find(item => item.id === file.id);
  return fresh?.download || file.download;
}
function downloadFile(url, name) {
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
}
function downloadBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  downloadFile(url, name);
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}
async function openFilePreview(file, opener) {
  const media = playableType(file);
  if (!media && window.webkit?.messageHandlers?.bechatIdentity && file.id && /\.(pdf|docx)$/i.test(file.name)) {
    window.webkit.messageHandlers.bechatIdentity.postMessage({type:"document",id:file.id,name:file.name});
    return;
  }
  const kind = media || previewType(file);
  if (!kind) return;
  const workbook = /^(xls[xmb]?|xlt[xm]?|ods|csv)$/.test(kind);
  if (opened) disposePreview(false);
  const s = {
    file,
    opener,
    media,
    page: 1,
    count: 0,
    zoom: 1,
    abort: new AbortController(),
  };
  opened = s;
  if (media) reader.dataset.media = media;
  else delete reader.dataset.media;
  reader.querySelector("footer").hidden = Boolean(media);
  const mediaLabel = { audio: "Аудио", video: "Видео" }[media];
  scrollPane.setAttribute("aria-label", mediaLabel || (workbook ? "Листы таблицы" : "Страницы документа"));
  document.querySelector("#viewer-title").textContent = file.name;
  document.querySelector(".viewer-type").textContent = (mediaLabel || kind).toUpperCase();
  pageInput.value = "";
  pageInput.disabled = true;
  document.querySelector("#viewer-total").textContent = "/ —";
  document.querySelector("#viewer-scale").textContent = "";
  reader.querySelectorAll("[data-view]").forEach((b) => (b.disabled = true));
  if (!media) readerNotice("Открываем документ…",{loading:true});
  if (!reader.open) reader.showModal();
  viewerClose.focus();
  if (media) return loadMediaPreview(s);
  if (workbook) return loadWorkbookPreview(s);
  try {
    s.blob = await attachmentBlob(file, s.abort.signal);
    if (!currentPreview(s)) return;
    const bytes = await s.blob.arrayBuffer();
    if (!currentPreview(s)) return;
    if (kind === "pdf") await openPdf(s, bytes);
    else openDocx(s, bytes);
  } catch (e) {
    if (currentPreview(s)) {
      readerNotice(
        e.name === "InvalidPDFException"
          ? "PDF повреждён или имеет другой формат."
          : e.message || "Не удалось открыть документ.",
      );
    }
  }
}
async function loadWorkbookPreview(s) {
  const { file, opener } = s;
  const retry = () => {
    if (currentPreview(s)) void openFilePreview(file, opener);
  };
  const failed = () => readerNotice("Предпросмотр таблицы временно недоступен.", { retry });
  try {
    const response = await fetch(scopedPath("/api/workbook/" + encodeURIComponent(file.id)), {
      headers: { Authorization: "Bearer " + token },
      signal: s.abort.signal,
    });
    if (!currentPreview(s)) return;
    if (!response.ok) {
      if (response.status >= 500 || [408, 429].includes(response.status)) return failed();
      const problem = await response.json().catch(() => null);
      if (currentPreview(s)) {
        const message = typeof problem?.error === "string" && problem.error
          ? problem.error : "Не удалось открыть таблицу. Оригинал можно скачать.";
        readerNotice(message);
      }
      return;
    }
    const header = (response.headers.get("x-workbook-sheets") || "").replaceAll("-", "+").replaceAll("_", "/");
    const names = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(header), char => char.charCodeAt(0))));
    if (!Array.isArray(names) || !names.every(name => typeof name === "string")) return failed();
    const bytes = await response.arrayBuffer();
    if (!currentPreview(s)) return;
    s.sheetNames = names;
    await openPdf(s, bytes);
  } catch {
    if (currentPreview(s)) failed();
  }
}
async function loadMediaPreview(s, useTicket = true) {
  if (!currentPreview(s)) return;
  const { media, file } = s;
  paperTray.className = "viewer-media";
  readerNotice(media === "video" ? "Загружаем видео…" : "Загружаем аудио…",{loading:true});
  try {
    const link = useTicket && currentFileLink(file);
    let source, objectUrl;
    if (link) {
      const url = new URL(link, document.baseURI);
      url.searchParams.set("inline", "1");
      source = url.href;
    } else {
      const blob = await attachmentBlob(file, s.abort.signal);
      if (!currentPreview(s)) return;
      s.blob = blob;
      source = objectUrl = URL.createObjectURL(blob);
    }

    const player = document.createElement(media);
    player.controls = true;
    player.preload = "metadata";
    player.setAttribute("aria-label", file.name);
    if (media === "video") player.playsInline = true;
    s.cleanup = () => {
      player.pause();
      player.removeAttribute("src");
      player.load();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
    player.addEventListener("loadedmetadata", () => {
      if (currentPreview(s)) notice.hidden = true;
    }, { once: true });
    player.addEventListener("error", () => {
      if (!currentPreview(s)) return;
      if (link) {
        s.cleanup();
        s.cleanup = null;
        player.remove();
        void loadMediaPreview(s, false);
        return;
      }
      player.hidden = true;
      readerNotice("Не удалось воспроизвести файл. Его можно скачать.");
    }, { once: true });
    paperTray.replaceChildren(player);
    player.src = source;
  } catch (error) {
    if (currentPreview(s)) {
      readerNotice(error.message || "Не удалось загрузить файл", { retry: () => loadMediaPreview(s) });
    }
  }
}

function openDocx(s, bytes) {
  const frame = document.createElement("iframe");
  frame.className = "viewer-docx";
  frame.title = s.file.name;
  frame.setAttribute("sandbox", "allow-scripts");
  frame.src = "docx-frame.html";
  const channel = new MessageChannel();
  s.cleanup = () => channel.port1.close();
  channel.port1.onmessage = ({ data }) => {
    if (!currentPreview(s)) return;
    if (data.type === "state") readerState(s, data.page, data.count, data.zoom);
    if (data.type === "error") readerNotice(data.message);
    if (data.type === "close") reader.close();
  };
  s.goto = (n) => channel.port1.postMessage({ type: "page", n });
  s.setZoom = (value) => channel.port1.postMessage({ type: "zoom", value });
  frame.addEventListener(
    "load",
    () => {
      if (currentPreview(s))
        frame.contentWindow.postMessage({ type: "open-docx", bytes }, "*", [
          channel.port2,
          bytes,
        ]);
    },
    { once: true },
  );
  paperTray.style.height = "100%";
  paperTray.replaceChildren(frame);
}
async function openPdf(s, bytes) {
  const pdfjs = await import("./assets/pdf-reader.js");
  if (!currentPreview(s)) return;
  const resources = new URL("assets/", document.baseURI).href;
  pdfjs.GlobalWorkerOptions.workerSrc = resources + "pdf-worker.js";
  const loading = pdfjs.getDocument({
    data: bytes,
    cMapUrl: resources,
    cMapPacked: true,
    standardFontDataUrl: resources,
    wasmUrl: resources,
    iccUrl: resources,
    isEvalSupported: false,
    enableXfa: false,
    maxImageSize: 32 * 1024 * 1024,
  });
  loading.onPassword = (resume, reason) => {
    if (currentPreview(s)) {
      s.unlock = resume;
      readerNotice(
        reason === 2
          ? "Пароль не подошёл. Попробуйте ещё раз."
          : "Для просмотра PDF введите пароль.",
        { askPassword: true },
      );
    }
  };
  let observer,
    resize,
    raf = 0;
  const sheets = [],
    visible = new Set();
  s.cleanup = () => {
    observer?.disconnect();
    resize?.disconnect();
    cancelAnimationFrame(raf);
    for (const sheet of sheets) sheet.task?.cancel();
    loading.destroy().catch(() => {});
  };
  const doc = await loading.promise;
  if (!currentPreview(s)) return;
  if(s.sheetNames) return openWorkbook(s,doc,pdfjs);
  const first = await doc.getPage(1);
  if (!currentPreview(s)) return;
  const base = first.getViewport({ scale: 96 / 72 });
  let mode = "fit",
    scale = 1,
    largest = base.width,
    usable = 0;
  paperTray.className = "pdf-pages";
  function dimensions(item) {
    item.el.style.width = Math.round(item.w * scale) + "px";
    item.el.style.height = Math.round(item.h * scale) + "px";
  }
  function trayWidth() {
    paperTray.style.width =
      Math.max(scrollPane.clientWidth, Math.ceil(largest * scale) + 24) + "px";
  }
  function getTop(el) {
    return (
      scrollPane.scrollTop +
      el.getBoundingClientRect().top -
      scrollPane.getBoundingClientRect().top
    );
  }
  function goto(n) {
    if (!currentPreview(s)) return;
    const sheet = sheets[Math.max(0, Math.min(n - 1, sheets.length - 1))];
    if (sheet) scrollPane.scrollTop = getTop(sheet.el) - 12;
  }
  function sync() {
    if (!currentPreview(s)) return;
    let a = 0,
      b = sheets.length - 1;
    while (a < b) {
      const n = Math.ceil((a + b) / 2);
      if (
        getTop(sheets[n].el) <=
        scrollPane.scrollTop + Math.min(120, scrollPane.clientHeight / 3)
      )
        a = n;
      else b = n - 1;
    }
    readerState(
      s,
      scrollPane.scrollTop > 0 &&
        scrollPane.scrollTop + scrollPane.clientHeight >=
          scrollPane.scrollHeight - 2
        ? sheets.length
        : a + 1,
      sheets.length,
      scale,
    );
  }
  function release(item) {
    item.seq++;
    item.task?.cancel();
    item.task = null;
    item.el.replaceChildren();
    item.drawn = 0;
  }
  async function draw(item) {
    if (!currentPreview(s) || item.drawn === scale) return;
    release(item);
    const seq = item.seq,
      at = scale;
    item.drawn = at;
    try {
      const page = await doc.getPage(item.n);
      if (!currentPreview(s) || seq !== item.seq) return;
      const size = page.getViewport({ scale: 96 / 72 });
      item.w = size.width;
      item.h = size.height;
      largest = Math.max(largest, item.w);
      dimensions(item);
      trayWidth();
      const view = page.getViewport({ scale: (at * 96) / 72 }),
        density = Math.min(
          devicePixelRatio || 1,
          2,
          8192 / Math.max(view.width, view.height),
          Math.sqrt(8500000 / (view.width * view.height)),
        );
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.ceil(view.width * density));
      canvas.height = Math.max(1, Math.ceil(view.height * density));
      canvas.setAttribute("aria-hidden", "true");
      const readable = readableDocumentText();
      item.el.replaceChildren(canvas, readable);
      item.task = page.render({
        canvas,
        canvasContext: canvas.getContext("2d"),
        viewport: view,
        transform: [density, 0, 0, density, 0, 0],
      });
      await item.task.promise;
      if (currentPreview(s) && seq === item.seq) {
        void setReadableDocumentText(
          readable, page.getTextContent().then(content => content.items), "Текст страницы недоступен.",
        );
      }
    } catch (e) {
      if (
        currentPreview(s) &&
        seq === item.seq &&
        e.name !== "RenderingCancelledException"
      ) {
        item.el.textContent = "Не удалось показать страницу " + item.n;
        item.el.style.color = "#18264b";
      }
    }
  }
  function layout(keep = true) {
    if (!currentPreview(s)) return;
    const anchor = s.page;
    usable = scrollPane.clientWidth;
    scale =
      mode === "fit"
        ? Math.min(1.6, Math.max(0.08, (usable - 24) / base.width))
        : mode;
    sheets.forEach(dimensions);
    trayWidth();
    if (keep) goto(anchor);
    visible.forEach(draw);
    sync();
  }
  for (let i = 1; i <= doc.numPages; i++) {
    const el = document.createElement("section");
    el.className = "pdf-sheet";
    el.setAttribute("aria-label", "Страница " + i);
    el.dataset.page = i;
    const item = { el, n: i, w: base.width, h: base.height, seq: 0, drawn: 0 };
    sheets.push(item);
    paperTray.append(el);
  }
  observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        const item = sheets[Number(entry.target.dataset.page) - 1];
        if (entry.isIntersecting) {
          visible.add(item);
          draw(item);
        } else {
          visible.delete(item);
          release(item);
        }
      }
    },
    { root: scrollPane, rootMargin: "350px 0px" },
  );
  s.goto = goto;
  s.setZoom = (value) => {
    mode = value;
    layout();
  };
  layout(false);
  sheets.forEach((item) => observer.observe(item.el));
  scrollPane.scrollTop = 0;
  resize = new ResizeObserver(() => {
    if (Math.abs(usable - scrollPane.clientWidth) > 1) layout();
  });
  resize.observe(scrollPane);
  scrollPane.addEventListener(
    "scroll",
    () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(sync);
    },
    { passive: true, signal: s.abort.signal },
  );
}
async function openWorkbook(s,doc,pdfjs) {
  const canvas=document.createElement("canvas"), highlight=document.createElement("div"), paper=document.createElement("section");
  paper.className="workbook-page";
  canvas.setAttribute("aria-hidden", "true");
  highlight.className="workbook-hit";
  highlight.hidden=true;
  paper.append(canvas,highlight);
  paperTray.replaceChildren(paper);
  bookControls.hidden=false;
  for(let n=1;n<=doc.numPages;n++){
    const option=document.createElement("option");option.value=String(n);
    option.textContent=s.sheetNames[n-1]||"Лист "+n;
    sheetPicker.append(option);
  }
  const count=doc.numPages, result=sheetSearch.querySelector("output");
  let serial=0,task=null,mode="fit",page,view,zoom=1,match=0,found=[],lastQuery="";
  let requestedPage = 1, usableWidth = 0;
  let readable, sheetTextRequest;
  const loadSheetText = () => sheetTextRequest ||= page.getTextContent().then(content => content.items);
  const resize = new ResizeObserver(() => {
    if (mode === "fit" && Math.abs(usableWidth - scrollPane.clientWidth) > 1) {
      void draw(requestedPage, true);
    }
  });
  const dispose=s.cleanup;
  s.cleanup = () => {
    resize.disconnect();
    task?.cancel();
    dispose();
  };
  async function draw(n, keepSearch = false) {
    requestedPage = n;
    const generation = ++serial;
    task?.cancel();
    task = null;
    if (!keepSearch) {
      sheetTextRequest = null;
      readable?.remove();
      readable = null;
      found = [];
      match = 0;
      lastQuery = "";
      highlight.hidden = true;
      result.textContent = "";
    }
    try {
      const current=await doc.getPage(n);
      if(!currentPreview(s) || generation!==serial)return;
      page=current;
      if (!readable) {
        readable = readableDocumentText();
        paper.append(readable);
        void setReadableDocumentText(readable, loadSheetText(), "Текст листа недоступен.");
      }
      const base=page.getViewport({scale:96/72});
      usableWidth = scrollPane.clientWidth;
      zoom=mode==="fit"?Math.min(1.35,Math.max(.14,(usableWidth-24)/base.width)):mode;
      view=page.getViewport({scale:zoom*96/72});
      const density=Math.min(devicePixelRatio||1,2,8192/Math.max(view.width,view.height),
        Math.sqrt(8500000/(view.width*view.height)));
      paper.style.width=Math.ceil(view.width)+"px";
      paper.style.height=Math.ceil(view.height)+"px";
      canvas.width=Math.max(1,Math.floor(view.width*density));
      canvas.height=Math.max(1,Math.floor(view.height*density));
      task=page.render({canvas,canvasContext:canvas.getContext("2d"),viewport:view,transform:[density,0,0,density,0,0]});
      await task.promise;
      if(!currentPreview(s) || generation!==serial)return;
      sheetPicker.value=String(n);
      if(!keepSearch)scrollPane.scrollTo(0,0);
      readerState(s,n,count,zoom);
      if(found.length)reveal();
    } catch (error) {
      if (currentPreview(s) && generation===serial && error.name!=="RenderingCancelledException")readerNotice("Не удалось показать этот лист");
    }
  }
  function reveal(){
    const hit=found[match], coords=pdfjs.Util.transform(view.transform,hit.transform);
    const height=Math.max(3,Math.hypot(coords[2],coords[3]));
    highlight.style.cssText="left:"+coords[4]+"px;top:"+(coords[5]-height)+"px;width:"+Math.max(3,hit.width*view.scale)+"px;height:"+height+"px";
    highlight.hidden=false;
    scrollPane.scrollTo(Math.max(0,coords[4]-scrollPane.clientWidth*.3),Math.max(0,coords[5]-scrollPane.clientHeight*.3));
    result.textContent=(match+1)+" из "+found.length;
  }
  s.goto=n=>draw(n);
  s.setZoom = value => {
    mode = value;
    void draw(requestedPage, true);
  };
  s.find=async function(query){
    if (page?.pageNumber !== requestedPage) return;
    const generation=serial;
    if(query===lastQuery && found.length) {
      match=(match+1)%found.length;
      reveal();
      return;
    }
    const local = await loadSheetText();
    if(!currentPreview(s) || serial!==generation)return;
    lastQuery=query;
    found = query ? local.filter(item => item.str?.toLocaleLowerCase("ru").includes(query)) : [];
    match=0;
    if(found.length)reveal();
    else {highlight.hidden=true;result.textContent=query?"Совпадений нет":"";}
  };
  await draw(1);
  if (currentPreview(s)) resize.observe(scrollPane);
}
sheetPicker.addEventListener("change",()=>opened?.goto?.(Number(sheetPicker.value)));
sheetSearch.addEventListener("submit",event=>{
  event.preventDefault();
  guarded(()=>opened?.find?.(sheetSearch.elements.query.value.trim().toLocaleLowerCase("ru")));
});
reader.addEventListener("cancel", event => {
  event.preventDefault();
  closeFilePreview();
});
reader.addEventListener("close", () => { if (!reader.open) disposePreview(); });
viewerClose.onclick = () => closeFilePreview();
document.querySelector("#viewer-download").onclick = () => guarded(async () => {
  const s = opened;
  if (!s) return;
  const url = currentFileLink(s.file);
  if (s.media && s.blob) return downloadBlob(s.blob, s.file.name);
  if (url) return downloadFile(url, s.file.name);
  const blob = s.blob || await attachmentBlob(s.file, s.abort.signal);
  if (currentPreview(s)) downloadBlob(blob, s.file.name);
});
document.querySelector("#viewer-password").onsubmit = (e) => {
  e.preventDefault();
  if (opened?.unlock) {
    const pw = e.target.elements.password.value;
    readerNotice("Открываем документ…",{loading:true});
    opened.unlock(pw);
  }
};
function viewAction(action) {
  const s = opened;
  if (!s?.count) return;
  if (action === "prev" || action === "next")
    s.goto(
      Math.max(1, Math.min(s.count, s.page + (action === "next" ? 1 : -1))),
    );
  else
    s.setZoom(
      action === "fit"
        ? "fit"
        : Math.min(
            3,
            Math.max(
              0.2,
              Math.round((s.zoom + (action === "plus" ? 0.25 : -0.25)) * 100) /
                100,
            ),
          ),
    );
}
reader
  .querySelectorAll("[data-view]")
  .forEach((b) => (b.onclick = () => viewAction(b.dataset.view)));
function jumpToInput() {
  const s = opened;
  if (!s?.count) return;
  const n = Math.trunc(Number(pageInput.value));
  pageInput.value = n >= 1 && n <= s.count ? n : s.page;
  s.goto(Number(pageInput.value));
}
pageInput.onchange = jumpToInput;
pageInput.onkeydown = (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    jumpToInput();
    pageInput.blur();
  }
};
reader.addEventListener("keydown", (e) => {
  if (reader.dataset.media || e.key === "Escape" || e.key === "Tab") return;
  if (e.target.matches("input, select")) return;
  const action = {
    ArrowRight: "next",
    ArrowLeft: "prev",
    "+": "plus",
    "-": "minus",
    0: "fit",
  }[e.key];
  if (action) {
    e.preventDefault();
    viewAction(action);
  }
  e.stopPropagation();
});
