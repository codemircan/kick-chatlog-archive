// Site kabuğu: hash router + ağaç yükleme + görüntüleme görünümleri (DOM glue).
// Saf mantık docs/assets/core.js içindedir; buradaki her şey tarayıcıda doğrulanır.
import {
  computeDayAnalytics,
  extractAuxFiles,
  extractLogFiles,
  buildRawUrl,
  formatDuration,
  formatTime,
  getModerationBadges,
  isStarredContent,
  isTreeCacheFresh,
  normalizeStoredMessage,
  parseLogText,
  parseSearchQuery,
  parseViewerText,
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
  files: null,     // extractLogFiles çıktısı (yeni→eski)
  auxFiles: null,  // Map<channel|date, {deletionsPath, moderationPath}>
  warning: null,   // bayat önbellek uyarısı (rozet metni)
  error: null,     // ağaç listesi erişim hatası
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
    return {
      files: entry.files,
      auxFiles: new Map(entry.aux ?? []),
      warning: null,
    };
  }

  if (res.status === 403) {
    if (entry && entry.files) {
      return {
        files: entry.files,
        auxFiles: new Map(entry.aux ?? []),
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
  const auxFiles = extractAuxFiles(data);
  writeTreeCache({ etag: res.headers.get("etag"), ts: Date.now(), files, aux: [...auxFiles.entries()] });
  return { files, auxFiles, warning: null };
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

/** XSS-güvenli metin + `<mark>` vurgusu (innerHTML kullanmaz). */
function appendHighlightedText(container, text, query) {
  const s = String(text ?? "");
  const q = String(query ?? "");
  if (!q) {
    container.append(document.createTextNode(s));
    return;
  }
  const lowerS = s.toLowerCase();
  const lowerQ = q.toLowerCase();
  let pos = 0;
  for (let idx = lowerS.indexOf(lowerQ); idx !== -1; idx = lowerS.indexOf(lowerQ, idx + lowerQ.length)) {
    if (idx > pos) container.append(document.createTextNode(s.slice(pos, idx)));
    const mark = document.createElement("mark");
    mark.textContent = s.slice(idx, idx + q.length);
    container.append(mark);
    pos = idx + q.length;
  }
  if (pos < s.length) container.append(document.createTextNode(s.slice(pos)));
}

/** Tek moderasyon rozeti (chip) oluşturur; erişilebilir metin + tooltip içerir. */
function buildModChip(badge) {
  const chip = el("span", `mod-chip mod-chip--${badge.kind}`, badge.label);
  chip.title = badge.tooltip;
  chip.setAttribute("aria-label", `${badge.label}: ${badge.tooltip}`);
  return chip;
}

/** Ban/timeout/unban/raid/oda modu eventini sohbet akışına karışan ayrı satır olarak çizer. */
function buildModEventLine(ev, onUserClick) {
  const modObj = ev.moderation ?? {};
  const t = modObj.type;
  const line = el("div", `mod-event mod-event--${t}`);
  line.append(el("span", "msg-time", formatTime(ev.timestamp || modObj.ts || "")));

  if (t === "raid") {
    const vStr = typeof modObj.viewers === "number" ? ` (+${modObj.viewers.toLocaleString("tr-TR")} izleyici)` : "";
    const msgStr = modObj.message ? ` "${modObj.message}"` : "";
    line.append(document.createTextNode(`— ${ev.user ?? "unknown"} raid attı${vStr}${msgStr} —`));
    return line;
  }
  if (t === "room_mode") {
    const parts = [];
    if (modObj.subMode != null) parts.push(`Sub-Only: ${modObj.subMode ? "AÇIK" : "KAPALI"}`);
    if (modObj.emoteMode != null) parts.push(`Emote-Only: ${modObj.emoteMode ? "AÇIK" : "KAPALI"}`);
    if (modObj.slowMode != null) {
      const iv = modObj.slowInterval ? ` (${modObj.slowInterval}sn)` : "";
      parts.push(`Slow Mode: ${modObj.slowMode ? `AÇIK${iv}` : "KAPALI"}`);
    }
    line.append(document.createTextNode(`— Oda modu: ${parts.join(" · ") || "güncellendi"} —`));
    return line;
  }

  const action =
    t === "ban" ? "banlandı" : t === "timeout" ? "susturuldu" : t === "unban" ? "banı kaldırıldı" : "işlem gördü";
  const dur = t === "timeout" ? formatDuration(modObj.duration) : "";
  const details = [modObj.mod ? `mod: ${modObj.mod}` : null, dur || null].filter(Boolean).join(", ");

  line.append(document.createTextNode("— "));
  if (onUserClick && ev.user) {
    const btn = el("button", "msg-user-btn", ev.user);
    btn.type = "button";
    btn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      onUserClick(ev.user);
    });
    line.append(btn);
  } else {
    line.append(document.createTextNode(String(ev.user ?? "unknown")));
  }
  line.append(document.createTextNode(` ${action}${details ? ` (${details})` : ""} —`));
  return line;
}

/** Kullanıcının ban/timeout/unban geçmişini zaman sırasıyla kutu içinde gösterir. */
function renderUserHistoryPanel(container, username, items) {
  const target = username.toLowerCase();
  const events = items
    .filter((m) => String(m.user ?? "").toLowerCase() === target && (m.kind === "event" || m.moderation || m.deleted || m.banned))
    .sort((a, b) => String(a.timestamp ?? "").localeCompare(String(b.timestamp ?? "")));

  const box = el("section", "user-history");
  const header = el("div", "user-history-header");
  header.append(el("h3", null, `${username} — Moderasyon Geçmişi (${events.length})`));
  const closeBtn = el("button", "btn", "Kapat");
  closeBtn.type = "button";
  closeBtn.addEventListener("click", () => container.replaceChildren());
  header.append(closeBtn);
  box.append(header);

  if (events.length === 0) {
    box.append(el("p", "empty", "Bu görünümde kullanıcıya ait moderasyon kaydı yok."));
  } else {
    const ul = document.createElement("ul");
    for (const ev of events) {
      const li = document.createElement("li");
      const badges = getModerationBadges(ev);
      const time = formatTime(ev.timestamp || ev.moderation?.ts || "");
      li.append(el("span", "msg-time", time));
      for (const b of badges) li.append(buildModChip(b));
      if (ev.message) {
        li.append(document.createTextNode(ev.message));
      } else if (ev.moderation?.mod) {
        li.append(document.createTextNode(`Mod: ${ev.moderation.mod}`));
      }
      ul.append(li);
    }
    box.append(ul);
  }
  container.replaceChildren(box);
}

/** Tek mesaj satırı: HH:MM + rozetler + kullanıcı + mesaj; reply tırnaklı alt satır. */
function buildMsgLine(msg, { query = "", onUserClick } = {}) {
  if (msg.kind === "event") {
    return buildModEventLine(msg, onUserClick);
  }
  const line = el("div", "msg");
  const isBannedOrDeleted = msg.deleted === true || msg.banned === true || msg.moderation?.type === "ban";
  if (isBannedOrDeleted) line.classList.add("msg--deleted");
  if (isStarredContent(msg.message)) line.classList.add("msg--starred");

  line.append(el("span", "msg-time", formatTime(msg.timestamp)));
  for (const b of getModerationBadges(msg)) {
    line.append(buildModChip(b));
  }

  const user = el("span", "msg-user");
  if (onUserClick && msg.user) {
    const btn = el("button", "msg-user-btn");
    btn.type = "button";
    appendHighlightedText(btn, msg.user, query);
    btn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      onUserClick(msg.user);
    });
    user.append(btn);
  } else {
    appendHighlightedText(user, msg.user ?? "", query);
  }
  line.append(user);

  const text = el("span", "msg-text");
  appendHighlightedText(text, msg.message ?? "", query);
  line.append(text);

  if (msg.reply) {
    const reply = el("div", "msg-reply");
    appendHighlightedText(reply, msg.reply, query);
    line.append(reply);
  }
  return line;
}

const SVG_NS = "http://www.w3.org/2000/svg";

function svgEl(tag, attrs = {}, text = null) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v != null) node.setAttribute(k, String(v));
  }
  if (text != null) node.textContent = text;
  return node;
}

/** Günlük özet, izleyici vs. chatter SVG grafiği ve anomali uyarı notlarını çizer. */
function renderAnalyticsPanel(container, analytics, { onUserClick } = {}) {
  const details = document.createElement("details");
  details.className = "analytics-panel";
  details.open = true;

  const summary = document.createElement("summary");
  summary.textContent = "Özet & Analiz";
  details.append(summary);

  // Özet kartları
  const cards = el("div", "analytics-cards");
  const cardItems = [
    ["Toplam Mesaj", analytics.totalMessages.toLocaleString("tr-TR")],
    ["Benzersiz Katılımcı", analytics.uniqueUsers.toLocaleString("tr-TR")],
    ["Moderasyon İşlemi", analytics.totalModEvents.toLocaleString("tr-TR")],
    ["Tepe İzleyici", analytics.peakViewers != null ? analytics.peakViewers.toLocaleString("tr-TR") : "Veri yok"],
  ];
  for (const [label, val] of cardItems) {
    const card = el("div", "analytics-card");
    card.append(el("span", "analytics-card-label", label), el("span", "analytics-card-val", val));
    cards.append(card);
  }
  details.append(cards);

  // Çift eksenli SVG grafik (5 dk pencereler)
  const buckets = analytics.buckets;
  if (buckets.length > 0) {
    const W = 760;
    const H = 200;
    const padL = 42;
    const padR = 48;
    const padT = 14;
    const padB = 26;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;

    const maxChat = Math.max(1, ...buckets.map((b) => b.uniqueChatters));
    const hasViewers = buckets.some((b) => b.viewerCount != null);
    const maxViewers = hasViewers
      ? Math.max(1, ...buckets.map((b) => b.viewerCount ?? 0))
      : 1;

    const svg = svgEl("svg", {
      viewBox: `0 0 ${W} ${H}`,
      class: "analytics-chart",
      role: "img",
      "aria-label": "Zaman bazlı aktif chatter ve izleyici grafiği",
    });

    const stepX = plotW / buckets.length;
    const barW = Math.max(2, Math.min(18, stepX * 0.72));

    // Anomali bölgelerini arkaya çiz
    const anomalyTimes = new Set();
    for (const a of analytics.anomalies) {
      for (let i = 0; i < buckets.length; i++) {
        if (buckets[i].time >= a.startTime && buckets[i].time <= a.endTime) {
          anomalyTimes.add(i);
        }
      }
    }
    for (const idx of anomalyTimes) {
      svg.append(
        svgEl("rect", {
          x: (padL + idx * stepX).toFixed(1),
          y: padT,
          width: Math.max(4, stepX).toFixed(1),
          height: plotH,
          fill: "rgba(255, 123, 114, 0.18)",
        })
      );
    }

    // Aktif chatter çubukları
    for (let i = 0; i < buckets.length; i++) {
      const b = buckets[i];
      const bh = (b.uniqueChatters / maxChat) * plotH;
      const x = padL + i * stepX + (stepX - barW) / 2;
      const y = padT + plotH - bh;
      const rect = svgEl("rect", {
        x: x.toFixed(1),
        y: y.toFixed(1),
        width: barW.toFixed(1),
        height: Math.max(1, bh).toFixed(1),
        fill: "#2563eb",
        opacity: "0.8",
      });
      const tip = `${b.time} UTC · ${b.uniqueChatters} aktif chatter (${b.msgCount} mesaj)` +
        (b.viewerCount != null ? ` · ${b.viewerCount.toLocaleString("tr-TR")} izleyici (%${b.chatterRate.toFixed(2)})` : "");
      rect.append(svgEl("title", {}, tip));
      svg.append(rect);
    }

    // İzleyici çizgisi (varsa)
    if (hasViewers) {
      const pts = [];
      for (let i = 0; i < buckets.length; i++) {
        const v = buckets[i].viewerCount;
        if (v == null) continue;
        const cx = padL + i * stepX + stepX / 2;
        const cy = padT + plotH - (v / maxViewers) * plotH;
        pts.push(`${cx.toFixed(1)},${cy.toFixed(1)}`);
      }
      if (pts.length > 1) {
        svg.append(
          svgEl("polyline", {
            points: pts.join(" "),
            fill: "none",
            stroke: "#ffb35c",
            "stroke-width": "2.2",
          })
        );
      }
    }

    // Raid / Oda modu dikey işaretçileri
    const bucketIdxByTime = new Map(buckets.map((b, i) => [b.time, i]));
    for (const mk of analytics.markers ?? []) {
      const idx = bucketIdxByTime.get(mk.bucketTime);
      if (idx == null) continue;
      const mx = padL + idx * stepX + stepX / 2;
      const color = mk.type === "raid" ? "#6cb6ff" : "#c9a8ff";
      const line = svgEl("line", {
        x1: mx.toFixed(1),
        y1: padT,
        x2: mx.toFixed(1),
        y2: padT + plotH,
        stroke: color,
        "stroke-width": "1.5",
        "stroke-dasharray": "3 3",
      });
      line.append(svgEl("title", {}, mk.tooltip));
      const label = svgEl(
        "text",
        { x: (mx + 2).toFixed(1), y: padT + 10, fill: color, "font-size": "9", "font-weight": "700" },
        mk.label
      );
      label.append(svgEl("title", {}, mk.tooltip));
      svg.append(line, label);
    }

    // Eksen etiketleri (min/max ve ilk/orta/son saat)
    svg.append(svgEl("text", { x: 4, y: padT + 10, fill: "#9aa4b2", "font-size": "10" }, String(maxChat)));
    svg.append(svgEl("text", { x: 4, y: padT + plotH, fill: "#9aa4b2", "font-size": "10" }, "0"));
    if (hasViewers) {
      svg.append(svgEl("text", { x: W - padR + 4, y: padT + 10, fill: "#ffb35c", "font-size": "10" }, String(maxViewers)));
    }
    const labelIdx = [...new Set([0, Math.floor(buckets.length / 2), buckets.length - 1])];
    for (const i of labelIdx) {
      const lx = padL + i * stepX + stepX / 2;
      svg.append(
        svgEl("text", { x: lx.toFixed(1), y: H - 6, fill: "#9aa4b2", "font-size": "10", "text-anchor": "middle" }, buckets[i].time)
      );
    }

    const wrap = el("div", "analytics-chart-wrap");
    wrap.append(svg);
    const legend = el("div", "analytics-legend");
    const l1 = el("span");
    const d1 = el("span", "legend-dot");
    d1.style.background = "#2563eb";
    l1.append(d1, document.createTextNode("Aktif chatter (5 dk)"));
    legend.append(l1);
    if (hasViewers) {
      const l2 = el("span");
      const d2 = el("span", "legend-dot");
      d2.style.background = "#ffb35c";
      l2.append(d2, document.createTextNode("Canlı izleyici"));
      legend.append(l2);
    } else {
      legend.append(el("span", null, "Canlı izleyici verisi (viewers.jsonl) bu gün için yok"));
    }
    wrap.append(legend);
    details.append(wrap);
  }

  // Anomali uyarı notları
  if (analytics.anomalies.length > 0) {
    const warn = el("div", "anomaly-notes");
    warn.append(el("strong", null, "Etkileşim Anomalisi Uyarıları:"));
    const ul = document.createElement("ul");
    for (const a of analytics.anomalies) {
      ul.append(el("li", null, a.reason));
    }
    warn.append(ul);
    details.append(warn);
  }

  // En aktif kullanıcılar + en çok kullanılan emote'lar
  const lists = el("div", "analytics-lists");
  if (analytics.topChatters.length > 0) {
    const col = el("div");
    col.append(el("h4", null, "En Aktif Kullanıcılar"));
    const ol = document.createElement("ol");
    for (const item of analytics.topChatters) {
      const li = document.createElement("li");
      if (onUserClick) {
        const btn = el("button", "msg-user-btn", item.user);
        btn.type = "button";
        btn.addEventListener("click", () => onUserClick(item.user));
        li.append(btn, document.createTextNode(` (${item.count})`));
      } else {
        li.textContent = `${item.user} (${item.count})`;
      }
      ol.append(li);
    }
    col.append(ol);
    lists.append(col);
  }
  if (analytics.topEmotes.length > 0) {
    const col = el("div");
    col.append(el("h4", null, "En Çok Kullanılan Emote'lar"));
    const ol = document.createElement("ol");
    for (const em of analytics.topEmotes) {
      ol.append(el("li", null, `${em.name} (${em.count})`));
    }
    col.append(ol);
    lists.append(col);
  }
  if (lists.childElementCount > 0) details.append(lists);

  container.replaceChildren(details);
}

/** Gün dosyasını (saatlik dosyalar + deletions.jsonl + moderation.json + viewers.jsonl) raw'dan çeker ve ekler. */
async function renderDayMessages(fileOrFiles, container, seq, { historyBox, analyticsBox } = {}) {
  const list = Array.isArray(fileOrFiles) ? fileOrFiles : [fileOrFiles];
  const sorted = [...list].sort((a, b) => (a.hour ?? "").localeCompare(b.hour ?? ""));
  const first = sorted[0];
  const aux = first ? state.auxFiles?.get(`${first.channel}|${first.date}`) : null;

  let messages = [];
  try {
    const texts = await Promise.all(
      sorted.map(async (f) => {
        const res = await fetch(buildRawUrl(f.path));
        if (!res.ok) throw new Error(`Dosya alınamadı (HTTP ${res.status})`);
        return { file: f, text: await res.text() };
      })
    );
    for (const { file, text } of texts) {
      for (const entry of parseLogText(text)) {
        messages.push(normalizeStoredMessage(entry, { channel: file.channel, date: file.date }));
      }
    }

    if (aux?.deletionsPath) {
      const delRes = await fetch(buildRawUrl(aux.deletionsPath)).catch(() => null);
      if (delRes?.ok) {
        const delMap = new Map();
        for (const d of parseLogText(await delRes.text())) {
          if (d?.id) delMap.set(d.id, d);
        }
        for (const m of messages) {
          if (m.id && delMap.has(m.id)) {
            const d = delMap.get(m.id);
            m.deleted = true;
            if (d.deletedAt) m.deletedAt = d.deletedAt;
            if (d.deletedBy) m.deletedBy = d.deletedBy;
          }
        }
      }
    }

    if (aux?.moderationPath) {
      const modRes = await fetch(buildRawUrl(aux.moderationPath)).catch(() => null);
      if (modRes?.ok) {
        for (const ev of parseLogText(await modRes.text())) {
          messages.push(normalizeStoredMessage(ev, { channel: first.channel, date: first.date }));
        }
        messages.sort((a, b) => String(a.timestamp ?? "").localeCompare(String(b.timestamp ?? "")));
      }
    }
    let viewerSamples = [];
    if (aux?.viewersPath) {
      const vRes = await fetch(buildRawUrl(aux.viewersPath)).catch(() => null);
      if (vRes?.ok) {
        viewerSamples = parseViewerText(await vRes.text());
      }
    }

    if (seq !== renderSeq) return;
    if (messages.length === 0) {
      container.append(el("p", "empty", "Bu gün için mesaj yok"));
      return;
    }
    const onUserClick = historyBox
      ? (username) => renderUserHistoryPanel(historyBox, username, messages)
      : null;
    if (analyticsBox) {
      const analytics = computeDayAnalytics(messages, viewerSamples);
      renderAnalyticsPanel(analyticsBox, analytics, { onUserClick });
    }
    const frag = document.createDocumentFragment();
    for (const msg of messages) {
      frag.append(buildMsgLine(msg, { onUserClick }));
    }
    container.append(frag); // tek seferde DOM'a eklenir
  } catch (err) {
    if (seq !== renderSeq) return; // rota değişti
    renderErrorScreen(container, err, () => render());
    return;
  }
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

  const dates = [...new Set(files.map((f) => f.date))];
  viewEl.append(el("h2", null, route.channel));
  viewEl.append(el("p", "stats", `${dates.length} gün`));

  viewEl.append(el("h3", null, "Günler"));
  const list = document.createElement("ul");
  list.className = "day-list";
  for (const d of dates) {
    const li = document.createElement("li");
    const a = document.createElement("a");
    a.href = `#/kanal/${encodeURIComponent(route.channel)}/${d}`;
    a.textContent = d;
    li.append(a);
    list.append(li);
  }
  viewEl.append(list);

  // En yeni günün akışı
  const newestDate = dates[0];
  const newestFiles = files.filter((f) => f.date === newestDate);
  viewEl.append(el("h3", null, `${newestDate} (UTC)`));
  const analyticsBox = el("div", "analytics-slot");
  const historyBox = el("div", "user-history-slot");
  const flow = el("div", "chat");
  viewEl.append(analyticsBox, historyBox, flow);
  await renderDayMessages(newestFiles, flow, seq, { historyBox, analyticsBox });
}

async function renderDay(route, seq) {
  const dayFiles = state.files.filter(
    (f) => f.channel === route.channel && f.date === route.date
  );
  if (dayFiles.length === 0) {
    const channelExists = state.files.some((f) => f.channel === route.channel);
    viewEl.append(el("p", "empty", channelExists ? "Gün bulunamadı" : "Kanal bulunamadı"));
    return;
  }
  viewEl.append(el("h2", null, `${route.channel} — ${route.date} (UTC)`));
  const analyticsBox = el("div", "analytics-slot");
  const historyBox = el("div", "user-history-slot");
  const flow = el("div", "chat");
  viewEl.append(analyticsBox, historyBox, flow);
  await renderDayMessages(dayFiles, flow, seq, { historyBox, analyticsBox });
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

/** Tek arama sonucu satırı: HH:MM + moderasyon rozetleri + kullanıcı + mesaj. */
function buildSearchRow(msg, query, onUserClick) {
  const parsed = parseSearchQuery(query);
  return buildMsgLine(msg, { query: parsed.text, onUserClick });
}

/** Biriken sonuçları kanal — tarih grupları halinde akıtır; DOM yalnız `limit`'e kadar satır tutar. */
function appendSearchRows(session) {
  const upto = Math.min(session.results.length, session.limit);
  const onUserClick = session.els.historyBox
    ? (username) => renderUserHistoryPanel(session.els.historyBox, username, session.results)
    : null;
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
    a.append(buildSearchRow(m, session.query, onUserClick));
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
      onlyModeration: session.onlyModeration,
      modType: session.modType,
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
  const onlyModeration = route.query.get("onlyMod") === "1";
  const modType = route.query.get("type") ?? "";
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
  input.placeholder = "Ara… (örn. type:ban mod:isim)";
  input.setAttribute("aria-label", "Ara");
  input.value = rawQuery ?? "";
  const select = document.createElement("select");
  select.name = "kanal";
  select.setAttribute("aria-label", "Kanal");
  select.className = "filter-select";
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

  // Moderasyon filtre satırı: toggle + tür seçimi
  const filters = el("div", "search-filters");
  const toggleLabel = el("label", "filter-toggle");
  const modCheck = document.createElement("input");
  modCheck.type = "checkbox";
  modCheck.name = "onlyMod";
  modCheck.checked = onlyModeration;
  toggleLabel.append(modCheck, document.createTextNode(" Sadece moderasyon alanlar"));

  const typeSelect = document.createElement("select");
  typeSelect.name = "type";
  typeSelect.className = "filter-select";
  typeSelect.setAttribute("aria-label", "Moderasyon türü");
  for (const [val, label] of [
    ["", "Tüm türler"],
    ["delete", "Silindi"],
    ["timeout", "Timeout"],
    ["ban", "Ban"],
    ["unban", "Ban kalktı"],
  ]) {
    const o = document.createElement("option");
    o.value = val;
    o.textContent = label;
    typeSelect.append(o);
  }
  typeSelect.value = modType;
  filters.append(toggleLabel, typeSelect);
  form.append(filters);

  const warning = el("p", "empty", "En az 2 karakter yazın");
  warning.hidden = true;
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const data = new FormData(form);
    const q = String(data.get("q") ?? "").trim();
    const isOnlyMod = modCheck.checked;
    const selectedType = typeSelect.value;
    if (q.length < 2 && !isOnlyMod && !selectedType) {
      warning.hidden = false; // kısa sorgu: uyarı, arama yok
      return;
    }
    const kanal = String(data.get("kanal") ?? "");
    const params = new URLSearchParams();
    if (q) params.set("s", q);
    if (kanal) params.set("kanal", kanal);
    if (isOnlyMod) params.set("onlyMod", "1");
    if (selectedType) params.set("type", selectedType);
    warning.hidden = true; // geçerli sorgu: eski uyarı kalksın
    const newHash = `#/ara?${params.toString()}`;
    if (location.hash === newHash) {
      render(); // aynı hash: hashchange tetiklenmez → doğrudan yeniden tara (aynı-sorgu tekrarı)
    } else {
      location.hash = newHash;
    }
  });
  viewEl.append(form, warning);

  if (rawQuery == null && !onlyModeration && !modType) return; // filtre/sorgu yok: yalnız form
  if (query.length < 2 && !onlyModeration && !modType) {
    warning.hidden = false; // rota URL'den de kısa sorgu gelebilir: uyarı, arama yok
    return;
  }

  // Sonuç alanı
  viewEl.append(el("h2", null, query ? `Arama: ${query}` : "Moderasyon Kayıtları"));
  const historyBox = el("div", "user-history-slot");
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
  viewEl.append(historyBox, progress, errorBox, resultsEl, empty, moreBtn, continueBtn);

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
    onlyModeration,
    modType,
    results: [],
    limit: SEARCH_VISIBLE,
    rendered: 0,
    groups: new Map(),
    seq,
    els: { progress, errorBox, errorP, resultsEl, empty, moreBtn, continueBtn, cancelBtn, historyBox },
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
    const { files, auxFiles, warning } = await loadTree();
    state.files = files;
    state.auxFiles = auxFiles;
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
