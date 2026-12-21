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
const clock = () =>
  ($("time").textContent = new Date().toLocaleTimeString("es-DO", {
    hour12: false,
  }));
clock();
setInterval(clock, 1000);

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
      retry = setTimeout(() => start(id), 3500 + Math.random() * 1800);
    }
    function firstFrame() {
      if (pc !== conn || el.classList.contains("live")) return;
      clearPreview();
      progress = performance.now();
      item.startup = progress - started;
      el.classList.add("live");
      hint.textContent = "";
      status();
    }
    timer = setInterval(() => {
      if (video.currentTime > last && video.readyState >= 2) {
        last = video.currentTime;
        progress = performance.now();
        if (!video.requestVideoFrameCallback) firstFrame();
      } else if (performance.now() - progress > (last ? 5000 : 14000)) fail();
    }, 500);
    conn.onconnectionstatechange = () => {
      if (conn.connectionState === "failed") fail();
    };
    conn.ontrack = (e) => {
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
      source = id;
      start(id);
    }
  };
  return item;
}
function build() {
  tiles = cameras.map(([n, label]) => {
    const el = document.createElement("button");
    el.className = "tile";
    el.innerHTML =
      '<div class="caption"><i></i><span></span><small></small></div>';
    el.querySelector("span").textContent = label;
    el.querySelector("small").textContent = "Canal " + n + " ↗";
    $("section").append(el);
    el.onclick = () => {
      selected = n;
      hd = true;
      $("strong").textContent = label;
      clearTimeout(releaseGrid);
      keepGrid = true;
      releaseGrid = setTimeout(() => {
        keepGrid = false;
        refresh();
      }, 15000);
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
  $("#quality").textContent = hd ? "Usar SD" : "Usar HD";
  $("#pause").textContent = paused ? "Reanudar" : "Pausar";
  status();
}
$("#pause").onclick = () => {
  paused = !paused;
  refresh();
};
$("#back").onclick = () => dialog.close();
dialog.onclose = () => {
  clearTimeout(releaseGrid);
  keepGrid = false;
  refresh();
};
$("#quality").onclick = () => {
  hd = !hd;
  refresh();
};
$("#full").onclick = () => {
  const v = $("article .preview") || $("article video");
  if (v.requestFullscreen) v.requestFullscreen();
  else v.webkitEnterFullscreen?.();
};
document.addEventListener("visibilitychange", refresh);
window.addEventListener("pagehide", () => {
  [...tiles, focusPlayer].forEach((p) => p.set(null));
});
window.addEventListener("pageshow", refresh);
function show(ok) {
  if (!ok) closeArchive();
  main.hidden = $("#logout").hidden = !ok;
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
    cameras = (await r.json()).map((c) => [c.channel, c.name]);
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
