"use strict";
const BeChatPhotoViewer = (() => {
  const dialog = document.getElementById("photo-viewer");
  const title = document.getElementById("photo-title");
  const surface = document.getElementById("photo-surface");
  const image = surface.querySelector("img");
  const status = dialog.querySelector(".photo-status");
  const rotate = document.getElementById("photo-rotate");
  const smaller = document.getElementById("photo-smaller");
  const larger = document.getElementById("photo-larger");
  const save = document.getElementById("photo-save");
  const points = new Map();
  let view;
  const maxZoom = 6;

  function draw() {
    const horizontal = Math.max(0, ((view.angle%180 ? view.height : view.width) * view.zoom - surface.clientWidth) / 2);
    const vertical = Math.max(0, ((view.angle%180 ? view.width : view.height) * view.zoom - surface.clientHeight) / 2);
    view.x = Math.min(horizontal, Math.max(-horizontal, view.x));
    view.y = Math.min(vertical, Math.max(-vertical, view.y));
    image.style.transform = "translate3d(" + view.x + "px," + view.y + "px,0) rotate(" + view.angle + "deg) scale(" + view.zoom + ")";
    surface.classList.toggle("zoomed", view.zoom > 1);
    rotate.disabled = image.hidden;
    smaller.disabled = image.hidden || view.zoom <= 1;
    larger.disabled = image.hidden || view.zoom >= maxZoom;
  }

  function fit() {
    if (!view?.naturalWidth || !surface.clientWidth || !surface.clientHeight) return;
    const { naturalWidth, naturalHeight } = view;
    const target = view.profile && !view.thumbnail ? Math.max(1, 580 / Math.max(naturalWidth, naturalHeight)) : 1;
    const turned=view.angle%180!==0;
    const scale = Math.min(target, surface.clientWidth / (turned?naturalHeight:naturalWidth),
      surface.clientHeight / (turned?naturalWidth:naturalHeight));
    view.width = naturalWidth * scale;
    view.height = naturalHeight * scale;
    image.style.width = view.width + "px";
    image.style.height = view.height + "px";
    draw();
  }

  function zoomTo(zoom, pointer) {
    if (!view || image.hidden) return;
    zoom = Math.min(maxZoom, Math.max(1, zoom));
    if (pointer) {
      const bounds = surface.getBoundingClientRect();
      const x = pointer.clientX - bounds.left - bounds.width / 2;
      const y = pointer.clientY - bounds.top - bounds.height / 2;
      view.x = x - (x - view.x) * zoom / view.zoom;
      view.y = y - (y - view.y) * zoom / view.zoom;
    }
    view.zoom = zoom;
    draw();
  }

  function cleanup() {
    if (!view) return;
    view.abort.abort();
    if (view.objectUrl) URL.revokeObjectURL(view.objectUrl);
    view = undefined;
    points.clear();
    image.hidden = true;
    image.removeAttribute("src");
    save.hidden = true;
    save.removeAttribute("href");
    surface.classList.remove("zoomed", "dragging");
    surface.removeAttribute("aria-busy");
  }

  function close() {
    if (dialog.open) dialog.close();
    cleanup();
  }

  async function display(current, src, thumbnail) {
    if (!src || view !== current) return;
    const decoded = new Image();
    decoded.src = src;
    await decoded.decode();
    if (view !== current) return;
    Object.assign(current, { naturalWidth: decoded.naturalWidth, naturalHeight: decoded.naturalHeight, thumbnail });
    image.src = src;
    image.hidden = false;
    fit();
    return src;
  }

  async function open({ name, filename, source, full }) {
    cleanup();
    const current = view = { abort: new AbortController(), profile: Boolean(full), angle: 0, zoom: 1, x: 0, y: 0 };
    title.textContent = name;
    title.title = name;
    image.alt = name;
    save.download = filename;
    status.textContent = "Загружаем фото…";
    surface.setAttribute("aria-busy","true");
    rotate.disabled = smaller.disabled = larger.disabled = true;
    if (!dialog.open) dialog.showModal();

    let src;
    if (full) {
      const result = await full(current.abort.signal).catch(() => null);
      if (view !== current) return;
      if (result?.blob) {
        const candidate = URL.createObjectURL(result.blob);
        try {
          src = await display(current,candidate,!result.large);
          if (src) current.objectUrl=candidate;
        } catch {}
        if (!src) URL.revokeObjectURL(candidate);
      }
    }
    if (!src && view===current) {
      try { src=await display(current,await source,Boolean(full)); } catch {}
    }
    if (view !== current) return;
    surface.removeAttribute("aria-busy");
    status.textContent = src ? (current.thumbnail ? "Сохранённая копия фото" : "") : "Фото недоступно";
    if (src) {
      save.href = src;
      save.hidden = false;
    }
  }

  dialog.addEventListener("close", () => { if (!dialog.open) cleanup(); });
  document.getElementById("photo-close").addEventListener("click", close);
  function rotatePhoto() {
    if (!view || image.hidden) return;
    view.angle=(view.angle+90)%360;
    view.x=view.y=0;
    fit();
  }
  rotate.addEventListener("click",rotatePhoto);
  smaller.addEventListener("click", () => zoomTo(view.zoom / 1.4));
  larger.addEventListener("click", () => zoomTo(view.zoom * 1.4));
  surface.addEventListener("click", event => { if (event.target === surface) close(); });
  image.addEventListener("dblclick", event => zoomTo(view.zoom > 1 ? 1 : 2, event));
  surface.addEventListener("wheel", event => {
    if (image.hidden || !event.deltaY) return;
    event.preventDefault();
    zoomTo(view.zoom * (event.deltaY < 0 ? 1.15 : 1 / 1.15), event);
  }, { passive: false });
  dialog.addEventListener("keydown", event => {
    if (event.key === "+" || event.key === "=") zoomTo(view.zoom * 1.4);
    else if (event.key === "-") zoomTo(view.zoom / 1.4);
    else if (!event.ctrlKey && !event.metaKey && ["r","к"].includes(event.key.toLowerCase())) rotatePhoto();
    else if (event.key === "0") zoomTo(1);
    else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s" && !save.hidden) save.click();
    else return;
    event.preventDefault();
  });

  function point(event) { return { clientX: event.clientX, clientY: event.clientY }; }
  function distance(a, b) { return Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY); }
  surface.addEventListener("pointerdown", event => {
    if (image.hidden || event.button !== 0 || points.size >= 2 || (event.target !== image && !points.size)) return;
    points.set(event.pointerId, point(event));
    image.setPointerCapture(event.pointerId);
    surface.classList.toggle("dragging", view.zoom > 1);
  });
  surface.addEventListener("pointermove", event => {
    if (!view || !points.has(event.pointerId)) return;
    const previous = points.get(event.pointerId), next = point(event);
    points.set(event.pointerId, next);
    if (points.size === 2) {
      const other = [...points].find(([id]) => id !== event.pointerId)[1];
      const prior = distance(previous, other);
      if (prior > 0) zoomTo(view.zoom * distance(next, other) / prior, {
        clientX: (next.clientX + other.clientX) / 2, clientY: (next.clientY + other.clientY) / 2,
      });
    } else if (view.zoom > 1) {
      view.x += next.clientX - previous.clientX;
      view.y += next.clientY - previous.clientY;
      draw();
    }
  });
  surface.addEventListener("lostpointercapture", event => {
    points.delete(event.pointerId);
    if (!points.size) surface.classList.remove("dragging");
  });
  new ResizeObserver(fit).observe(surface);
  return { open, close };
})();
