"use strict";
const themes = [
  ["dark", "Тёмная BeChat", "#080e25", "#005f9e", "#4331c5", "#9ebaff"],
  ["cosmos", "Космос", "#e7f0fa", "#075cba", "#007389", "#0757a8"],
  ["cozy", "Уютная", "#e7f1ed", "#176d4f", "#08716e", "#0c654e"],
  ["pink", "Изящная", "#f7eaf0", "#aa2958", "#813eaa", "#9c2451"],
  ["summer", "Летний лес", "#eaf1e2", "#406717", "#087557", "#355c16"],
  ["neon", "Неон", "#efe9fa", "#662cba", "#a5277f", "#6428aa"],
  ["moscow", "Москва", "#e9eef6", "#9b324d", "#5547a9", "#902a44"],
  ["peach", "Студия Лебедева", "#faeee4", "#a24523", "#91355f", "#913c20"],
  ["simple", "Простая", "#f0f3f7", "#315e9e", "#454c79", "#2c5591"],
  ["jade", "Нефрит", "#10201b", "#0d7053", "#12616c", "#80e3bb"],
  ["iris", "Ирис", "#21192d", "#6936ba", "#a52b79", "#dbb9ff"],
  ["berry", "Ягода", "#281621", "#ac2d55", "#792b9c", "#ffaccd"],
  ["lime", "Лайм", "#1a2516", "#52701a", "#19704c", "#c5e886"],
  ["ocean", "Океан", "#101f32", "#065db5", "#006e85", "#91d2ff"],
  ["amber", "Янтарь", "#2a1e15", "#a0481b", "#98406c", "#ffd29d"],
  ["graphite", "Графит", "#1c2028", "#415c8c", "#565189", "#b3c9f8"],
  ["teal", "Бирюза", "#13262a", "#08716f", "#2952a8", "#93ece6"],
  ["coral", "Коралл", "#291b1c", "#a93e35", "#933567", "#ffb9ab"],
].map(([id,label,base,from,to,accent], index) => {
  const dark = index===0 || index>=9;
  return {id,label,base,from,to,accent,dark,ink:dark ? "#f5f7ff" : "#182435",
    group:index<2 ? 0 : dark ? 2 : 1};
});
let priorTheme;
function palette(t) {
  const build = document.documentElement.dataset.build;
  const pattern = `/assets/wallpaper/${t.id}.webp` + (build ? `?build=${encodeURIComponent(build)}` : "");
  return {
    "--chat-bg": t.base,
    "--theme-color": t.from,
    "--theme-accent": t.accent,
    "--chat-out": `linear-gradient(112deg in srgb, ${t.from}, ${t.to})`,
    "--chat-out-ink": "#ffffff",
    "--chat-out-muted": "#eef5ff",
    "--chat-in": t.dark ? `color-mix(in srgb,${t.base} 86%,#858ca5)` :
      `color-mix(in srgb,${t.base} 78%,#fff)`,
    "--chat-ink": t.ink,
    "--chat-pattern": `url("${pattern}")`,
    "--chat-pattern-opacity": t.id === "simple" ? ".035" : t.dark ? ".055" : ".085",
  };
}
function reportBeChatTheme() {
  const crmOrigin = window.BECHAT_CONFIG?.crmOrigin;
  if (!crmOrigin || parent === window || new URLSearchParams(location.search).get("embed") !== "1") return;
  const theme = themes.find((t) => t.id === document.documentElement.dataset.chatTheme);
  if (theme) parent.postMessage({type: "bechat:theme", background: theme.base, ink: theme.ink}, crmOrigin);
}
function setBeChatTheme(value, persist = false) {
  const fallback = {
    light: "cosmos",
    classic: "summer",
    day: "cosmos",
    night: "graphite",
    tinted: "ocean",
  };
  const theme =
    themes.find((t) => t.id === (fallback[value] || value)) || themes[0];
  const root = document.documentElement;
  root.dataset.theme = theme.dark ? "dark" : "light";
  root.dataset.chatTheme = theme.id;
  for (const [name, value] of Object.entries(palette(theme)))
    root.style.setProperty(name, value);
  document.querySelector('meta[name="theme-color"]').content = theme.base;
  reportBeChatTheme();
  if (persist || (value && value !== theme.id))
    try {
      localStorage.setItem("bechat-theme", theme.id);
    } catch {}
}
try {
  setBeChatTheme(localStorage.getItem("bechat-theme"));
} catch {
  setBeChatTheme("dark");
}
function chooseTheme(id) {
  const current = document.documentElement.dataset.chatTheme;
  if (id === "undo") {
    if (priorTheme) setBeChatTheme(priorTheme, true);
    priorTheme = null;
  } else if (id !== current) {
    priorTheme = current;
    setBeChatTheme(id, true);
  }
  const panel = $("#settings-content");
  if (!panel) return;
  const palettes = [...panel.querySelectorAll(".palette")];
  const expanded = palettes.map(item => item.open);
  const focused = panel.contains(document.activeElement);
  panel.innerHTML = themeOptions();
  panel.querySelectorAll(".palette").forEach((item, index) => {
    item.open = expanded[index] || false;
  });
  if (focused) {
    const currentTile = panel.querySelector('[aria-pressed="true"]');
    const palette = currentTile?.closest("details");
    (palette?.open ? currentTile : palette?.querySelector("summary"))?.focus();
  }
}
function themeOptions() {
  const selected = document.documentElement.dataset.chatTheme;
  return (
    ["Основные", "Цветные", "Контрастные"]
      .map((name, i) => {
        const rows = themes.filter((t) => t.group === i),
          active = rows.find((t) => t.id === selected);
        const sample = (t) =>
          `<span class="theme-sample" style="${esc(
            Object.entries(palette(t))
              .map((pair) => pair.join(":"))
              .join(";"),
          )}"><span></span><span></span></span>`;
        return `<details class="palette"><summary><span>${name}${active ? " ✓" : ""}<small>${active?.label || rows.length + " тем"}</small></span>${rows.slice(0, 3).map(sample).join("")}${icon("right")}</summary>
      <div class="theme-catalog">${rows.map((t) => `<button type="button" class="theme-tile" data-choose-theme="${t.id}" aria-pressed="${selected === t.id}">${sample(t)}${t.label}</button>`).join("")}</div></details>`;
      })
      .join("") +
    `<label class="modalrow">Анимации интерфейса<input id="motion" type="checkbox" ${motion ? "checked" : ""}></label>` +
    (priorTheme
      ? '<button class="actionlink" data-choose-theme="undo">Вернуть предыдущую тему</button>'
      : "")
  );
}
