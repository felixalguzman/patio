import { labels, stream } from "./archive.js";
const $ = (s) => document.querySelector(s);
const now = () => Math.floor(Date.now() / 1000);
const stamp = (t) => new Date(t * 1000).toTimeString().slice(0, 8);
const clamp = (t, a, b) => Math.min(b, Math.max(a, t));

export function createGroups(config, tiles, refresh) {
  const grid = $("section"),
    nav = $("#groups"),
    panel = $("#shared"),
    filter = $("#kind");
  const all = config.map((c, i) => ({
    ...c,
    el: tiles[i].el,
    color: ["blue", "orange", "green"][i % 3],
  }));
  const sets = new Map([["", all]]);
  for (const cam of all)
    for (const name of new Set(cam.groups || [])) {
      if (!name.trim()) continue;
      if (!sets.has(name)) sets.set(name, []);
      sets.get(name).push(cam);
    }
  let current = all,
    enabled = false,
    abort,
    timer,
    edge = now(),
    span = 3600,
    position = null,
    dragging = false,
    events = [];
  const replay = createReplay(
    (t) => {
      if (!dragging) {
        position = t;
        paint();
      }
    },
    () => {
      if (position !== null) live();
    },
    (t) => seek(t),
  );
  for (const [name, list] of sets) {
    const button = document.createElement("button");
    button.textContent = name || "Todas";
    button.onclick = () => {
      stopPoll();
      replay.clear();
      position = null;
      dragging = false;
      current = list;
      for (const b of nav.children)
        b.setAttribute("aria-pressed", String(b === button));
      for (const c of all) c.el.hidden = !list.includes(c);
      panel.hidden = list === all || list.length > 3;
      filter.value = "";
      edge = now();
      if (panel.hidden) {
        span = 3600;
        $("#windowSize").value = span;
      }
      layout();
      draw();
      refresh();
    };
    button.setAttribute("aria-pressed", String(!name));
    nav.append(button);
  }
  nav.hidden = sets.size === 1;
  filter.replaceChildren(
    new Option("Todos", ""),
    ...Object.entries(labels).map(([k, v]) => new Option(v, k)),
  );
  filter.onchange = draw;
  $("#windowSize").onchange = () => {
    span = Number($("#windowSize").value);
    stopPoll();
    live();
  };

  function layout() {
    grid.dataset.size = panel.hidden ? "all" : String(current.length);
    const colors = new Set();
    current.forEach((c, i) => {
      const color = panel.hidden
        ? c.color
        : colors.has(c.color)
          ? ["blue", "green", "orange"].find((k) => !colors.has(k))
          : c.color;
      colors.add(color);
      c.accent = "var(--" + color + ")";
      c.el.style.setProperty("--accent", c.accent);
      c.el.dataset.rank = i;
    });
  }
  function stopPoll() {
    clearTimeout(timer);
    timer = null;
    abort?.abort();
    abort = null;
  }
  async function poll() {
    const ctrl = (abort = new AbortController()),
      to = now();
    for (const c of current) {
      if (ctrl.signal.aborted) return;
      if (c.span === span && c.fetched && to - c.fetched < 25) continue;
      try {
        const res = await fetch(
          "/archive/day/" + c.channel + "?from=" + (to - span) + "&to=" + to,
          { signal: ctrl.signal },
        );
        if (!res.ok) throw Error();
        const data = await res.json();
        if (ctrl.signal.aborted) return;
        c.tags = Object.entries(data.tags).flatMap(([type, spans]) =>
          spans.map(([t]) => ({ type, t })),
        );
        c.partial = data.peopleUnavailable;
        c.span = span;
        c.fetched = to;
      } catch {
        if (ctrl.signal.aborted) return;
        c.tags = null;
        c.fetched = 0;
      }
    }
    if (ctrl.signal.aborted) return;
    abort = null;
    if (!dragging) {
      edge = to;
      draw();
    }
    timer = setTimeout(poll, 30000);
  }
  function draw() {
    events = [];
    const lanes = $("#lanes");
    const scale =
      span === 3600
        ? ["−60 min", "−45", "−30", "−15"]
        : span === 21600
          ? ["−6 h", "−4.5", "−3", "−1.5"]
          : ["−24 h", "−18", "−12", "−6"];
    document
      .querySelectorAll("#shared .scale span")
      .forEach((el, i) => (el.textContent = scale[i] || "Ahora"));
    lanes.replaceChildren();
    for (const c of current) {
      const pending =
        c.tags === undefined ||
        (c.tags &&
          (c.span < span || (now() - c.fetched > 90 && position === null)));
      const tags = pending
        ? undefined
        : c.tags?.filter(
            (e) =>
              e.t >= edge - span &&
              e.t <= edge &&
              (!filter.value || e.type === filter.value),
          );
      const count = c.el.querySelector(".eventsCount");
      const missing = c.partial && filter.value === "person";
      count.textContent = pending
        ? "…"
        : !tags || missing
          ? "Sin índice"
          : tags.length +
            (tags.length === 1 ? " evento" : " eventos") +
            (!filter.value && c.partial ? " · parcial" : "");
      count.title = c.partial
        ? "Índice de personas no disponible"
        : $("#windowSize").selectedOptions[0].textContent;
      if (panel.hidden) continue;
      const lane = document.createElement("div");
      lane.className = "lane";
      lane.style.setProperty("--accent", c.accent);
      lane.innerHTML =
        '<span></span><div class="track"><input type="range" step="1" min="0" max="3600"><div></div></div>';
      lane.firstChild.textContent = c.name;
      const range = lane.querySelector("input"),
        track = range.parentNode;
      range.max = span;
      range.setAttribute("aria-label", "Hora de reproducción · " + c.name);
      range.oninput = () => {
        dragging = true;
        paint(edge - span + Number(range.value));
      };
      range.onchange = () => {
        dragging = false;
        seek(edge - span + Number(range.value));
      };
      range.onpointercancel = () => {
        dragging = false;
        paint();
      };
      const moments = new Map();
      for (const e of tags || []) {
        if (!moments.has(e.t)) moments.set(e.t, []);
        moments.get(e.t).push(labels[e.type]);
      }
      for (const [t, types] of moments) {
        const e = { t };
        events.push(e.t);
        const mark = document.createElement("button");
        mark.style.left = ((e.t - edge + span) * 100) / span + "%";
        mark.title = types.join(", ") + " · " + stamp(e.t);
        mark.setAttribute("aria-label", c.name + " · " + mark.title);
        mark.onclick = () => seek(e.t - 5);
        track.lastChild.append(mark);
      }
      lanes.append(lane);
    }
    events = [...new Set(events)].sort((a, b) => a - b);
    paint();
  }
  function paint(t = position ?? edge) {
    if (panel.hidden) return;
    const value = clamp(Math.floor(t) - edge + span, 0, span);
    panel.style.setProperty("--cursor", (value * 100) / span + "%");
    for (const r of panel.querySelectorAll("input")) {
      r.value = value;
      r.setAttribute("aria-valuetext", stamp(t));
    }
    $("#returnLive").textContent =
      position === null && !dragging ? "● En vivo" : stamp(t) + " ↗ Vivo";
    $("#prevTag").disabled = !events.some((e) => e < t);
    $("#nextTag").disabled = !events.some((e) => e > t + 5);
    $("#plus").disabled = position === null;
  }
  function live() {
    replay.clear();
    position = null;
    dragging = false;
    edge = now();
    draw();
    refresh();
  }
  function seek(t) {
    if (t >= edge) return live();
    stopPoll();
    position = clamp(Math.floor(t), edge - span, edge - 1);
    refresh();
    paint();
    replay.start(current, position, edge);
  }
  function toggle() {
    if (position === null) seek(edge - 60);
    else replay.toggle();
  }
  $("#returnLive").onclick = live;
  $("#toggleReplay").onclick = toggle;
  $("#minus").onclick = () => seek((position ?? edge) - 10);
  $("#plus").onclick = () => seek((position ?? edge) + 10);
  $("#prevTag").onclick = () => {
    const t = events.findLast((t) => t < (position ?? edge));
    if (t) seek(t - 5);
  };
  $("#nextTag").onclick = () => {
    const t = events.find((t) => t > (position ?? edge) + 5);
    if (t) seek(t - 5);
  };
  document.addEventListener("keydown", (e) => {
    if (
      !enabled ||
      panel.hidden ||
      document.querySelector("dialog[open],details[open]") ||
      e.target.matches("input,select,textarea") ||
      e.metaKey ||
      e.altKey ||
      e.ctrlKey
    )
      return;
    if (e.key === "ArrowLeft") $("#minus").click();
    else if (e.key === "ArrowRight") $("#plus").click();
    else if (
      e.key === " " &&
      (!e.target.closest("button") || e.target.closest("#shared,#groups"))
    )
      toggle();
    else return;
    e.preventDefault();
  });
  layout();
  draw();
  return {
    get replaying() {
      return position !== null;
    },
    activate(on) {
      enabled = on;
      if (!on) {
        stopPoll();
        if (position !== null) {
          replay.clear();
          position = null;
          dragging = false;
          paint();
        }
      } else if (position === null && !timer && !abort)
        timer = setTimeout(poll, 1200);
    },
    select(n) {
      if (panel.hidden) return false;
      const i = current.findIndex((c) => c.channel === n);
      if (i <= 0) return position !== null;
      current = [...current];
      [current[0], current[i]] = [current[i], current[0]];
      current.forEach((c, i) => (c.el.dataset.rank = i));
      draw();
      return true;
    },
  };
}

// A common recording epoch drives all players. A failed channel never holds
// the others indefinitely or silently falls back to showing live footage.
function createReplay(tick, finish, next) {
  let items = [],
    timer,
    paused = false,
    from,
    until,
    opened,
    last,
    progress;
  const toggle = $("#toggleReplay");
  function setPaused(value) {
    paused = value;
    toggle.textContent = value ? "▶" : "Ⅱ";
    toggle.setAttribute(
      "aria-label",
      value ? "Reproducir" : "Pausar grabaciones",
    );
    if (value) for (const { video } of items) video.pause();
    else progress = performance.now();
  }
  function clear() {
    clearInterval(timer);
    for (const s of items) {
      s.controller?.abort();
      if (s.objectURL) URL.revokeObjectURL(s.objectURL);
      s.video.pause();
      s.video.removeAttribute("src");
      s.video.load();
      s.video.remove();
      s.message.remove();
      s.el.classList.remove("review");
    }
    items = [];
    setPaused(true);
  }
  function fail(s) {
    s.failed = true;
    s.video.pause();
    s.video.hidden = true;
    s.controller?.abort();
    s.message.textContent = "Video no disponible";
  }
  function sync() {
    if (paused) return;
    const time = performance.now();
    for (const s of items)
      if (
        !s.failed &&
        (s.video.error ||
          s.controller?.signal.aborted ||
          (!s.video.readyState && time - opened > 10000))
      )
        fail(s);
    const active = items.filter((s) => !s.failed);
    if (!active.length) {
      setPaused(true);
      return;
    }
    const ready = active.filter((s) => s.video.readyState >= 2);
    if (ready.length !== active.length) {
      if (time - progress > 10000)
        for (const s of active) if (s.video.readyState < 2) fail(s);
      return;
    }
    const leader = active[0].video,
      t = leader.currentTime;
    if (
      t >= until - from - 0.15 ||
      active.some(
        (s) => s.video.ended && s.video.currentTime >= until - from - 1,
      )
    ) {
      if (until >= last) finish();
      else next(until);
      return;
    }
    for (const s of active) {
      const v = s.video;
      if (v.ended) {
        fail(s);
        continue;
      }
      if (v.currentTime > s.last) {
        s.last = v.currentTime;
        s.changed = time;
      }
      if (time - s.changed > 10000) {
        fail(s);
        continue;
      }
      if (v.currentTime - t > 0.3) {
        v.pause();
        continue;
      }
      if (
        t - v.currentTime > 0.4 &&
        v.buffered.length &&
        v.buffered.end(v.buffered.length - 1) > t
      )
        v.currentTime = t;
      if (v.paused) v.play().catch(() => {});
      if (v.currentTime > 0) s.message.textContent = "";
    }
    progress = time;
    tick(from + Math.floor(t));
  }
  function start(list, t, edge) {
    if (
      items.length &&
      items.every(
        (s) =>
          !s.failed &&
          s.video.buffered.length &&
          t >= from + s.video.buffered.start(0) &&
          t < from + s.video.buffered.end(0),
      )
    ) {
      for (const s of items) {
        s.video.currentTime = t - from;
        s.last = -1;
        s.changed = performance.now();
      }
      setPaused(false);
      return;
    }
    clear();
    from = t;
    last = edge;
    until = Math.min(edge, t + 600);
    opened = performance.now();
    items = list.map(({ el, channel }, i) => {
      const video = document.createElement("video"),
        message = document.createElement("em");
      video.muted = true;
      video.playsInline = true;
      video.className = "replay";
      message.className = "replay";
      message.textContent = "Abriendo grabación…";
      el.classList.add("review");
      el.querySelector("figure").append(video, message);
      const s = {
        el,
        video,
        message,
        last: -1,
        changed: opened,
        url:
          "/archive/play/" +
          channel +
          "?from=" +
          from +
          "&to=" +
          until +
          (i ? "&preview=1" : ""),
      };
      stream(s, video, message);
      return s;
    });
    setPaused(false);
    timer = setInterval(sync, 200);
  }
  return {
    start,
    clear,
    toggle() {
      for (const s of items) s.changed = performance.now();
      setPaused(!paused);
    },
  };
}
