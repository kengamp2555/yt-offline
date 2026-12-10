// Floating "download" button on YouTube watch / shorts pages.
(() => {
  const ID = "ytoff-fab";
  const OPTIONS = [
    ["mp4", "🎬 MP4 วิดีโอ"],
    ["mp3", "🎵 MP3 เพลง"],
    ["both", "MP4 + MP3"],
  ];

  function isVideoPage() {
    return location.pathname === "/watch" || location.pathname.startsWith("/shorts/");
  }

  function videoTitle() {
    const h = document.querySelector("ytd-watch-metadata h1, h1.ytd-watch-metadata");
    return (h?.textContent || document.title.replace(/ - YouTube$/, "")).trim();
  }

  function build() {
    const root = document.createElement("div");
    root.id = ID;
    const main = document.createElement("button");
    main.className = "ytoff-main";
    main.title = "YT Offline – ดาวน์โหลด";
    main.textContent = "⬇";
    const menu = document.createElement("div");
    menu.className = "ytoff-menu";
    for (const [fmt, label] of OPTIONS) {
      const b = document.createElement("button");
      b.textContent = label;
      b.onclick = async () => {
        menu.classList.remove("open");
        await chrome.runtime.sendMessage({ cmd: "download", url: location.href, format: fmt, title: videoTitle() });
        toast(`เพิ่มเข้าคิวแล้ว: ${label}`);
      };
      menu.append(b);
    }
    main.onclick = () => menu.classList.toggle("open");
    document.addEventListener("click", (e) => { if (!root.contains(e.target)) menu.classList.remove("open"); });
    root.append(menu, main);
    document.body.append(root);
    return root;
  }

  function toast(text) {
    const t = document.createElement("div");
    t.className = "ytoff-toast";
    t.textContent = text;
    document.body.append(t);
    setTimeout(() => t.remove(), 2500);
  }

  function sync() {
    const el = document.getElementById(ID) || build();
    el.style.display = isVideoPage() ? "" : "none";
  }

  // YouTube is a single-page app: re-check on its navigation event.
  document.addEventListener("yt-navigate-finish", sync);
  sync();
})();
