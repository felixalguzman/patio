const $ = (s) => document.querySelector(s);
const panel = $("#archive"),
  day = $("#day"),
  clock = $("#clock"),
  channel = $("#channel"),
  filter = $("#filter"),
  pos = $("#position"),
  video = $("#recorded"),
  message = $("#message");
const labels = {
  person: "Persona",
  line: "Cruce de línea",
  intrusion: "Intrusión",
  motion: "Movimiento",
  alarm: "Alarma",
  loss: "Pérdida de video",
  audio: "Audio",
  face: "Rostro",
};
const colors = {
  person: "#ffbd70",
  line: "#93c2ff",
  intrusion: "#ff9393",
  motion: "#dcaaff",
};
const stamp = (t) => new Date(t * 1000).toTimeString().slice(0, 8);
const civil = (d) =>
  [
    d.getFullYear(),
    String(d.getMonth() + 1).padStart(2, "0"),
    String(d.getDate()).padStart(2, "0"),
  ].join("-");
const now = () => Math.floor(Date.now() / 1000);
let start,
  end,
  index,
  request,
  clip,
  editing = false;
function stop() {
  clip = null;
  video.pause();
  video.removeAttribute("src");
  video.load();
  $("#download").disabled = true;
}
function close() {
  request?.abort();
  stop();
  panel.hidden = true;
}
function point(t) {
  pos.value = t - start;
  clock.value = stamp(t);
  $("#current").textContent = stamp(t);
}
function atClock() {
  return Date.parse(day.value + "T" + clock.value) / 1000;
}
function play(t, tag = false) {
  if (!index || !Number.isFinite(t)) return;
  stop();
  const range = index.coverage.find(([a, b]) => t >= a && t <= b);
  if (tag) t = Math.max(range?.[0] ?? start, t - 10);
  if (t < start || t >= end || t >= now()) {
    message.textContent = "Elige una hora anterior dentro del día.";
    return;
  }
  point(t);
  const to = Math.min(t + 60, end, now());
  clip = {
    from: t,
    to,
    url: "/archive/clip/" + channel.value + "?from=" + t + "&to=" + to,
  };
  message.textContent = range
    ? "Abriendo grabación…"
    : "Sin registro en el índice. Buscando video…";
  video.src = clip.url;
  video.play().catch((err) => {
    if (err.name === "NotAllowedError")
      message.textContent = "Pulsa ▶ para reproducir.";
  });
}
video.onplaying = () => {
  message.textContent = "";
  $("#download").disabled = false;
};
video.onerror = () => {
  if (clip)
    message.textContent =
      "No se pudo reproducir. Prueba otra hora o vuelve a intentarlo.";
};
video.ontimeupdate = () => {
  if (clip && !editing)
    point(Math.min(end - 1, clip.from + Math.floor(video.currentTime)));
};
video.onended = () => {
  if (clip)
    message.textContent = "Fin del clip. Elige otra hora para continuar.";
};
function events() {
  const marks = $("#marks"),
    list = $("#events");
  marks.replaceChildren();
  list.replaceChildren();
  const rows = Object.entries(index.tags)
    .flatMap(([type, spans]) => spans.map(([t]) => ({ type, t })))
    .filter((x) => !filter.value || filter.value === x.type)
    .sort((a, b) => b.t - a.t);
  $("#total").textContent = rows.length;
  $("#notice").textContent = [
    index.peopleUnavailable ? "Índice de personas no disponible." : "",
    !rows.length ? "Sin etiquetas del NVR para esta selección." : "",
  ]
    .join(" ")
    .trim();
  for (const { type, t } of rows) {
    const color = colors[type] || "#cabbff";
    const mark = document.createElement("div");
    mark.style.background = color;
    mark.style.left =
      "calc(" + (100 * (t - start)) / (end - start) + "% - 2px)";
    marks.append(mark);
    const button = document.createElement("button");
    button.style.setProperty("--tag", color);
    button.textContent = labels[type];
    const time = document.createElement("small");
    time.textContent = stamp(t);
    button.append(time);
    button.onclick = () => {
      list.querySelector("[aria-current]")?.removeAttribute("aria-current");
      button.setAttribute("aria-current", "true");
      play(t, true);
      video.scrollIntoView({ block: "nearest" });
    };
    mark.title = labels[type] + " · " + stamp(t);
    mark.onclick = button.onclick;
    list.append(button);
  }
}
async function load(autoplay = false) {
  request?.abort();
  const ctrl = (request = new AbortController());
  const oldTime = atClock();
  editing = false;
  stop();
  index = null;
  for (const id of ["events", "marks", "bands", "notice", "total"])
    $("#" + id).replaceChildren();
  pos.disabled = filter.disabled = $("#jump").disabled = true;
  if (!day.value || day.value > civil(new Date())) {
    message.textContent = "Selecciona una fecha válida.";
    return;
  }
  const date = new Date(day.value + "T00:00:00");
  start = date.getTime() / 1000;
  date.setDate(date.getDate() + 1);
  end = date.getTime() / 1000;
  pos.max = end - start - 1;
  message.textContent = "Consultando el índice del NVR…";
  try {
    const r = await fetch(
      "/archive/day/" + channel.value + "?from=" + start + "&to=" + (end - 1),
      { signal: ctrl.signal },
    );
    if (r.status === 401) {
      location.reload();
      return;
    }
    if (!r.ok) throw Error();
    const data = await r.json();
    if (ctrl.signal.aborted) return;
    index = data;
    for (const [a, b] of index.coverage) {
      const band = document.createElement("div");
      band.style.left = (100 * (a - start)) / (end - start) + "%";
      band.style.width = (100 * (b - a + 1)) / (end - start) + "%";
      $("#bands").append(band);
    }
    pos.disabled = filter.disabled = $("#jump").disabled = false;
    events();
    const last = index.coverage.at(-1);
    const t =
      Number.isFinite(oldTime) && oldTime <= now()
        ? oldTime
        : last
          ? Math.max(last[0], last[1] - 60)
          : start;
    point(t);
    message.textContent = last
      ? "Elige una hora o un evento."
      : "Sin grabaciones en el índice para esta fecha.";
    if (autoplay) play(t);
  } catch {
    if (!ctrl.signal.aborted)
      message.textContent =
        "No se pudo consultar el NVR. Pulsa ↻ para reintentar.";
  }
}
export function setupArchive(cameras, onBack) {
  channel.replaceChildren(...cameras.map(([n, name]) => new Option(name, n)));
  filter.replaceChildren(
    new Option("Todos los eventos", ""),
    ...Object.entries(labels).map(([k, v]) => new Option(v, k)),
  );
  $("#toLive").onclick = () => {
    close();
    onBack();
  };
}
export function openArchive(n) {
  panel.hidden = false;
  day.max = civil(new Date());
  if (!day.value) day.value = day.max;
  if (n) channel.value = n;
  load();
}
export { close as closeArchive };
channel.onchange = () => load(!!clip);
day.onchange = () => load();
filter.onchange = events;
$("#reload").onclick = () => load();
$("#jump").onclick = () => play(atClock());
clock.onfocus = () => {
  editing = true;
  video.pause();
};
clock.onblur = () => (editing = false);
pos.oninput = () => {
  editing = true;
  video.pause();
  point(start + Number(pos.value));
};
pos.onchange = () => {
  editing = false;
  play(start + Number(pos.value));
};
$("#earlier").onclick = () => play((clip?.from ?? atClock()) - 60);
$("#later").onclick = () => play(clip?.to ?? atClock() + 60);
$("#download").onclick = () => {
  if (!clip) return;
  const link = document.createElement("a");
  link.href = clip.url + "&download=1";
  link.download = "patio.mp4";
  stop();
  link.click();
  message.textContent = "Descargando el clip a velocidad de reproducción…";
};
window.addEventListener("pagehide", stop);
document.addEventListener("visibilitychange", () => {
  if (document.hidden && clip) {
    stop();
    message.textContent =
      "Grabación en pausa. Pulsa Reproducir para continuar.";
  }
});
