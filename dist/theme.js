"use strict";
const themes = [
  ["dark", "Тёмная BeChat", "#03051c", "#1b3275", "assets/field.jpg"],
  ["cosmos", "Космос", "#94d6fb", "#dafaff", 1],
  ["cozy", "Уютная", "#85e3d9", "#c4f6f5", 2],
  ["pink", "Изящная", "#f9c3d8", "#ffe3ef", 3],
  ["summer", "Летний лес", "#b7dda5", "#ddf5c8", 4],
  ["neon", "Неон", "#c2a1f8", "#e3d7ff", 5],
  ["moscow", "Москва", "#ccdff9", "#f8ced1", 6],
  ["peach", "Студия Лебедева", "#f2ccb5", "#ffebe0", 1],
  ["simple", "Простая", "#eceff3", "#cee5ff", 0],
  ["jade", "Нефрит", "#081711", "#17513f", 1],
  ["iris", "Ирис", "#100c20", "#48389a", 2],
  ["berry", "Ягода", "#190911", "#902650", 3],
  ["lime", "Лайм", "#0e170c", "#325824", 4],
  ["ocean", "Океан", "#07151f", "#18517b", 5],
  ["amber", "Янтарь", "#191006", "#784116", 6],
  ["graphite", "Графит", "#111216", "#34363e", 0],
  ["teal", "Бирюза", "#051819", "#125052", 2],
  ["coral", "Коралл", "#1c0d09", "#763923", 3],
].map(([id, label, base, out, art], index) => {
  const dark = index === 0 || index >= 9;
  const wallpaper =
    id === "dark"
      ? `url("${art}") center/cover`
      : art
        ? `linear-gradient(${base}cf,${base}cf),url("assets/settings-${art}.png") center/408px 372px`
        : "none";
  return {
    id,
    label,
    dark,
    base,
    out,
    wallpaper,
    incoming: dark ? (index ? "#272d37" : "#081334") : "#ffffff",
    ink: dark ? "#eef3ff" : "#15283a",
    group: index < 2 ? 0 : index < 9 ? 1 : 2,
  };
});
let priorTheme;
function palette(t) {
  return {
    "--chat-bg": t.base,
    "--chat-out": t.out,
    "--chat-in": t.incoming,
    "--chat-ink": t.ink,
    "--chat-art": t.wallpaper,
  };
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
  if ($("#settings-content")) $("#settings-content").innerHTML = themeOptions();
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
