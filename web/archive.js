const $ = (s) => document.querySelector(s);
const panel = $("#archive"),
  day = $("#day"),
  clock = $("#clock"),
  channel = $("#channel"),
  filter = $("#filter"),
  pos = $("#position"),
  video = $("#recorded"),
  message = $("#message");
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
// Load only visible rows, serially. A seek always takes priority.
const visible = new Set();
let loading, previewTimer;
function cancelPreview() {
  clearTimeout(previewTimer);
  loading?.removeAttribute("src");
  loading = null;
}
function previews() {
  if (document.hidden || clip || loading || panel.hidden) return;
  const img = [...visible].find(
    (el) => el.isConnected && !el.hasAttribute("src"),
  );
  if (!img) return;
  loading = img;
  img.onload = img.onerror = () => {
    if (loading !== img || !img.hasAttribute("src")) return;
    img.classList.toggle("ready", !!img.naturalWidth);
    loading = null;
    if (img.naturalWidth) previews();
    else previewTimer = setTimeout(previews, 1500);
  };
  img.src = img.dataset.url;
}
const observer = new IntersectionObserver((entries) => {
  for (const { target, isIntersecting } of entries) {
    if (isIntersecting) visible.add(target);
    else visible.delete(target);
  }
  clearTimeout(previewTimer);
  previewTimer = setTimeout(previews, 350);
});
function clearPreviews() {
  observer.disconnect();
  visible.clear();
  cancelPreview();
}
function stop() {
  $("#stopReplay").disabled = true;
  clip?.controller?.abort();
  if (clip?.objectURL) URL.revokeObjectURL(clip.objectURL);
  clip = null;
  video.pause();
  video.removeAttribute("src");
  video.load();
  $("#download").disabled = true;
}
function close() {
  request?.abort();
  clearPreviews();
  stop();
  panel.hidden = true;
}
function point(t) {
  pos.value = t - start;
  $("#cursor").style.left = (100 * (t - start)) / (end - start) + "%";
  clock.value = stamp(t);
  $("#current").textContent = stamp(t);
}
function atClock() {
  return Date.parse(day.value + "T" + clock.value) / 1000;
}
// Native progressive MP4 playback can report buffered data while refusing seeks.
// Feed the same fragments into MediaSource where available.
export function stream(
  session,
  video = $("#recorded"),
  message = $("#message"),
) {
  const mime = 'video/mp4; codecs="avc1.42C01F"';
  if (!window.MediaSource?.isTypeSupported(mime)) {
    video.src = session.url;
    return;
  }
  const source = new MediaSource();
  session.controller = new AbortController();
  const { signal } = session.controller;
  source.addEventListener(
    "sourceopen",
    async () => {
      if (signal.aborted) return;
      try {
        const buffer = source.addSourceBuffer(mime);
        const response = await fetch(session.url, { signal });
        if (!response.ok) throw Error();
        const reader = response.body.getReader();
        function update(action) {
          return new Promise((resolve, reject) => {
            buffer.onupdateend = resolve;
            buffer.onerror = buffer.onabort = reject;
            action();
          });
        }
        while (!signal.aborted) {
          const { done, value } = await reader.read();
          if (signal.aborted) return;
          if (done) {
            source.endOfStream();
            return;
          }
          if (
            buffer.buffered.length &&
            video.currentTime - buffer.buffered.start(0) > 120
          ) {
            await update(() => buffer.remove(0, video.currentTime - 90));
          }
          await update(() => buffer.appendBuffer(value));
        }
      } catch {
        if (signal.aborted) return;
        session.controller.abort();
        if (source.readyState === "open" && !source.sourceBuffers[0]?.updating)
          source.endOfStream("network");
        message.textContent = "No se pudo reproducir. Prueba otra hora.";
      }
    },
    { once: true },
  );
  video.src = session.objectURL = URL.createObjectURL(source);
}
function play(t, tag = false) {
  if (!index || !Number.isFinite(t)) return;
  const range = index.coverage.find(([a, b]) => t >= a && t <= b);
  if (tag) t = Math.max(range?.[0] ?? start, t - 10);
  if (t < start || t >= end || t >= now()) {
    message.textContent = "Elige una hora anterior dentro del día.";
    return;
  }
  point(t);
  if (clip && !video.error && t >= clip.from && t < clip.to) {
    const offset = t - clip.from;
    for (let i = 0; i < video.buffered.length; i++) {
      if (
        video.seekable.length &&
        offset < video.seekable.end(video.seekable.length - 1) &&
        video.buffered.start(i) <= offset &&
        offset < video.buffered.end(i)
      ) {
        video.currentTime = offset;
        video.play().catch(() => {});
        return;
      }
    }
  }
  cancelPreview();
  stop();
  $("#stopReplay").disabled = false;
  const to = Math.min(t + 600, end, now(), range ? range[1] + 1 : t + 60);
  clip = {
    from: t,
    to,
    url: "/archive/play/" + channel.value + "?from=" + t + "&to=" + to,
  };
  message.textContent = range
    ? "Abriendo grabación…"
    : "Sin registro en el índice. Buscando video…";
  stream(clip);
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
  if (!clip || !video.ended) return;
  if (video.currentTime + 2 < clip.to - clip.from) {
    message.textContent =
      "La grabación terminó antes de tiempo. Elige otra hora.";
    return;
  }
  const next = index.coverage.find(([, b]) => b >= clip.to);
  if (next && clip.to < Math.min(end, now())) {
    const t = Math.max(next[0], clip.to);
    const gap = t > clip.to;
    play(t);
    if (gap) message.textContent = "Salto al siguiente tramo · " + stamp(t);
    return;
  }
  message.textContent =
    "Fin de las grabaciones disponibles. Pulsa ↻ para actualizar.";
};
function events() {
  clearPreviews();
  const marks = $("#marks"),
    list = $("#events");
  marks.replaceChildren();
  list.replaceChildren();
  const rows = Object.entries(index.tags)
    .flatMap(([type, spans]) => spans.map(([t]) => ({ type, t })))
    .filter((x) => !filter.value || filter.value === x.type)
    .sort((a, b) => b.t - a.t);
  $("#total").textContent = rows.length;
  const bins = Array(Math.ceil((end - start) / 900)).fill(0);
  for (const { t } of rows) bins[Math.floor((t - start) / 900)]++;
  const peak = Math.max(1, ...bins);
  $("#chartInfo").textContent = rows.length
    ? "Eventos / 15 min · Máx. " + peak
    : "Sin eventos";
  $("#activityLine").setAttribute(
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
    const img = document.createElement("img");
    img.alt = "";
    img.width = 80;
    img.height = 45;
    img.dataset.url =
      "/archive/thumb/" + channel.value + "?from=" + t + "&to=" + (t + 3);
    const detail = document.createElement("span");
    detail.textContent = labels[type];
    button.append(img, detail);
    observer.observe(img);
    const time = document.createElement("small");
    time.textContent = stamp(t);
    detail.append(time);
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
  clearPreviews();
  const ctrl = (request = new AbortController());
  const oldTime = atClock();
  editing = false;
  stop();
  index = null;
  $("#activityLine").removeAttribute("d");
  $("#chartInfo").textContent = "";
  $("#cursor").style.left = "0";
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
$("#earlier").onclick = () => play(atClock() - 60);
$("#later").onclick = () => play(atClock() + 60);
$("#download").onclick = () => {
  if (!clip) return;
  const link = document.createElement("a");
  const from = clip.from + Math.floor(video.currentTime / 60) * 60;
  const lo = from >= clip.to ? Math.max(clip.from, clip.to - 60) : from;
  link.href =
    "/archive/clip/" +
    channel.value +
    "?from=" +
    lo +
    "&to=" +
    Math.min(lo + 60, clip.to) +
    "&download=1";
  link.download = "patio.mp4";
  stop();
  link.click();
  message.textContent = "Descargando el clip a velocidad de reproducción…";
};
$("#stopReplay").onclick = () => {
  stop();
  message.textContent = "Elige una hora o un evento.";
  previewTimer = setTimeout(previews, 600);
};
window.addEventListener("pagehide", () => {
  cancelPreview();
  stop();
});
document.addEventListener("visibilitychange", () => {
  if (document.hidden) cancelPreview();
  else previews();
  if (document.hidden && clip) {
    stop();
    message.textContent =
      "Grabación en pausa. Pulsa Reproducir para continuar.";
  }
});
