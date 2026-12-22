export const labels = {
  person: "Persona",
  line: "Cruce de línea",
  intrusion: "Intrusión",
  motion: "Movimiento",
  alarm: "Alarma",
  loss: "Pérdida de video",
  audio: "Audio",
  face: "Rostro",
};
const paths = {
  all: "M3 4h18M3 12h18M3 20h18",
  person: "M15 5a3 3 0 1 1-6 0 3 3 0 1 1 6 0M5 21v-4a7 7 0 0 1 14 0v4",
  line: "M12 2v4m0 4v4m0 4v4M2 12h19m-5-5 5 5-5 5",
  intrusion: "M9 3H3v18h18V3h-6M12 2v13m-4-4 4 4 4-4",
  motion: "M3 9h4m-6 5h5m-2 5h3M22 12a6 6 0 1 1-12 0 6 6 0 1 1 12 0",
  alarm: "M3 18h18l-2-4V9a7 7 0 0 0-14 0v5ZM10 21h4",
  loss: "M3 3l18 18M7 5h9v5l6-3v10l-6-3v4M3 7v12h12",
  audio: "M3 9h4l5-5v16l-5-5H3zM16 8q4 4 0 8m3-11q6 7 0 14",
  face: "M3 10V3h7m4 0h7v7m0 4v7h-7m-4 0H3v-7M8 10h1m6 0h1m-8 5q4 4 8 0",
};
export function filters(el, change) {
  const selected = new Set();
  const buttons = [];
  for (const [type, name] of Object.entries({ all: "Todos", ...labels })) {
    const b = document.createElement("button");
    b.dataset.type = type;
    b.innerHTML =
      '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="' +
      paths[type] +
      '"/></svg><span></span>';
    b.onclick = () => {
      if (type === "all") selected.clear();
      else if (selected.has(type)) selected.delete(type);
      else selected.add(type);
      change();
    };
    buttons.push({ b, type, name });
    el.append(b);
  }
  return {
    reset() {
      selected.clear();
    },
    accepts(type) {
      return !selected.size || selected.has(type);
    },
    onlyPeople() {
      return selected.size === 1 && selected.has("person");
    },
    update(tags, partial = false, loading = false) {
      const counts = { all: tags.length };
      for (const { type } of tags) counts[type] = (counts[type] || 0) + 1;
      for (const { b, type, name } of buttons) {
        const active = type === "all" ? !selected.size : selected.has(type);
        b.hidden =
          !active &&
          !counts[type] &&
          !["all", "person", "line", "intrusion", "motion"].includes(type);
        b.setAttribute("aria-pressed", String(active));
        const count = loading
          ? "…"
          : type === "person" && partial
            ? "—"
            : counts[type] || 0;
        b.title = name + " · " + count;
        b.setAttribute("aria-label", b.title);
        b.lastChild.textContent = count;
      }
    },
  };
}
export function activity(path, rows, lo, hi, step) {
  const bins = Array(Math.ceil((hi - lo) / step)).fill(0);
  for (const { t } of rows)
    if (t >= lo && t <= hi)
      bins[Math.min(bins.length - 1, Math.floor((t - lo) / step))]++;
  const peak = Math.max(1, ...bins);
  path.setAttribute(
    "d",
    "M0 60 " +
      bins
        .map(
          (n, i) =>
            "V" + (58 - (52 * n) / peak) + " H" + (960 * (i + 1)) / bins.length,
        )
        .join(" ") +
      " V60",
  );
  return peak;
}
