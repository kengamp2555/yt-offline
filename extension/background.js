// YT Offline – background service worker.
// Talks to the native host (yt-dlp wrapper) and keeps job state in storage
// so the popup and the in-page button can render it.

const HOST = "com.ytoffline.host";
const MAX_HISTORY = 50;

const DEFAULT_SETTINGS = { format: "mp4", quality: "720", outdir: "", cookies: "" };

let port = null;

// ---------- storage helpers ----------
async function getJobs() {
  const { jobs = [] } = await chrome.storage.local.get("jobs");
  return jobs;
}
async function setJobs(jobs) {
  await chrome.storage.local.set({ jobs: jobs.slice(0, MAX_HISTORY) });
}
// Serialize updates so rapid progress messages don't clobber each other.
let chain = Promise.resolve();
function updateJob(id, patch) {
  chain = chain.then(async () => {
    const jobs = await getJobs();
    const j = jobs.find((x) => x.id === id);
    if (!j) return;
    Object.assign(j, typeof patch === "function" ? patch(j) : patch);
    await setJobs(jobs);
  });
  return chain;
}
async function getSettings() {
  const s = await chrome.storage.sync.get(DEFAULT_SETTINGS);
  return { ...DEFAULT_SETTINGS, ...s };
}

// ---------- native port ----------
function ensurePort() {
  if (port) return port;
  port = chrome.runtime.connectNative(HOST);
  port.onMessage.addListener(onHostMessage);
  port.onDisconnect.addListener(async () => {
    const err = chrome.runtime.lastError?.message || "ตัวช่วยในเครื่องหยุดทำงาน";
    port = null;
    await chrome.storage.local.set({
      host: { ok: false, error: friendlyError(err), at: Date.now() },
    });
    chain = chain.then(async () => {
      const jobs = await getJobs();
      for (const j of jobs) {
        if (j.status === "queued" || j.status === "running") {
          j.status = "error";
          j.error = friendlyError(err);
        }
      }
      await setJobs(jobs);
    });
  });
  return port;
}

function friendlyError(msg) {
  if (/not found|not exist|forbidden/i.test(msg)) {
    return "ยังไม่ได้ติดตั้งตัวช่วยในเครื่อง (native host) – ดูวิธีติดตั้งใน README";
  }
  return msg;
}

function post(msg) {
  try {
    ensurePort().postMessage(msg);
  } catch (e) {
    port = null;
    ensurePort().postMessage(msg);
  }
}

async function onHostMessage(m) {
  switch (m.type) {
    case "pong":
      await chrome.storage.local.set({ host: { ok: true, ...m, at: Date.now() } });
      break;
    case "progress":
      await updateJob(m.id, (j) => ({
        status: "running",
        stage: m.stage,
        percent: m.percent ?? j.percent,
        speed: m.speed ?? "",
        eta: m.eta ?? "",
        title: m.title && m.title !== "NA" ? m.title : j.title,
      }));
      break;
    case "file":
      await updateJob(m.id, (j) => ({ files: [...(j.files || []), m.path] }));
      break;
    case "done": {
      await updateJob(m.id, {
        status: m.ok ? "done" : "error",
        percent: m.ok ? 100 : undefined,
        error: m.ok ? null : m.error,
        files: m.files,
      });
      const j = (await getJobs()).find((x) => x.id === m.id);
      notify(
        m.ok ? "โหลดเสร็จแล้ว ✅" : "โหลดไม่สำเร็จ ❌",
        (j?.title || j?.url || "") + (m.ok ? "" : `\n${m.error || ""}`)
      );
      break;
    }
    case "updated":
      notify(m.ok ? "อัปเดต yt-dlp แล้ว" : "อัปเดต yt-dlp ไม่สำเร็จ", m.error || "");
      break;
    case "self_updated":
      await chrome.storage.local.set({ selfUpdate: { ...m, at: Date.now() } });
      if (m.ok && m.changed) reloadIfFilesChanged();
      break;
  }
}

function notify(title, message) {
  chrome.notifications.create({
    type: "basic",
    iconUrl: "icons/128.png",
    title,
    message: message.slice(0, 250),
  });
}

// ---------- actions ----------
function cleanUrl(url, playlist) {
  try {
    const u = new URL(url);
    if (!playlist && /(^|\.)youtube\.com$/.test(u.hostname) && u.searchParams.get("v")) {
      // Drop &list=… so a single video doesn't pull the whole mix.
      return `https://www.youtube.com/watch?v=${u.searchParams.get("v")}`;
    }
    return u.toString();
  } catch {
    return url;
  }
}

// "(11) Song - YouTube" -> "Song"  (drop notification count and suffix)
function cleanTitle(t) {
  return (t || "").replace(/^\(\d+\+?\)\s*/, "").replace(/ [-|] (YouTube( Music)?|Facebook)$/, "").trim();
}

async function startDownload({ url, format, quality, playlist, title }) {
  title = cleanTitle(title);
  const s = await getSettings();
  format = format || s.format;
  quality = quality || s.quality;
  const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const job = {
    id,
    url: cleanUrl(url, playlist),
    title: title || "",
    format,
    quality,
    playlist: !!playlist,
    status: "queued",
    percent: 0,
    files: [],
    createdAt: Date.now(),
  };
  chain = chain.then(async () => setJobs([job, ...(await getJobs())]));
  await chain;
  post({
    type: "download",
    id,
    url: job.url,
    format,
    quality,
    playlist: job.playlist,
    outdir: s.outdir || undefined,
    cookies: s.cookies || undefined,
  });
  return id;
}

// ---------- images (saved by Chrome itself, no helper needed) ----------
// Chrome's downloads API rejects many non-ASCII names (e.g. Thai), so use
// date + Facebook's own file id: FB_20261211-153012_123456_n.jpg
function imageName(url) {
  let base = "";
  try { base = decodeURIComponent(new URL(url).pathname.split("/").pop() || ""); } catch {}
  const ext = ((base.match(/\.(jpe?g|png|webp|gif)$/i) || [])[1] || "jpg").toLowerCase();
  base = base.replace(/\.[^.]+$/, "").replace(/[^\w-]+/g, "").slice(0, 30);
  const d = new Date();
  const p2 = (n) => String(n).padStart(2, "0");
  const stamp = `${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}${p2(d.getSeconds())}`;
  return `YT-Offline/Facebook/FB_${stamp}${base ? "_" + base : ""}.${ext}`;
}

async function saveImage({ url, title }) {
  const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const job = { id, url, title: title || "รูปภาพ", format: "img", status: "running", percent: 0, files: [], createdAt: Date.now() };
  chain = chain.then(async () => setJobs([job, ...(await getJobs())]));
  await chain;
  try {
    const downloadId = await chrome.downloads.download({
      url,
      filename: imageName(url),
      conflictAction: "uniquify",
      saveAs: false,
    });
    await updateJob(id, { downloadId });
  } catch (e) {
    await updateJob(id, { status: "error", error: e.message });
  }
  return id;
}

chrome.downloads.onChanged.addListener(async (d) => {
  if (!d.state && !d.error) return;
  const job = (await getJobs()).find((j) => j.downloadId === d.id);
  if (!job) return;
  if (d.state?.current === "complete") {
    const [item] = await chrome.downloads.search({ id: d.id });
    await updateJob(job.id, { status: "done", percent: 100, files: item ? [item.filename] : [] });
  } else if (d.state?.current === "interrupted" || d.error) {
    await updateJob(job.id, { status: "error", error: "บันทึกรูปไม่สำเร็จ: " + (d.error?.current || "") });
  }
});

chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  (async () => {
    switch (msg.cmd) {
      case "download":
        reply({ id: await startDownload(msg) });
        break;
      case "saveImage":
        reply({ id: await saveImage(msg) });
        break;
      case "cancel":
        post({ type: "cancel", id: msg.id });
        reply({});
        break;
      case "ping":
        post({ type: "ping" });
        reply({});
        break;
      case "update":
        post({ type: "update" });
        reply({});
        break;
      case "selfUpdate":
        await chrome.storage.local.remove("selfUpdate");
        post({ type: "self_update" });
        reply({});
        break;
      case "openFolder": {
        const s = await getSettings();
        post({ type: "open_folder", path: msg.path || s.outdir || undefined });
        reply({});
        break;
      }
      case "clear":
        chain = chain.then(async () =>
          setJobs((await getJobs()).filter((j) => j.status === "queued" || j.status === "running"))
        );
        await chain;
        reply({});
        break;
      default:
        reply({});
    }
  })();
  return true; // async reply
});

// ---------- self update ----------
// The helper downloads new versions into ~/YTOffline/extension (the folder loaded with
// "Load unpacked"); when manifest.json on disk has a new version, reload once nothing is downloading.
const VER = chrome.runtime.getManifest().version;
async function busy() {
  return (await getJobs()).some((j) => j.status === "queued" || j.status === "running");
}
async function reloadIfFilesChanged() {
  try {
    const disk = await (await fetch(chrome.runtime.getURL("manifest.json") + "?t=" + Date.now(), { cache: "no-store" })).json();
    if (!disk.version || disk.version === VER || (await busy())) return;
    await chrome.storage.local.set({ justUpdated: { from: VER, to: disk.version, at: Date.now() } });
    chrome.runtime.reload();
  } catch (e) {}
}
async function selfUpdate() {
  if (await busy()) return;
  post({ type: "self_update" });
}
chrome.alarms.create("self-update", { delayInMinutes: 1, periodInMinutes: 30 });
chrome.alarms.onAlarm.addListener((a) => {
  if (a.name === "self-update") { selfUpdate(); reloadIfFilesChanged(); }
});
chrome.runtime.onInstalled.addListener(async () => {
  const { justUpdated: j } = await chrome.storage.local.get("justUpdated");
  if (j && j.to === VER && Date.now() - j.at < 10 * 60e3) notify(`YT Offline อัปเดตเป็น v${VER} แล้ว ✅`, "อัปเดตอัตโนมัติจาก GitHub");
});

// ---------- right-click menu ----------
const MENU = [
  ["mp4", "โหลดเป็น MP4 (วิดีโอ)"],
  ["mp3", "โหลดเป็น MP3 (เพลง)"],
  ["both", "โหลดทั้ง MP4 + MP3"],
];
chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
    for (const [id, title] of MENU) {
      chrome.contextMenus.create({
        id,
        title,
        contexts: ["link", "page", "video"],
        documentUrlPatterns: ["https://www.youtube.com/*", "https://m.youtube.com/*", "https://music.youtube.com/*", "https://*.facebook.com/*"],
      });
    }
  });
});
chrome.contextMenus.onClicked.addListener((info, tab) => {
  const url = info.linkUrl || info.srcUrl || info.pageUrl || tab?.url;
  if (!url || !/youtube\.com|youtu\.be|facebook\.com|fb\.watch/.test(url)) return;
  const title = info.linkUrl ? "" : cleanTitle(tab?.title);
  startDownload({ url, format: info.menuItemId, title });
});
