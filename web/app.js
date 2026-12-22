import { createGroups } from "./groups.js";
let groups;
import { setupArchive, openArchive, closeArchive } from "./archive.js";
const $ = (s) => document.querySelector(s);
let cameras = [],
  tiles = [];
const dialog = $("#viewer"),
  main = $("main"),
  form = $("form");
let releaseGrid,
  keepGrid = false;
let paused = false,
  selected,
  hd = true;
// Native disclosure controls support keyboard and touch without a menu library.
const menus = [...document.querySelectorAll("details")];
function dismiss(menu) {
  menu.open = false;
  menu.querySelector("summary").focus();
}
document.addEventListener("click", (event) => {
  for (const menu of menus) {
    if (!menu.contains(event.target)) menu.open = false;
  }
});
document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape") return;
  const open = menus.find((menu) => menu.open);
  if (open) {
    event.preventDefault();
    dismiss(open);
  }
});
for (const menu of menus) {
  menu.addEventListener("focusout", (event) => {
    if (event.relatedTarget && !menu.contains(event.relatedTarget))
      menu.open = false;
  });
}

function status() {
  const showing = tiles.filter((t) => !t.el.hidden);
  const playing = showing.filter((t) => t.el.classList.contains("live"));
  $("#count").textContent = groups?.replaying
    ? "Grabación"
    : paused
      ? "En pausa"
      : String(playing.length).padStart(2, "0") +
        " / " +
        String(showing.length).padStart(2, "0") +
        " en vivo";
  $("#metrics").textContent = playing.length
    ? "Inicio máx. " +
      (Math.max(...playing.map((t) => t.startup)) / 1000).toFixed(1) +
      " s"
    : "";
}
function player(el) {
  el.insertAdjacentHTML(
    "afterbegin",
    "<figure><video muted playsinline autoplay></video><em></em></figure>",
  );
  const video = el.querySelector("video"),
    hint = el.querySelector("em");
  const item = { el, video, startup: 0 };

  // Reuse the existing watchdog counters. No polling the recorder or reading pixels.
  let sampleTime = 0,
    sampleFrames = 0;
  function updateRate(now, frames) {
    if (el.tagName !== "BUTTON" || !video.getVideoPlaybackQuality) return;
    if (!sampleTime || frames < sampleFrames) {
      sampleTime = now;
      sampleFrames = frames;
    } else if (now - sampleTime >= 1900) {
      const fps = Math.round(
        ((frames - sampleFrames) * 1000) / (now - sampleTime),
      );
      item.fps = fps;
      sampleTime = now;
      sampleFrames = frames;
    }
  }
  let pc, abort, timer, retry, source, frame;
  let failures = 0;
  function clearPreview() {
    const preview = el.querySelector(".preview");
    if (preview) {
      preview.srcObject = null;
      preview.remove();
    }
    el.classList.remove("switching");
  }
  item.preview = (stream) => {
    clearPreview();
    if (!stream || el.classList.contains("live")) return;
    const preview = document.createElement("video");
    preview.className = "preview";
    preview.muted = true;
    preview.playsInline = true;
    preview.srcObject = stream;
    video.after(preview);
    el.classList.add("switching");
    hint.textContent = "SD · Conectando HD…";
    preview.play().catch(() => {
      if (preview.isConnected) clearPreview();
    });
  };
  function close() {
    if (frame != null) video.cancelVideoFrameCallback(frame);
    frame = null;
    clearPreview();
    clearInterval(timer);
    clearTimeout(retry);
    abort?.abort();
    const old = pc;
    pc = null;
    old?.close();
    video.srcObject = null;
    el.classList.remove("live");
    hint.textContent = "En pausa";
    item.fps = null;
    sampleTime = 0;
    status();
  }
  async function start(id) {
    close();
    if (!id) return;
    hint.textContent = "Conectando…";
    const started = performance.now();
    const conn = (pc = new RTCPeerConnection({ iceServers: [] }));
    const control = (abort = new AbortController());
    let last = 0,
      progress = started;
    function fail() {
      if (pc !== conn) return;
      close();
      hint.textContent = "Reconectando…";
      // Recover an isolated failure promptly, then back off during an outage.
      const delay = Math.min(8000, 300 * 2 ** Math.min(failures++, 5));
      retry = setTimeout(() => start(id), delay * (1 + Math.random() * 0.4));
    }
    let liveSince = 0;
    function firstFrame() {
      if (pc !== conn || el.classList.contains("live")) return;
      clearPreview();
      progress = performance.now();
      liveSince = progress;
      item.startup = progress - started;
      el.classList.add("live");
      hint.textContent = "";
      status();
    }
    timer = setInterval(() => {
      if (
        conn.connectionState === "closed" ||
        conn.connectionState === "failed"
      ) {
        fail();
        return;
      }
      // The media clock can continue advancing after the remote track stalls.
      const count =
        video.getVideoPlaybackQuality?.().totalVideoFrames ?? video.currentTime;
      if (liveSince) updateRate(performance.now(), count);
      if (count > last && video.readyState >= 2) {
        last = count;
        progress = performance.now();
        if (!video.requestVideoFrameCallback) firstFrame();
        if (liveSince && progress - liveSince > 5000) failures = 0;
      } else if (performance.now() - progress > (last ? 5000 : 14000)) fail();
    }, 500);
    conn.onconnectionstatechange = () => {
      if (
        conn.connectionState === "failed" ||
        conn.connectionState === "closed"
      )
        fail();
    };
    conn.ontrack = (e) => {
      e.track.addEventListener("ended", fail, { once: true });
      if (pc === conn) {
        try {
          if ("jitterBufferTarget" in e.receiver)
            e.receiver.jitterBufferTarget = 150;
        } catch {
          /* Older browsers may expose a read-only target. */
        }
        video.srcObject = new MediaStream([e.track]);
        frame = video.requestVideoFrameCallback?.(firstFrame);
        video.play().catch(fail);
      }
    };
    try {
      const tr = conn.addTransceiver("video", { direction: "recvonly" });
      const codecs = RTCRtpReceiver.getCapabilities("video").codecs.filter(
        (c) => c.mimeType === "video/H264",
      );
      if (codecs.length && tr.setCodecPreferences)
        tr.setCodecPreferences(codecs);
      await conn.setLocalDescription(await conn.createOffer());
      // The browser initiates connectivity checks against the relay's candidates.
      if (pc !== conn) return;
      const res = await fetch("/view/" + id, {
        method: "POST",
        headers: { "Content-Type": "application/sdp" },
        body: conn.localDescription.sdp,
        signal: control.signal,
      });
      if (res.status === 401) {
        location.reload();
        return;
      }
      if (!res.ok) throw Error();
      await conn.setRemoteDescription({
        type: "answer",
        sdp: await res.text(),
      });
    } catch {
      fail();
    }
  }
  item.set = (id) => {
    if (id !== source) {
      failures = 0;
      source = id;
      start(id);
    }
  };
  return item;
}
// Only change presentation. The stream and any recorder overlays stay intact.
const orientations = new Map();
function storageKey(n) {
  return "patio.live.orientation." + n;
}
function initializeOrientation(camera) {
  let value = camera.mirror ? 1 : 0;
  try {
    const saved = localStorage.getItem(storageKey(camera.channel));
    if (saved !== null && /^[0-3]$/.test(saved)) value = Number(saved);
  } catch {
    /* Storage is optional in private browsing. */
  }
  orientations.set(camera.channel, value);
  return [camera.channel, camera.name];
}
function orient(el, n) {
  const value = orientations.get(n);
  el.classList.toggle("mirror", Boolean(value & 1));
  el.classList.toggle("rotate", Boolean(value & 2));
  if (el === focusPlayer.el) {
    $("#mirror").setAttribute("aria-pressed", String(Boolean(value & 1)));
    $("#rotate").setAttribute("aria-pressed", String(Boolean(value & 2)));
  }
}
function toggleOrientation(bit) {
  const value = orientations.get(selected) ^ bit;
  orientations.set(selected, value);
  try {
    localStorage.setItem(storageKey(selected), String(value));
  } catch {
    /* In-memory only. */
  }
  orient(focusPlayer.el, selected);
  orient(tiles[cameras.findIndex(([n]) => n === selected)].el, selected);
}
$("#mirror").onclick = () => toggleOrientation(1);
$("#rotate").onclick = () => toggleOrientation(2);
// Retain a minute of aggregate observations. Render charts only while open.
const stats = $("#stats"),
  historySamples = [];
const numbers = new Intl.NumberFormat("es-DO");
function drawStats() {
  const visible = tiles.filter((t) => !t.el.hidden);
  const running = visible.filter((t) => t.el.classList.contains("live"));
  $("#online").textContent = running.length + " / " + visible.length;
  $("#arc").style.clipPath =
    "inset(0 " +
    (50 + 50 * Math.cos((Math.PI * running.length) / visible.length)) +
    "% 0 0)";
  let total = 0,
    lost = 0,
    valid = false;
  const sources = tiles.map(({ el, fps }, idx) => {
    const row = document.createElement("div"),
      label = document.createElement("span"),
      value = document.createElement("span");
    label.textContent = cameras[idx][1];
    const live = el.classList.contains("live");
    row.classList.toggle("online", live);
    value.textContent = live && fps != null ? fps + " fps" : "—";
    row.append(label, value);
    const q = el.querySelector("video").getVideoPlaybackQuality?.();
    if (live && q) {
      total += q.totalVideoFrames;
      lost += q.droppedVideoFrames;
      valid = true;
    }
    row.hidden = el.hidden;
    return row;
  });
  $("#sources").replaceChildren(...sources);
  const fraction = total ? 1 - lost / total : 0;
  $("#percent").textContent = total
    ? (100 * fraction).toFixed(lost ? 2 : 0) + "%"
    : "—";
  $("#shown").style.width = 100 * fraction + "%";
  $("#good").textContent = valid
    ? numbers.format(total - lost) + " vistos"
    : "Sin datos";
  $("#lost").textContent = valid ? numbers.format(lost) + " omitidos" : "";
  const last = historySamples.at(-1);
  $("#speed").textContent = last ? last.fps + " fps" : "—";
  $("#since").textContent = last
    ? "Hace " + Math.round((last.t - historySamples[0].t) / 1000) + " s"
    : "Esperando datos";
  const max = Math.max(1, ...historySamples.map((s) => s.fps));
  $("#historyLine").setAttribute(
    "d",
    last
      ? "M0 100 " +
          historySamples
            .map(
              (s) =>
                "H" +
                (300 * (s.t - historySamples[0].t)) /
                  Math.max(1, last.t - historySamples[0].t) +
                " V" +
                (97 - (90 * s.fps) / max),
            )
            .join(" ") +
          " V100"
      : "",
  );
}
setInterval(() => {
  if (
    main.hidden ||
    dialog.open ||
    paused ||
    document.hidden ||
    !tiles.some((t) => t.fps != null)
  ) {
    historySamples.length = 0;
  } else {
    const t = performance.now();
    historySamples.push({
      t,
      fps: tiles.reduce((sum, v) => sum + (v.fps || 0), 0),
    });
    while (historySamples.length && t - historySamples[0].t > 60000)
      historySamples.shift();
  }
  if (stats.open) drawStats();
}, 2000);
$("#performance").onclick = () => {
  dismiss($("#account"));
  drawStats();
  stats.showModal();
};
$("#closeStats").onclick = () => stats.close();

function build() {
  historySamples.length = 0;
  tiles = cameras.map(([n, label]) => {
    const el = document.createElement("button");
    el.className = "tile";
    orient(el, n);
    el.innerHTML = `<div class="caption">
      <small></small><span></span>
      <div class="eventsCount">…</div>
    </div>`;
    el.querySelector("span").textContent = label;
    el.querySelector("small").textContent =
      "Canal " + String(n).padStart(2, "0");
    $("section").append(el);
    el.onclick = () => {
      if (groups?.select(n)) return;
      selected = n;
      orient(focusPlayer.el, n);
      hd = true;
      $("#cameraTitle").textContent = label;
      dialog.style.setProperty(
        "--accent",
        getComputedStyle(el).getPropertyValue("--accent"),
      );
      clearTimeout(releaseGrid);
      keepGrid = true;
      releaseGrid = setTimeout(() => {
        keepGrid = false;
        refresh();
      }, 15000);
      $("#cameraOptions").open = false;
      dialog.showModal();
      refresh();
      focusPlayer.preview(el.querySelector("video").srcObject);
    };
    return player(el);
  });
}
const focusPlayer = player($("article"));
function refresh() {
  const enabled = !main.hidden && !paused && !document.hidden;
  groups?.activate(enabled && !dialog.open);
  const active = enabled && !groups?.replaying;
  tiles.forEach((t, i) =>
    t.set(
      active && !t.el.hidden && (!dialog.open || keepGrid)
        ? cameras[i][0] + "sd"
        : null,
    ),
  );
  focusPlayer.set(active && dialog.open ? selected + (hd ? "hd" : "sd") : null);
  $("#quality").textContent = hd ? "Usar calidad SD" : "Usar calidad HD";
  $("#liveActions").hidden = main.hidden;
  $("#performance").hidden = main.hidden || !!groups?.replaying;
  $("#pause").hidden = !!groups?.replaying;
  $("#pause").title = paused ? "Reanudar" : "Pausar";
  $("#pause").setAttribute("aria-label", $("#pause").title);
  $("#pause path").setAttribute(
    "d",
    paused ? "M6 5l12 7-12 7z" : "M8 5v14M16 5v14",
  );
  status();
}
$("#pause").onclick = () => {
  paused = !paused;
  refresh();
};
$("#back").onclick = () => dialog.close();
dialog.onclose = () => {
  $("#cameraOptions").open = false;
  clearTimeout(releaseGrid);
  keepGrid = false;
  refresh();
};
$("#quality").onclick = () => {
  dismiss($("#cameraOptions"));
  hd = !hd;
  refresh();
};
$("#full").onclick = () => {
  const v = $("article .preview") || $("article video");
  const figure = $("article figure");
  if (figure.requestFullscreen) figure.requestFullscreen();
  else v.webkitEnterFullscreen?.();
};
document.addEventListener("visibilitychange", refresh);
window.addEventListener("pagehide", () => {
  groups?.activate(false);
  [...tiles, focusPlayer].forEach((p) => p.set(null));
});
window.addEventListener("pageshow", refresh);
function show(ok) {
  if (!ok) closeArchive();
  main.hidden = $("#account").hidden = !ok;
  form.hidden = ok;
  refresh();
}
form.onsubmit = async (e) => {
  e.preventDefault();
  const res = await fetch("/login", {
    method: "POST",
    headers: { "X-Patio": $("input").value.trim() },
  });
  $("input").value = "";
  $("p").textContent = res.ok ? "" : "Clave incorrecta";
  if (res.ok) await init();
};
$("#logout").onclick = async () => {
  show(false);
  await fetch("/logout", { method: "POST" });
  location.reload();
};
async function init() {
  const r = await fetch("/session");
  if (r.ok) {
    const config = await r.json();
    cameras = config.map(initializeOrientation);
    build();
    groups = createGroups(config, tiles, () => {
      paused = false;
      historySamples.length = 0;
      refresh();
    });
    setupArchive(cameras, () => {
      main.hidden = false;
      refresh();
    });
  }
  show(r.ok);
}
init();
function browse(n) {
  main.hidden = true;
  if (dialog.open) dialog.close();
  refresh();
  openArchive(n);
}
$("#archiveOpen").onclick = () => browse();
$("#historyOpen").onclick = () => browse(selected);
