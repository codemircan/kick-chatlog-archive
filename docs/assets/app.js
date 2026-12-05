// Site kabuğu: hash router + ağaç yükleme + görüntüleme görünümleri (DOM glue).
// Saf mantık docs/assets/core.js içindedir; buradaki her şey tarayıcıda doğrulanır.
import {
  extractLogFiles,
  buildRawUrl,
  formatTime,
  highlightHtml,
  isTreeCacheFresh,
  normalizeStoredMessage,
  searchAll,
  createByteCache,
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
 * `#/ara` → `{name: "search"}` (arama görünümü `views` tablosunda kayıtlı).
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
  search: renderSearch,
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
  for (const entry of messages) {
    frag.append(buildMsgLine(normalizeStoredMessage(entry, { channel: file.channel, date: file.date })));
  }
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

// --- Arama görünümü (tüm geçmiş) ---

const searchCache = createByteCache({ maxBytes: 32 * 1024 * 1024 }); // yaşam boyu tek önbellek (32 MB)
const SEARCH_VISIBLE = 500; // ilk gösterilen sonuç; sonrası "Daha fazla göster" (DOM şişmesin)
let searchScan = null; // etkin taramanın AbortController'ı (rota değişince iptal)

/** raw dosyayı metin çeker — `searchAll`'ın fetchJson sözleşmesi (hata → dosya hatası sayılır). */
async function fetchJson(url, opts) {
  const res = await fetch(url, opts);
  if (!res.ok) throw new Error(`Dosya alınamadı (HTTP ${res.status})`);
  return res.text();
}

/** Tek arama sonucu satırı: HH:MM + kullanıcı + mesaj; query eşleşmeleri `<mark>` ile vurgulu. */
function buildSearchRow(msg, query) {
  const line = el("div", "msg");
  line.append(el("span", "msg-time", formatTime(msg.timestamp)));
  const user = el("span", "msg-user");
  user.innerHTML = highlightHtml(String(msg.user ?? ""), query);
  line.append(user);
  const text = el("span", "msg-text");
  text.innerHTML = highlightHtml(String(msg.message ?? ""), query);
  line.append(text);
  if (msg.reply) {
    const reply = el("div", "msg-reply");
    reply.innerHTML = highlightHtml(String(msg.reply), query);
    line.append(reply);
  }
  return line;
}

/** Biriken sonuçları kanal — tarih grupları halinde akıtır; DOM yalnız `limit`'e kadar satır tutar. */
function appendSearchRows(session) {
  const upto = Math.min(session.results.length, session.limit);
  for (let i = session.rendered; i < upto; i++) {
    const m = session.results[i];
    const key = `${m.channel}/${m.date}`; // kanal "/" içeremez (yol segmenti)
    let body = session.groups.get(key);
    if (!body) {
      const group = el("div", "result-group");
      group.append(el("h3", null, `${m.channel} — ${m.date} (UTC)`));
      body = el("div", "chat");
      group.append(body);
      session.els.resultsEl.append(group);
      session.groups.set(key, body);
    }
    const a = document.createElement("a");
    a.href = `#/kanal/${encodeURIComponent(m.channel)}/${m.date}`;
    a.style.display = "block"; // satırın tamamı gün görünümüne gider
    a.append(buildSearchRow(m, session.query));
    body.append(a);
  }
  session.rendered = upto;
}

/** İlerleme, hata sayacı, İptal/Devam et/Daha fazla göster ve boş durum görünürlüğünü eşitler. */
function updateSearchChrome(session) {
  const els = session.els;
  els.cancelBtn.disabled = !session.running;
  els.errorBox.hidden = session.errors === 0;
  if (session.errors > 0) els.errorP.textContent = `${session.errors} dosya okunamadı`;
  // Kesinti/hata: taranan kısım korunur + "Devam et" (start = done ile sürer)
  const interrupted =
    !session.running &&
    (session.errors > 0 || session.done < session.total || session.aborted || session.scanError != null);
  els.continueBtn.hidden = !interrupted;
  els.moreBtn.hidden = session.results.length <= session.limit;
  els.empty.hidden = session.running || session.results.length > 0;
}

/** Taramayı `start`'tan sürdürür (kısmi sonuçlar + gruplar aynen kalır). */
async function runScan(session, start) {
  const els = session.els;
  const baseErrors = session.errors; // önceki taramaların hataları sayıma dahil
  session.running = true;
  session.aborted = false;
  session.scanError = null;
  updateSearchChrome(session);
  try {
    for await (const y of searchAll(state.files, {
      query: session.query,
      channel: session.channel,
      fetchJson,
      cache: searchCache,
      signal: session.controller.signal,
      start,
      onProgress: ({ done, total }) => {
        session.done = done;
        session.total = total;
        els.progress.textContent = `${done}/${total} gün tarandı`;
      },
    })) {
      if (session.seq !== renderSeq) return; // rota değişti
      session.done = y.done;
      session.total = y.total;
      session.errors = baseErrors + y.errors;
      for (const m of y.matches) session.results.push(m);
      appendSearchRows(session);
      updateSearchChrome(session);
    }
  } catch (err) {
    if (session.seq !== renderSeq) return;
    if (err?.name === "AbortError") session.aborted = true; // İptal: taranan kısım korunur
    else session.scanError = err; // ağ/beklenmeyen hata: taranan kısım + Devam et
  } finally {
    session.running = false;
    if (session.seq === renderSeq) {
      els.progress.textContent = `${session.done}/${session.total} gün tarandı`;
      updateSearchChrome(session);
    }
  }
}

/** Taramayı yeni AbortController ile başlatır; beklenmeyen çökme hata ekranına düşer. */
function startSearchScan(session, start) {
  session.controller = new AbortController();
  searchScan = session.controller;
  runScan(session, start).catch((err) => {
    if (session.seq !== renderSeq) return;
    state.error = err;
    render();
  });
}

function renderSearch(route, seq) {
  const rawQuery = route.query.get("s");
  const query = (rawQuery ?? "").trim();
  const channels = [...new Set(state.files.map((f) => f.channel))].sort((a, b) =>
    a.localeCompare(b)
  );
  const rawChannel = route.query.get("kanal") ?? "";
  const channel = channels.includes(rawChannel) ? rawChannel : ""; // bilinmeyen kanal → Tümü

  // Form: arama kutusu + kanal seçimi ("Tümü") + Ara + İptal
  const form = document.createElement("form");
  form.className = "search-form";
  const input = document.createElement("input");
  input.type = "search";
  input.name = "q";
  input.placeholder = "Tüm geçmişte ara…";
  input.setAttribute("aria-label", "Ara");
  input.value = rawQuery ?? "";
  const select = document.createElement("select");
  select.name = "kanal";
  select.setAttribute("aria-label", "Kanal");
  select.style.cssText =
    "background:#161a21;color:#e6e6e6;border:1px solid #2a2f3a;border-radius:6px;padding:0.5rem 0.65rem;font:inherit";
  const optAll = document.createElement("option");
  optAll.value = "";
  optAll.textContent = "Tümü";
  select.append(optAll);
  for (const ch of channels) {
    const opt = document.createElement("option");
    opt.value = ch;
    opt.textContent = ch;
    select.append(opt);
  }
  select.value = channel; // çözümlenmiş değer: select ve tarama aynı kanalı görür
  const submitBtn = el("button", "btn", "Ara");
  submitBtn.type = "submit";
  const cancelBtn = el("button", "btn", "İptal");
  cancelBtn.type = "button";
  cancelBtn.disabled = true; // yalnız tarama sürerken etkin
  form.append(input, select, submitBtn, cancelBtn);

  const warning = el("p", "empty", "En az 2 karakter yazın");
  warning.hidden = true;
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const data = new FormData(form);
    const q = String(data.get("q") ?? "").trim();
    if (q.length < 2) {
      warning.hidden = false; // kısa sorgu: uyarı, arama yok
      return;
    }
    const kanal = String(data.get("kanal") ?? "");
    const params = new URLSearchParams({ s: q });
    if (kanal) params.set("kanal", kanal); // URL durumu: #/ara?s=<q>&kanal=<ad>
    warning.hidden = true; // geçerli sorgu: eski uyarı kalksın
    const newHash = `#/ara?${params.toString()}`;
    if (location.hash === newHash) {
      render(); // aynı hash: hashchange tetiklenmez → doğrudan yeniden tara (aynı-sorgu tekrarı)
    } else {
      location.hash = newHash;
    }
  });
  viewEl.append(form, warning);

  if (rawQuery == null) return; // s yok: yalnız form
  if (query.length < 2) {
    warning.hidden = false; // rota URL'den de kısa sorgu gelebilir: uyarı, arama yok
    return;
  }

  // Sonuç alanı
  viewEl.append(el("h2", null, `Arama: ${query}`));
  const progress = el("p", "stats", "Taranıyor…");
  const errorBox = el("div", "error");
  const errorP = el("p", null, "");
  errorBox.append(errorP);
  errorBox.hidden = true;
  const resultsEl = el("div", "results");
  const empty = el("p", "empty", "Arama sonucu yok");
  empty.hidden = true;
  const moreBtn = el("button", "btn", "Daha fazla göster");
  moreBtn.hidden = true;
  const continueBtn = el("button", "btn", "Devam et");
  continueBtn.hidden = true;
  viewEl.append(progress, errorBox, resultsEl, empty, moreBtn, continueBtn);

  const session = {
    controller: null,
    running: false,
    aborted: false,
    scanError: null,
    done: 0,
    total: 0,
    errors: 0,
    query,
    channel: channel || null,
    results: [],
    limit: SEARCH_VISIBLE,
    rendered: 0,
    groups: new Map(),
    seq,
    els: { progress, errorBox, errorP, resultsEl, empty, moreBtn, continueBtn, cancelBtn },
  };

  cancelBtn.addEventListener("click", () => session.controller?.abort());
  moreBtn.addEventListener("click", () => {
    session.limit += SEARCH_VISIBLE;
    appendSearchRows(session);
    updateSearchChrome(session);
  });
  continueBtn.addEventListener("click", () => {
    if (session.running) return;
    // Tamamlanmış-ama-hatalı tarama: baştan dene (başarısız dosyalar taze çekilir,
    // başarılılar önbellekten); sayaç yeniden denemeyi yansıtsın diye sıfırlanır.
    // Diğer kesintilerde brief'in start = done davranışı değişmez.
    const completedWithErrors =
      session.done >= session.total &&
      session.errors > 0 &&
      !session.aborted &&
      !session.scanError;
    if (completedWithErrors) {
      session.errors = 0;
      // Yeniden başlangıç: taze render'ınki gibi sonuç durumunu ve DOM'u sıfırla
      // (baştan tarama aynı eşleşmeleri yeniden üretir — yinelenen satır olmasın)
      session.results = [];
      session.rendered = 0;
      session.groups = new Map();
      session.limit = SEARCH_VISIBLE;
      session.els.resultsEl.replaceChildren();
      startSearchScan(session, 0);
    } else {
      startSearchScan(session, session.done);
    }
  });

  startSearchScan(session, 0);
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
  searchScan?.abort(); // rota değişti: etkin arama taramasını iptal et
  searchScan = null;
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
  try {
    await view(route, seq);
  } catch (err) {
    if (seq !== renderSeq) return; // rota değişti
    state.error = err; // görünüm hatası → hata ekranı (Tekrar dene → boot)
    render();
  }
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
