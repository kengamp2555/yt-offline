const $ = (s) => document.querySelector(s);
const send = (msg) => chrome.runtime.sendMessage(msg);

const DEFAULTS = { format: "mp4", quality: "720", outdir: "", cookies: "", fbBox: true };
const FORMAT_LABEL = { mp4: "MP4", mp3: "MP3", both: "MP4+MP3", img: "รูป" };
const STATUS_LABEL = { queued: "รอคิว", running: "กำลังโหลด", done: "เสร็จแล้ว", error: "ผิดพลาด" };

function isYouTube(url) {
  return /^https?:\/\/(www\.|m\.|music\.|web\.)?(youtube\.com|youtu\.be|facebook\.com|fb\.watch)\//.test(url || "");
}
function hasPlaylist(url) {
  try { return new URL(url).searchParams.has("list"); } catch { return false; }
}

async function init() {
  const s = { ...DEFAULTS, ...(await chrome.storage.sync.get(DEFAULTS)) };
  document.querySelector(`input[name=format][value=${s.format}]`).checked = true;
  $("#quality").value = s.quality;
  $("#outdir").value = s.outdir;
  $("#cookies").value = s.cookies;
  $("#fbBox").checked = s.fbBox !== false;

  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab && isYouTube(tab.url) && /watch|shorts|youtu\.be|playlist|\/reel|\/videos\/|\/posts\/|story_fbid|fb\.watch|\/share\//.test(tab.url)) {
    $("#url").value = tab.url;
    $("#pageTitle").textContent = (tab.title || "").replace(/^\(\d+\+?\)\s*/, "").replace(/ [-|] (YouTube( Music)?|Facebook)$/, "");
  }
  refreshPlaylistRow();
  syncQualityState();

  document.querySelectorAll("input[name=format]").forEach((r) =>
    r.addEventListener("change", () => {
      chrome.storage.sync.set({ format: r.value });
      syncQualityState();
    })
  );
  $("#quality").addEventListener("change", (e) => chrome.storage.sync.set({ quality: e.target.value }));
  $("#outdir").addEventListener("change", (e) => chrome.storage.sync.set({ outdir: e.target.value.trim() }));
  $("#fbBox").addEventListener("change", (e) => chrome.storage.sync.set({ fbBox: e.target.checked, fbBoxMin: false }));
  $("#cookies").addEventListener("change", (e) => chrome.storage.sync.set({ cookies: e.target.value }));
  $("#url").addEventListener("input", () => { $("#pageTitle").textContent = ""; refreshPlaylistRow(); });

  $("#go").addEventListener("click", onDownload);
  $("#url").addEventListener("keydown", (e) => e.key === "Enter" && onDownload());
  $("#clear").addEventListener("click", () => send({ cmd: "clear" }));
  $("#openFolder").addEventListener("click", () => send({ cmd: "openFolder" }));
  $("#update").addEventListener("click", () => send({ cmd: "update" }));
  $("#appVer").textContent = "v" + chrome.runtime.getManifest().version;
  $("#selfUpdate").addEventListener("click", () => {
    $("#selfUpdate").disabled = true;
    $("#selfStatus").textContent = "กำลังเช็กกับ GitHub…";
    send({ cmd: "selfUpdate" });
    setTimeout(() => { $("#selfUpdate").disabled = false; }, 5000);
  });
  chrome.storage.local.get("selfUpdate").then(({ selfUpdate }) => selfUpdate && renderSelfUpdate(selfUpdate, false));

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    if (changes.jobs) renderJobs(changes.jobs.newValue || []);
    if (changes.host) renderHost(changes.host.newValue);
    if (changes.selfUpdate) renderSelfUpdate(changes.selfUpdate.newValue, true);
  });
  const { jobs = [], host } = await chrome.storage.local.get(["jobs", "host"]);
  renderJobs(jobs);
  renderHost(host);
  send({ cmd: "ping" });
}

function syncQualityState() {
  const fmt = document.querySelector("input[name=format]:checked").value;
  $("#quality").disabled = fmt === "mp3";
}
function refreshPlaylistRow() {
  $("#playlistRow").hidden = !hasPlaylist($("#url").value);
  if ($("#playlistRow").hidden) $("#playlist").checked = false;
}

async function onDownload() {
  const url = $("#url").value.trim();
  if (!isYouTube(url)) {
    $("#url").focus();
    $("#url").style.borderColor = "#e52d27";
    return;
  }
  $("#url").style.borderColor = "";
  const btn = $("#go");
  btn.disabled = true;
  await send({
    cmd: "download",
    url,
    title: $("#pageTitle").textContent,
    format: document.querySelector("input[name=format]:checked").value,
    quality: $("#quality").value,
    playlist: $("#playlist").checked,
  });
  btn.textContent = "✓ เพิ่มเข้าคิวแล้ว";
  setTimeout(() => { btn.disabled = false; btn.textContent = "⬇ ดาวน์โหลด"; }, 1200);
}

function renderSelfUpdate(u, fresh) {
  const st = $("#selfStatus");
  if (!u) return;
  if (!u.ok && u.error === "not_installed") {
    st.innerHTML = 'ยังอัปเดตเองไม่ได้ เพราะติดตั้งจาก zip • ติดตั้งใหม่ด้วยคำสั่งใน <a href="https://kengamp2555.github.io/yt-offline/" target="_blank">หน้าติดตั้ง</a> ครั้งเดียว';
  } else if (!u.ok) {
    st.textContent = "เช็กอัปเดตไม่สำเร็จ: " + (u.error || "");
  } else if (u.changed) {
    st.textContent = `⬇️ ได้ v${u.version} แล้ว กำลังรีโหลด…`;
  } else if (fresh) {
    st.textContent = `ใช้เวอร์ชันล่าสุดอยู่แล้ว ✓ (v${u.version})`;
  }
}

function renderHost(h) {
  const badge = $("#hostBadge");
  const box = $("#hostError");
  if (!h) { badge.textContent = "…"; return; }
  if (h.ok) {
    badge.textContent = "พร้อม";
    badge.className = "badge ok";
    const missing = [];
    const extVer = chrome.runtime.getManifest().version;
    if (h.host_version !== extVer) {
      missing.push(`ตัวช่วยในเครื่องเป็นเวอร์ชันเก่า (${h.host_version || "ไม่ทราบ"} ≠ ${extVer}) – รันสคริปต์ติดตั้งอีกครั้ง แล้วปิด Chrome ด้วย ⌘Q`);
    }
    if (!h.ytdlp) missing.push("ยังขาด yt-dlp – รันสคริปต์ติดตั้งอีกครั้ง");
    if (!h.ffmpeg) missing.push("ยังขาด ffmpeg (จำเป็นสำหรับรวมไฟล์/แปลง MP3)");
    if (!h.deno) missing.push("ยังขาด deno (YouTube ต้องใช้ในการถอดรหัสลิงก์)");
    box.hidden = missing.length === 0;
    box.textContent = missing.join(" • ");
    $("#versions").textContent =
      `ตัวช่วย v${h.host_version || "?"} · yt-dlp ${h.ytdlp || "–"} · ffmpeg ${h.ffmpeg ? "✓" : "✗"} · deno ${h.deno ? "✓" : "✗"} · Python ${h.python}`;
  } else {
    badge.textContent = "ไม่พร้อม";
    badge.className = "badge bad";
    box.hidden = false;
    box.textContent = h.error;
  }
}

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

function renderJobs(jobs) {
  const ul = $("#jobs");
  ul.replaceChildren();
  $("#empty").hidden = jobs.length > 0;
  for (const j of jobs) {
    const li = el("li", j.status);
    const t = el("div", "t");
    t.append(el("span", "tag", FORMAT_LABEL[j.format] || j.format));
    if (j.playlist) t.append(el("span", "tag", "เพลย์ลิสต์"));
    t.append(document.createTextNode(j.title || j.url));
    t.title = j.title || j.url;
    li.append(t);

    if (j.status === "running" || j.status === "queued" || j.status === "done") {
      const bar = el("div", "bar");
      const fill = el("i");
      fill.style.width = `${Math.max(0, Math.min(100, j.percent || 0))}%`;
      bar.append(fill);
      li.append(bar);
    }

    const meta = el("div", "meta");
    const left = [STATUS_LABEL[j.status] || j.status];
    if (j.status === "running") {
      if (j.stage) left.push(j.stage);
      if (j.percent != null) left.push(`${j.percent.toFixed(0)}%`);
      if (j.speed && j.speed !== "Unknown B/s") left.push(j.speed);
      if (j.eta) left.push(j.eta);
    }
    if (j.status === "done" && j.files?.length) left.push(`${j.files.length} ไฟล์`);
    meta.append(el("span", null, left.join(" · ")));

    const actions = el("span");
    if (j.status === "running" || j.status === "queued") {
      const b = el("button", "link", "ยกเลิก");
      b.onclick = () => send({ cmd: "cancel", id: j.id });
      actions.append(b);
    }
    if (j.status === "done" && j.files?.length) {
      const b = el("button", "link", "📂 เปิด");
      b.onclick = () => send({ cmd: "openFolder", path: j.files[0] });
      actions.append(b);
    }
    if (j.status === "error") {
      const b = el("button", "link", "ลองใหม่");
      b.onclick = () => send({ cmd: "download", url: j.url, title: j.title, format: j.format, quality: j.quality, playlist: j.playlist });
      actions.append(b);
    }
    meta.append(actions);
    li.append(meta);
    if (j.status === "error" && j.error) li.append(el("div", "err", j.error));
    ul.append(li);
  }
}

init();
