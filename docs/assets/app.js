// Site kabuğu: hash router + ağaç yükleme + görüntüleme görünümleri (DOM glue).
// Saf mantık docs/assets/core.js içindedir; buradaki her şey tarayıcıda doğrulanır.
import {
  extractLogFiles,
  buildRawUrl,
  formatTime,
  highlightHtml,
  isTreeCacheFresh,
} from "./core.js";

const TREE_URL = "https://api.github.com/repos/codemircan/kick-chatlog-archive/git/trees/master?recursive=1";
const TREE_KEY = "kick-tree-v1";
const TREE_TTL_MS = 600_000; // 10 dk

const app = document.getElementById("app");

// --- Uygulama durumu ---
const state = {
  loading: false,
  files: null,   // extractLogFiles çıktısı (yeni→eski)
  warning: null, // bayat önbellek uyarısı (rozet metni)
  error: null,   // ağaç listesi erişim hatası
};
let renderSeq = 0; // rota değişince eski (askıdaki) render yazmasın
let badgeEl = null;
let viewEl = null;

// --- Tree önbelleği (localStorage) ---

function readTreeCache() {
  try {
    const raw = localStorage.getItem(TREE_KEY);
    if (!raw) return null;
    const entry = JSON.parse(raw);
    return entry && Array.isArray(entry.files) ? entry : null;
  } catch {
    return null; // bozuk kayıt / özel mod
  }
}

function writeTreeCache(entry) {
  try {
    localStorage.setItem(TREE_KEY, JSON.stringify(entry));
  } catch {
    // kota dolu / depolama kapalı: önbelleksiz çalışmaya devam
  }
}

/**
 * Ağaç listesini çeker. Taze önbellek varsa `If-None-Match` ile doğrular
 * (304 → önbellekten); 200 → `extractLogFiles` + kaydet. 403 (API limiti)
 * → bayat önbellek varsa onu kullan + uyarı rozeti, yoksa hata. `truncated`
 * hatası mesajıyla aynen yukarı taşınır.
 * @returns {Promise<{files: object[], warning: string|null}>}
 */
async function loadTree() {
  const entry = readTreeCache();
  const fresh = isTreeCacheFresh(entry, Date.now(), TREE_TTL_MS);
  const headers = {};
  if (fresh && entry.etag) headers["If-None-Match"] = entry.etag;

  let res;
  try {
    res = await fetch(TREE_URL, { headers });
  } catch {
    throw new Error("Ağaç listesi alınamadı — ağ hatası");
  }

  if (res.status === 304 && entry) {
    return { files: entry.files, warning: null };
  }

  if (res.status === 403) {
    if (entry && entry.files) {
      return {
        files: entry.files,
        warning: "GitHub API limiti doldu — önbellekteki liste gösteriliyor",
      };
    }
    throw new Error("GitHub API limiti doldu — liste alınamadı");
  }

  if (!res.ok) {
    throw new Error(`Liste alınamadı (HTTP ${res.status})`);
  }

  let data;
  try {
    data = await res.json();
  } catch {
    throw new Error("Ağaç listesi geçersiz (JSON okunamadı)");
  }
  const files = extractLogFiles(data); // truncated ise Türkçe mesajıyla fırlatır
  writeTreeCache({ etag: res.headers.get("etag"), ts: Date.now(), files });
  return { files, warning: null };
}

// --- Router ---

function safeDecode(s) {
  try {
    return decodeURIComponent(s);
  } catch {
    return s; // bozuk yüzde-kaçışlı rota parametresi
  }
}

/**
 * Hash'i rotaya ayrıştırır. Bilinmeyen rotalar → ana sayfa.
 * `#/ara` arama görünümü bu tabloya kaydedilmediği sürece ana sayfaya düşer
 * (Task 6 görünümü `views` nesnesine `search` anahtarıyla eklenir).
 */
function parseRoute(hash) {
  const raw = (hash || "").replace(/^#/, "");
  const [path, search = ""] = raw.split("?");
  const query = new URLSearchParams(search);
  const segments = path.split("/").filter((s) => s !== "").map(safeDecode);
  if (segments.length === 0) return { name: "home", query };
  if (segments[0] === "kanal") {
    if (segments.length === 2) return { name: "channel", channel: segments[1], query };
    if (segments.length === 3) return { name: "day", channel: segments[1], date: segments[2], query };
    return { name: "home", query };
  }
  if (segments[0] === "ara") return { name: "search", query };
  return { name: "home", query };
}

const views = {
  home: renderHome,
  channel: renderChannel,
  day: renderDay,
};

// --- Yardımcılar ---

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text; // rota parametreleri dâhil, ham metin textContent ile
  return node;
}

function renderErrorScreen(container, err, retry) {
  const box = el("div", "error");
  box.append(el("p", null, err.message));
  const btn = el("button", "btn", "Tekrar dene");
  btn.addEventListener("click", retry);
  box.append(btn);
  container.replaceChildren(box);
}

/** Tek mesaj satırı: HH:MM (gri) + kullanıcı (renkli) + mesaj; reply tırnaklı alt satır. */
function buildMsgLine(msg) {
  const line = el("div", "msg");
  line.append(el("span", "msg-time", formatTime(msg.timestamp)));
  const user = el("span", "msg-user");
  user.innerHTML = highlightHtml(String(msg.user ?? ""), "");
  line.append(user);
  const text = el("span", "msg-text");
  text.innerHTML = highlightHtml(String(msg.message ?? ""), "");
  line.append(text);
  if (msg.reply) {
    const reply = el("div", "msg-reply");
    reply.innerHTML = highlightHtml(String(msg.reply), "");
    line.append(reply);
  }
  return line;
}

/** Gün dosyasını raw'dan çeker ve satırları tek `DocumentFragment` ile bir kez DOM'a ekler. */
async function renderDayMessages(file, container, seq) {
  let messages;
  try {
    const res = await fetch(buildRawUrl(file.path));
    if (!res.ok) throw new Error(`Dosya alınamadı (HTTP ${res.status})`);
    messages = await res.json();
  } catch (err) {
    if (seq !== renderSeq) return; // rota değişti
    renderErrorScreen(container, err, () => render());
    return;
  }
  if (seq !== renderSeq) return;
  if (!Array.isArray(messages) || messages.length === 0) {
    container.append(el("p", "empty", "Bu gün için mesaj yok"));
    return;
  }
  const frag = document.createDocumentFragment();
  for (const msg of messages) frag.append(buildMsgLine(msg));
  container.append(frag); // 26k satır tek seferde DOM'a eklenir
}

// --- Görünümler ---

function renderHome(route, seq) {
  const files = state.files;
  const channels = [...new Set(files.map((f) => f.channel))].sort((a, b) => a.localeCompare(b));
  const newest = files[0].date;
  const oldest = files[files.length - 1].date;

  viewEl.append(
    el("p", "stats", `${channels.length} kanal · ${files.length} gün dosyası · ${oldest} – ${newest}`)
  );

  const form = document.createElement("form");
  form.className = "search-form";
  const input = document.createElement("input");
  input.type = "search";
  input.name = "q";
  input.placeholder = "Tüm geçmişte ara…";
  input.setAttribute("aria-label", "Ara");
  const btn = el("button", "btn", "Ara");
  btn.type = "submit";
  form.append(input, btn);
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const q = new FormData(form).get("q") ?? "";
    location.hash = `#/ara?s=${encodeURIComponent(String(q))}`;
  });
  viewEl.append(form);

  viewEl.append(el("h2", null, "Kanallar"));
  const list = document.createElement("ul");
  list.className = "channel-list";
  for (const ch of channels) {
    const li = document.createElement("li");
    const a = document.createElement("a");
    a.href = `#/kanal/${encodeURIComponent(ch)}`;
    a.textContent = ch;
    li.append(a);
    list.append(li);
  }
  viewEl.append(list);
}

async function renderChannel(route, seq) {
  const files = state.files.filter((f) => f.channel === route.channel);
  if (files.length === 0) {
    viewEl.append(el("p", "empty", "Kanal bulunamadı"));
    return;
  }

  viewEl.append(el("h2", null, route.channel));
  viewEl.append(el("p", "stats", `${files.length} gün`));

  viewEl.append(el("h3", null, "Günler"));
  const list = document.createElement("ul");
  list.className = "day-list";
  for (const f of files) {
    const li = document.createElement("li");
    const a = document.createElement("a");
    a.href = `#/kanal/${encodeURIComponent(route.channel)}/${f.date}`;
    a.textContent = f.date;
    li.append(a);
    list.append(li);
  }
  viewEl.append(list);

  // En yeni günün akışı
  viewEl.append(el("h3", null, `${files[0].date} (UTC)`));
  const flow = el("div", "chat");
  viewEl.append(flow);
  await renderDayMessages(files[0], flow, seq);
}

async function renderDay(route, seq) {
  const file = state.files.find(
    (f) => f.channel === route.channel && f.date === route.date
  );
  if (!file) {
    const channelExists = state.files.some((f) => f.channel === route.channel);
    viewEl.append(el("p", "empty", channelExists ? "Gün bulunamadı" : "Kanal bulunamadı"));
    return;
  }
  viewEl.append(el("h2", null, `${route.channel} — ${route.date} (UTC)`));
  const flow = el("div", "chat");
  viewEl.append(flow);
  await renderDayMessages(file, flow, seq);
}

// --- Kabuk ve render döngüsü ---

function initShell() {
  const header = document.createElement("header");
  header.className = "site-header";
  const h1 = document.createElement("h1");
  const homeLink = document.createElement("a");
  homeLink.href = "#/";
  homeLink.textContent = "Kick Sohbet Arşivi";
  h1.append(homeLink);
  header.append(h1);

  badgeEl = el("div", "badge");
  badgeEl.hidden = true;
  viewEl = el("main", "view");

  app.replaceChildren(header, badgeEl, viewEl);
}

function renderChrome() {
  badgeEl.textContent = state.warning ?? "";
  badgeEl.hidden = state.warning == null;
}

async function render() {
  const seq = ++renderSeq;
  renderChrome();
  viewEl.replaceChildren();

  if (state.loading) {
    viewEl.append(el("p", "empty", "Yükleniyor…"));
    return;
  }
  if (state.error) {
    renderErrorScreen(viewEl, state.error, () => boot());
    return;
  }
  if (state.files.length === 0) {
    viewEl.append(el("p", "empty", "Henüz push edilmiş sohbet verisi yok"));
    return;
  }

  const route = parseRoute(location.hash);
  const view = views[route.name] ?? views.home; // bilinmeyen rota → ana sayfa
  await view(route, seq);
}

async function boot() {
  state.loading = true;
  state.error = null;
  state.files = null;
  state.warning = null;
  render(); // yükleniyor ekranı
  try {
    const { files, warning } = await loadTree();
    state.files = files;
    state.warning = warning;
  } catch (err) {
    state.error = err;
    state.loading = false;
    render();
    return;
  }
  state.loading = false;
  render();
}

initShell();
window.addEventListener("hashchange", () => render());
boot();
