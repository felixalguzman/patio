import { setupArchive, openArchive, closeArchive } from "./archive.js";
const $ = (s) => document.querySelector(s);
let cameras = [],
  tiles = [];
const dialog = $("dialog"),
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
  const playing = tiles.filter((t) => t.el.classList.contains("live"));
  $("#count").textContent = paused
    ? "En pausa"
    : playing.length + " de " + tiles.length + " en vivo";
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
function build() {
  tiles = cameras.map(([n, label]) => {
    const el = document.createElement("button");
    el.className = "tile";
    orient(el, n);
    el.innerHTML =
      '<div class="caption"><i></i><span></span><small></small></div>';
    el.querySelector("span").textContent = label;
    el.querySelector("small").textContent = String(n).padStart(2, "0");
    $("section").append(el);
    el.onclick = () => {
      selected = n;
      orient(focusPlayer.el, n);
      hd = true;
      $("#cameraTitle").textContent = label;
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
  const active = !main.hidden && !paused && !document.hidden;
  tiles.forEach((t, i) =>
    t.set(active && (!dialog.open || keepGrid) ? cameras[i][0] + "sd" : null),
  );
  focusPlayer.set(active && dialog.open ? selected + (hd ? "hd" : "sd") : null);
  $("#quality").textContent = hd ? "Usar calidad SD" : "Usar calidad HD";
  $("#liveActions").hidden = main.hidden;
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
    cameras = (await r.json()).map(initializeOrientation);
    build();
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
