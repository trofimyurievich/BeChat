"use strict";
const themes = [
  ["dark", "Тёмная BeChat", "#03051c", "#1b3275"],
  ["cosmos", "Космос", "#e5edf6", "#ccddf1"],
  ["cozy", "Уютная", "#e3eeeb", "#cce4dc"],
  ["pink", "Изящная", "#f0e7eb", "#ead4df"],
  ["summer", "Летний лес", "#e6ede1", "#d4e4cc"],
  ["neon", "Неон", "#ebe7f2", "#dbd1ec"],
  ["moscow", "Москва", "#e8ecf1", "#efdce0"],
  ["peach", "Студия Лебедева", "#f1e9e2", "#ebd9cb"],
  ["simple", "Простая", "#eff0f2", "#dde5ed"],
  ["jade", "Нефрит", "#111d19", "#2a4d3e"],
  ["iris", "Ирис", "#1b1827", "#443954"],
  ["berry", "Ягода", "#221820", "#56374a"],
  ["lime", "Лайм", "#1a2118", "#3b4e31"],
  ["ocean", "Океан", "#101e29", "#2e4c64"],
  ["amber", "Янтарь", "#241d16", "#55432e"],
  ["graphite", "Графит", "#1b1c20", "#3d3f47"],
  ["teal", "Бирюза", "#122023", "#2c4c50"],
  ["coral", "Коралл", "#241a18", "#563c35"],
].map(([id, label, base, out], index) => {
  const dark = index === 0 || index >= 9;
  return {
    id,
    label,
    dark,
    base,
    out,
    incoming: !index ? "#081334" : dark
      ? `color-mix(in srgb,${base} 80%,#737980)`
      : `color-mix(in srgb,${base} 16%,white)`,
    ink: dark ? "#eef3ff" : "#15283a",
    group: index < 2 ? 0 : index < 9 ? 1 : 2,
  };
});
let priorTheme;
function palette(t) {
  const build = document.documentElement.dataset.build;
  const pattern = `/assets/wallpaper/${t.id}.webp` + (build ? `?build=${encodeURIComponent(build)}` : "");
  return {
    "--chat-bg": t.base,
    "--chat-out": t.out,
    "--chat-in": t.incoming,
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
