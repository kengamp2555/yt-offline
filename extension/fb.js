// YT Offline – drop box on Facebook.
// Drag an image (or the ⬇ chip that appears on videos, or a post/video link)
// into the box to download it. Images are saved by Chrome, videos by yt-dlp.
(() => {
  if (window.__ytoffFb) return;
  window.__ytoffFb = true;

  const VIDEO_LINK_RE = /\/(reel|reels|videos|watch)\/|\/watch\/?\?v=|[?&]v=\d|\/share\/(v|r)\/|fb\.watch\//;
  const POST_LINK_RE = /\/posts\/|\/permalink\.php|story_fbid=|\/share\/p\/|\/photo(\.php|\/)|fbid=/;
  const YT_RE = /(youtube\.com\/(watch|shorts|playlist)|youtu\.be\/)/;

  let dragInfo = null; // what the user started dragging (same document, so we can inspect it)
  let settings = { fbBox: true, fbBoxPos: null, fbBoxMin: false };

  // ---------------- helpers ----------------
  function absUrl(href) {
    try {
      const u = new URL(href, location.href);
      if (!/^https?:$/.test(u.protocol)) return null;
      // Strip Facebook tracking params; they make URLs huge and change per view.
      for (const k of [...u.searchParams.keys()]) {
        if (k.startsWith("__") || k === "ref" || k === "comment_id" || k === "notif_id" || k === "notif_t") {
          u.searchParams.delete(k);
        }
      }
      u.hash = "";
      return u.toString();
    } catch {
      return null;
    }
  }

  function bestImageSrc(img) {
    if (img.tagName === "image") return img.href?.baseVal || img.getAttribute("xlink:href");
    let best = img.currentSrc || img.src;
    let bestW = img.naturalWidth || 0;
    for (const part of (img.srcset || "").split(",")) {
      const [u, w] = part.trim().split(/\s+/);
      const n = parseInt(w, 10);
      if (u && n > bestW) { best = u; bestW = n; }
    }
    return best && !best.startsWith("data:") ? best : null;
  }

  function postOf(el) {
    // Feed post, or the photo/video viewer dialog. Never the whole feed, or
    // we'd pick up some other post's video link.
    return el.closest('div[aria-posinset], [data-pagelet^="FeedUnit"], [role="article"], [role="dialog"]');
  }

  // Nearest ancestor (a few levels up) that contains a <video>.
  function playerOf(el) {
    let n = el;
    for (let i = 0; n && i < 10; i++, n = n.parentElement) {
      if (n.tagName === "VIDEO") return n;
      const v = n.querySelector?.("video");
      if (v) return v;
    }
    return null;
  }

  function isMediaUrl(u) {
    return !!u && (YT_RE.test(u) || VIDEO_LINK_RE.test(u) || POST_LINK_RE.test(u));
  }

  // Facebook leaves many post links as href="#" and fills in the real URL
  // only when the mouse goes over them. Nudge them so we can read the URL.
  function primeLinks(scope) {
    for (const a of scope.querySelectorAll('a[href="#"], a[href$="#"], a[role="link"]:not([href])')) {
      for (const type of ["mouseover", "mouseenter", "focusin"]) {
        a.dispatchEvent(new (type === "focusin" ? FocusEvent : MouseEvent)(type, { bubbles: type !== "mouseenter" }));
      }
    }
  }

  function findMediaLink(scope) {
    const links = [...scope.querySelectorAll("a[href]")].map((a) => a.href);
    return links.find((h) => VIDEO_LINK_RE.test(h)) || links.find((h) => POST_LINK_RE.test(h)) || null;
  }

  function videoUrlFor(el) {
    // Watching a single video / reel: the page itself is the video.
    if (VIDEO_LINK_RE.test(location.href)) {
      const scope = postOf(el);
      if (!scope || scope.getAttribute("role") === "dialog") {
        return absUrl(location.href);
      }
    }
    const scope = postOf(el);
    if (!scope) return VIDEO_LINK_RE.test(location.href) ? absUrl(location.href) : null;
    let found = findMediaLink(scope);
    if (!found) {
      primeLinks(scope);
      found = findMediaLink(scope);
    }
    if (!found && VIDEO_LINK_RE.test(location.href)) found = location.href;
    const url = found && absUrl(found);
    return isMediaUrl(url) ? url : null;
  }

  function postTitle(el) {
    const scope = postOf(el);
    const t = scope?.querySelector('[data-ad-preview="message"], [data-ad-comet-preview="message"], div[dir="auto"]')?.textContent;
    return (t || document.title || "").replace(/\s+/g, " ").trim().slice(0, 80);
  }

  function inspect(el) {
    if (!el || el.nodeType !== 1) return null;
    if (el.id === "ytoff-chip") return { kind: el.dataset.url ? "video" : "novideo", url: el.dataset.url, title: el.dataset.title };
    const img = el.closest("img, image") || (el.tagName === "A" ? el.querySelector("img") : null);
    const player = playerOf(el);
    if (player && (!img || player.contains(img) || player.parentElement?.contains(img))) {
      const url = videoUrlFor(player);
      if (url) return { kind: "video", url, title: postTitle(player) };
    }
    if (img) {
      const src = bestImageSrc(img);
      if (src) return { kind: "image", url: src, title: postTitle(img) };
    }
    const a = el.closest("a[href]");
    const fromLink = a ? classifyUrl(a.href, postTitle(a)) : null;
    if (fromLink) return fromLink;
    // Dragged something else inside a post: use the post's video if it has one.
    const post = postOf(el);
    if (post?.querySelector("video")) {
      const url = videoUrlFor(post.querySelector("video"));
      if (url) return { kind: "video", url, title: postTitle(post) };
    }
    return { kind: "none" };
  }

  function classifyUrl(url, title = "") {
    url = absUrl(url);
    if (!url) return null;
    if (isMediaUrl(url)) return { kind: "video", url, title };
    if (/\.(jpe?g|png|webp|gif)(\?|$)/i.test(url) || /scontent|fbcdn\.net/.test(url)) return { kind: "image", url, title };
    return null; // e.g. "#" or the home feed – not something we can download
  }

  // ---------------- drop box ----------------
  const box = document.createElement("div");
  box.id = "ytoff-box";
  box.innerHTML = `
    <div class="hdr" title="ลากตรงนี้เพื่อย้ายกล่อง">
      <span>⬇ ลากมาวางที่นี่</span>
      <button class="min" title="ย่อ/ขยาย">–</button>
    </div>
    <div class="zone" data-fmt="media"><b>🖼 🎬</b><span>รูป / วิดีโอ (MP4)</span></div>
    <div class="zone" data-fmt="mp3"><b>🎵</b><span>เสียง MP3</span></div>
    <div class="msg"></div>`;
  const fab = document.createElement("button");
  fab.id = "ytoff-boxfab";
  fab.title = "YT Offline – เปิดกล่องดาวน์โหลด";
  fab.textContent = "⬇";

  function mount() {
    if (!document.body) return;
    if (!box.isConnected) document.body.append(box);
    if (!fab.isConnected) document.body.append(fab);
    applySettings();
  }

  function applySettings() {
    const on = settings.fbBox !== false;
    const min = !!settings.fbBoxMin;
    box.style.display = on && !min ? "" : "none";
    fab.style.display = on && min ? "" : "none";
    if (settings.fbBoxPos) {
      box.style.left = settings.fbBoxPos.x + "px";
      box.style.top = settings.fbBoxPos.y + "px";
    }
  }

  function setMsg(text, ok = true) {
    const m = box.querySelector(".msg");
    m.textContent = text;
    m.className = "msg show " + (ok ? "ok" : "bad");
    clearTimeout(setMsg.t);
    setMsg.t = setTimeout(() => (m.className = "msg"), 3500);
  }

  box.querySelector(".min").onclick = () => chrome.storage.sync.set({ fbBoxMin: true });
  fab.onclick = () => chrome.storage.sync.set({ fbBoxMin: false });

  // Move the box by its header.
  box.querySelector(".hdr").addEventListener("mousedown", (e) => {
    if (e.target.closest("button")) return;
    e.preventDefault();
    const r = box.getBoundingClientRect();
    const dx = e.clientX - r.left, dy = e.clientY - r.top;
    const move = (ev) => {
      const x = Math.max(0, Math.min(innerWidth - r.width, ev.clientX - dx));
      const y = Math.max(0, Math.min(innerHeight - r.height, ev.clientY - dy));
      box.style.left = x + "px";
      box.style.top = y + "px";
    };
    const up = () => {
      removeEventListener("mousemove", move);
      removeEventListener("mouseup", up);
      chrome.storage.sync.set({ fbBoxPos: { x: parseInt(box.style.left), y: parseInt(box.style.top) } });
    };
    addEventListener("mousemove", move);
    addEventListener("mouseup", up);
  });

  // Track what is being dragged anywhere on the page.
  document.addEventListener("dragstart", (e) => {
    if (box.contains(e.target)) return;
    dragInfo = inspect(e.target);
    box.classList.add("dragging");
    if (settings.fbBox !== false && settings.fbBoxMin) { box.style.display = ""; box.dataset.peek = "1"; }
  }, true);
  document.addEventListener("dragend", () => {
    box.classList.remove("dragging");
    if (box.dataset.peek) { delete box.dataset.peek; applySettings(); }
    setTimeout(() => (dragInfo = null), 0);
  }, true);

  for (const zone of box.querySelectorAll(".zone")) {
    zone.addEventListener("dragover", (e) => { e.preventDefault(); e.dataTransfer.dropEffect = "copy"; zone.classList.add("over"); });
    zone.addEventListener("dragleave", () => zone.classList.remove("over"));
    zone.addEventListener("drop", async (e) => {
      e.preventDefault();
      e.stopPropagation();
      zone.classList.remove("over");
      const dt = e.dataTransfer;
      const dropped = (dt.getData("text/uri-list") || dt.getData("text/plain") || "").split("\n")[0].trim();
      const info = dragInfo || (dropped ? classifyUrl(dropped) : null);
      await handle(info, zone.dataset.fmt);
    });
  }

  async function handle(info, fmt) {
    if (!info?.url) {
      setMsg(info?.kind === "novideo"
        ? "หาลิงก์ของคลิปนี้ไม่เจอ (โพสต์โฆษณามักไม่มีลิงก์) – ลองคลิกเปิดคลิปให้เต็มจอก่อน แล้วค่อยกด ⬇ อีกครั้ง"
        : "ไม่เจอรูปหรือวิดีโอ – ลองลากปุ่ม ⬇ บนวิดีโอ หรือลากเวลาโพสต์มาแทน", false);
      return;
    }
    try {
      if (info.kind === "image") {
        if (fmt === "mp3") { setMsg("รูปภาพแปลงเป็น MP3 ไม่ได้ – วางที่ช่องบนแทน", false); return; }
        await chrome.runtime.sendMessage({ cmd: "saveImage", url: info.url, title: info.title, page: location.href });
        setMsg("🖼 กำลังบันทึกรูป…");
      } else {
        await chrome.runtime.sendMessage({ cmd: "download", url: info.url, format: fmt === "mp3" ? "mp3" : "mp4", title: info.title });
        setMsg(fmt === "mp3" ? "🎵 เพิ่มเข้าคิว MP3 แล้ว" : "🎬 เพิ่มเข้าคิววิดีโอแล้ว");
      }
    } catch (err) {
      setMsg("ส่งงานไม่สำเร็จ – ลองรีเฟรชหน้า (" + err.message + ")", false);
    }
  }

  // ---------------- ⬇ chip on videos ----------------
  const chip = document.createElement("div");
  chip.id = "ytoff-chip";
  chip.draggable = true;
  chip.textContent = "⬇";
  chip.title = "ลากไปที่กล่อง หรือคลิกเพื่อโหลดวิดีโอ";
  let chipVideo = null;

  chip.addEventListener("dragstart", (e) => {
    e.dataTransfer.setData("text/uri-list", chip.dataset.url || "");
    e.dataTransfer.effectAllowed = "copy";
  });
  chip.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    handle({ kind: chip.dataset.url ? "video" : "novideo", url: chip.dataset.url, title: chip.dataset.title }, "media");
  });

  function placeChip() {
    if (!chipVideo || !chipVideo.isConnected) return hideChip();
    const r = chipVideo.getBoundingClientRect();
    if (r.width < 160 || r.height < 90 || r.bottom < 0 || r.top > innerHeight) return hideChip();
    chip.style.left = r.left + 10 + "px";
    chip.style.top = Math.max(r.top, 0) + 10 + "px";
    chip.style.display = "flex";
  }
  function setChipUrl(url) {
    chip.dataset.url = url || "";
    chip.classList.toggle("nourl", !url);
    chip.title = url ? "ลากไปที่กล่อง หรือคลิกเพื่อโหลดวิดีโอ" : "ยังหาลิงก์คลิปนี้ไม่เจอ – ลองเปิดคลิปให้เต็มจอ";
  }
  function hideChip() {
    chip.style.display = "none";
    chipVideo = null;
  }

  let lastMove = 0;
  document.addEventListener("mousemove", (e) => {
    if (settings.fbBox === false) return;
    const now = performance.now();
    if (now - lastMove < 120) return;
    lastMove = now;
    if (e.target === chip) return;
    // Still inside the current video?
    if (chipVideo) {
      const r = chipVideo.getBoundingClientRect();
      if (e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom) {
        if (!chip.dataset.url) setChipUrl(videoUrlFor(chipVideo)); // links may have filled in by now
        return;
      }
    }
    const v = playerOf(e.target);
    if (!v) return hideChip();
    const r = v.getBoundingClientRect();
    if (!(e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom)) return hideChip();
    chipVideo = v;
    setChipUrl(videoUrlFor(v));
    chip.dataset.title = postTitle(v);
    if (!chip.isConnected) document.body.append(chip);
    placeChip();
  }, { passive: true });
  addEventListener("scroll", () => chipVideo && placeChip(), { passive: true });

  // ---------------- settings ----------------
  chrome.storage.sync.get({ fbBox: true, fbBoxPos: null, fbBoxMin: false }, (s) => {
    settings = s;
    mount();
  });
  chrome.storage.onChanged.addListener((ch, area) => {
    if (area !== "sync") return;
    for (const k of ["fbBox", "fbBoxPos", "fbBoxMin"]) if (ch[k]) settings[k] = ch[k].newValue;
    if (ch.fbBox && ch.fbBox.newValue === false) hideChip();
    applySettings();
  });
})();
