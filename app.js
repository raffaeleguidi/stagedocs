/* StageDocs PWA — Offline Google Docs Setlist & Lyrics Reader */

const DB_NAME = "StageDocsDB";
const DB_VERSION = 1;
const SCOPES = "https://www.googleapis.com/auth/drive.readonly https://www.googleapis.com/auth/documents.readonly";

const state = {
  db: null,
  accessToken: null,
  tokenClient: null,
  settings: {
    clientId: "",
    fontSize: 24,
    keys: {
      nextPage: ["ArrowRight", "PageDown", "Space", "ArrowDown"],
      prevPage: ["ArrowLeft", "PageUp", "ArrowUp"],
      nextSong: ["n", "N"],
      prevSong: ["p", "P"],
      goIndex: ["i", "I", "Home"]
    }
  },
  sets: [],
  activeSetId: null,
  activeDocId: null,
  currentPage: 0,
  totalPages: 1,
  wakeLock: null
};

// --- IndexedDB Layer ---
function openDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = (e) => {
      const db = e.target.result;
      if (!db.objectStoreNames.contains("docs")) {
        db.createObjectStore("docs", { keyPath: "id" });
      }
      if (!db.objectStoreNames.contains("sets")) {
        db.createObjectStore("sets", { keyPath: "id" });
      }
      if (!db.objectStoreNames.contains("meta")) {
        db.createObjectStore("meta", { keyPath: "key" });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function dbGet(storeName, key) {
  return new Promise((resolve, reject) => {
    const tx = state.db.transaction(storeName, "readonly");
    const req = tx.objectStore(storeName).get(key);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function dbGetAll(storeName) {
  return new Promise((resolve, reject) => {
    const tx = state.db.transaction(storeName, "readonly");
    const req = tx.objectStore(storeName).getAll();
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function dbPut(storeName, value) {
  return new Promise((resolve, reject) => {
    const tx = state.db.transaction(storeName, "readwrite");
    const req = tx.objectStore(storeName).put(value);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function dbDelete(storeName, key) {
  return new Promise((resolve, reject) => {
    const tx = state.db.transaction(storeName, "readwrite");
    const req = tx.objectStore(storeName).delete(key);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
}

// --- UI Helpers ---
function showToast(msg, duration = 2800) {
  const el = document.getElementById("toast");
  el.textContent = msg;
  el.classList.remove("hidden");
  clearTimeout(el._timer);
  el._timer = setTimeout(() => el.classList.add("hidden"), duration);
}

function updateNetworkStatus() {
  const badge = document.getElementById("networkBadge");
  if (navigator.onLine) {
    badge.textContent = state.accessToken ? "Online • Auth OK" : "Online";
    badge.classList.add("online");
  } else {
    badge.textContent = "Offline";
    badge.classList.remove("online");
  }
}

function formatDate(ts) {
  if (!ts) return "Mai sincronizzato";
  const d = new Date(ts);
  return `Sync: ${d.toLocaleDateString()} ${d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`;
}

// --- Google OAuth (GIS) ---
function initGoogleAuth() {
  if (!state.settings.clientId || !window.google || !google.accounts) return;
  state.tokenClient = google.accounts.oauth2.initTokenClient({
    client_id: state.settings.clientId.trim(),
    scope: SCOPES,
    callback: (tokenResponse) => {
      if (tokenResponse.error) {
        showToast("Errore OAuth: " + tokenResponse.error);
        return;
      }
      state.accessToken = tokenResponse.access_token;
      document.getElementById("authStatus").textContent = "Connesso a Google ✓";
      updateNetworkStatus();
      showToast("Autenticazione Google completata!");
    }
  });
}

function ensureToken() {
  return new Promise((resolve, reject) => {
    if (!navigator.onLine) {
      reject(new Error("Sei offline. Impossibile contattare Google."));
      return;
    }
    if (!state.settings.clientId) {
      reject(new Error("Configura prima il Client ID nelle Impostazioni (⚙️)."));
      return;
    }
    if (!state.tokenClient) initGoogleAuth();
    if (!state.tokenClient) {
      reject(new Error("Libreria Google Identity Services non caricata."));
      return;
    }
    if (state.accessToken) {
      resolve(state.accessToken);
      return;
    }
    const prevCallback = state.tokenClient.callback;
    state.tokenClient.callback = (resp) => {
      prevCallback(resp);
      if (resp.access_token) resolve(resp.access_token);
      else reject(new Error(resp.error || "Autenticazione annullata"));
    };
    state.tokenClient.requestAccessToken({ prompt: "" });
  });
}

// --- Google Drive & Docs API ---
async function searchGoogleDocs(queryText) {
  const token = await ensureToken();
  let q = "mimeType='application/vnd.google-apps.document' and trashed=false";
  if (queryText && queryText.trim()) {
    const escaped = queryText.trim().replace(/'/g, "\\'");
    q += ` and name contains '${escaped}'`;
  }
  const url = `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(q)}&fields=files(id,name,modifiedTime)&orderBy=modifiedTime desc&pageSize=25`;
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${token}` }
  });
  if (res.status === 401) {
    state.accessToken = null;
    throw new Error("Token scaduto. Riprova per riautenticarti.");
  }
  if (!res.ok) throw new Error(`Errore Drive API (${res.status})`);
  const data = await res.json();
  return data.files || [];
}

function extractDocIdFromUrl(url) {
  if (!url) return null;
  const match = url.match(/docs\.google\.com\/document\/d\/([a-zA-Z0-9_-]+)/);
  return match ? match[1] : null;
}

function escapeHtml(str) {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function parseGoogleDocToHtml(docJson) {
  const linkedDocIds = new Set();
  const bodyContent = (docJson.body && docJson.body.content) || [];
  let htmlParts = [];

  for (const block of bodyContent) {
    if (block.paragraph) {
      const p = block.paragraph;
      const styleType = (p.paragraphStyle && p.paragraphStyle.namedStyleType) || "NORMAL_TEXT";
      let tag = "p";
      if (styleType === "HEADING_1" || styleType === "TITLE") tag = "h1";
      else if (styleType === "HEADING_2" || styleType === "SUBTITLE") tag = "h2";
      else if (styleType === "HEADING_3") tag = "h3";

      let inner = "";
      for (const el of p.elements || []) {
        if (el.textRun && el.textRun.content) {
          let text = escapeHtml(el.textRun.content).replace(/\n/g, "");
          if (!text) continue;

          const ts = el.textRun.textStyle || {};
          if (ts.bold) text = `<strong>${text}</strong>`;
          if (ts.italic) text = `<em>${text}</em>`;
          if (ts.underline && !ts.link) text = `<u>${text}</u>`;

          if (ts.foregroundColor && ts.foregroundColor.color && ts.foregroundColor.color.rgbColor) {
            const rgb = ts.foregroundColor.color.rgbColor;
            const r = Math.round((rgb.red || 0) * 255);
            const g = Math.round((rgb.green || 0) * 255);
            const b = Math.round((rgb.blue || 0) * 255);
            // Evita testo nero su sfondo scuro
            if (r + g + b > 140) {
              text = `<span style="color: rgb(${r},${g},${b})">${text}</span>`;
            }
          }

          if (ts.link && ts.link.url) {
            const targetDocId = extractDocIdFromUrl(ts.link.url);
            if (targetDocId) {
              linkedDocIds.add(targetDocId);
              text = `<a href="#doc/${targetDocId}" class="doc-internal-link" data-doc-id="${targetDocId}">${text}</a>`;
            } else {
              text = `<a href="${escapeHtml(ts.link.url)}" class="doc-external-link" target="_blank" rel="noopener">${text}</a>`;
            }
          }
          inner += text;
        }
      }

      if (inner.trim() === "") {
        htmlParts.push(`<${tag}>&nbsp;</${tag}>`);
      } else {
        htmlParts.push(`<${tag}>${inner}</${tag}>`);
      }
    } else if (block.table) {
      let tableHtml = `<table style="width:100%; border-collapse:collapse; margin: 12px 0;">`;
      for (const row of block.table.tableRows || []) {
        tableHtml += "<tr>";
        for (const cell of row.tableCells || []) {
          let cellText = "";
          for (const cBlock of cell.content || []) {
            if (cBlock.paragraph) {
              for (const el of cBlock.paragraph.elements || []) {
                if (el.textRun && el.textRun.content) {
                  cellText += escapeHtml(el.textRun.content);
                }
              }
            }
          }
          tableHtml += `<td style="border:1px solid #2a3244; padding:6px;">${cellText}</td>`;
        }
        tableHtml += "</tr>";
      }
      tableHtml += "</table>";
      htmlParts.push(tableHtml);
    }
  }

  return {
    html: htmlParts.join("\n"),
    linkedDocIds: Array.from(linkedDocIds)
  };
}

async function fetchAndStoreDoc(docId, { recursive = false, visited = new Set(), addToActiveSet = false } = {}) {
  if (visited.has(docId)) return null;
  visited.add(docId);

  const token = await ensureToken();
  const res = await fetch(`https://docs.googleapis.com/v1/documents/${docId}`, {
    headers: { Authorization: `Bearer ${token}` }
  });
  if (res.status === 401) {
    state.accessToken = null;
    throw new Error("Token scaduto. Riprova.");
  }
  if (!res.ok) throw new Error(`Impossibile scaricare doc ${docId} (${res.status})`);

  const docJson = await res.json();
  const parsed = parseGoogleDocToHtml(docJson);
  const record = {
    id: docJson.documentId,
    title: docJson.title || "Senza titolo",
    html: parsed.html,
    linkedDocIds: parsed.linkedDocIds,
    lastSync: Date.now()
  };

  await dbPut("docs", record);

  if (addToActiveSet) {
    await addDocToSet(state.activeSetId, record.id);
  }

  if (recursive && parsed.linkedDocIds.length > 0) {
    for (const childId of parsed.linkedDocIds) {
      try {
        await fetchAndStoreDoc(childId, { recursive: false, visited, addToActiveSet });
      } catch (err) {
        console.warn("Link collegato non scaricato:", childId, err);
      }
    }
  }

  return record;
}

// --- Setlist Management ---
function getActiveSet() {
  return state.sets.find((s) => s.id === state.activeSetId) || state.sets[0];
}

async function createSet(name) {
  const newSet = {
    id: "set_" + Date.now(),
    name: name || "Nuovo Set",
    indexDocId: null,
    docIds: [],
    updatedAt: Date.now()
  };
  state.sets.push(newSet);
  state.activeSetId = newSet.id;
  await dbPut("sets", newSet);
  await dbPut("meta", { key: "activeSetId", value: newSet.id });
  renderSetSelector();
  await renderSidebar();
}

async function addDocToSet(setId, docId) {
  const set = state.sets.find((s) => s.id === setId);
  if (!set) return;
  if (!set.docIds.includes(docId)) {
    set.docIds.push(docId);
    set.updatedAt = Date.now();
    await dbPut("sets", set);
  }
}

async function removeDocFromSet(docId) {
  const set = getActiveSet();
  if (!set) return;
  set.docIds = set.docIds.filter((id) => id !== docId);
  if (set.indexDocId === docId) set.indexDocId = null;
  await dbPut("sets", set);
  await renderSidebar();
}

async function moveDocInSet(index, delta) {
  const set = getActiveSet();
  if (!set) return;
  const target = index + delta;
  if (target < 0 || target >= set.docIds.length) return;
  const arr = set.docIds;
  [arr[index], arr[target]] = [arr[target], arr[index]];
  await dbPut("sets", set);
  await renderSidebar();
}

function renderSetSelector() {
  const sel = document.getElementById("setSelector");
  sel.innerHTML = "";
  for (const s of state.sets) {
    const opt = document.createElement("option");
    opt.value = s.id;
    opt.textContent = `${s.name} (${s.docIds.length})`;
    if (s.id === state.activeSetId) opt.selected = true;
    sel.appendChild(opt);
  }
}

async function renderSidebar() {
  const set = getActiveSet();
  if (!set) return;
  document.getElementById("sidebarSetName").textContent = set.name;
  renderSetSelector();

  const list = document.getElementById("songList");
  list.innerHTML = "";

  for (let i = 0; i < set.docIds.length; i++) {
    const docId = set.docIds[i];
    const doc = await dbGet("docs", docId);
    const li = document.createElement("li");
    li.className = "song-item" + (docId === state.activeDocId ? " active" : "");

    const isIndex = set.indexDocId === docId;
    const titleSpan = document.createElement("span");
    titleSpan.className = "song-item-title";
    titleSpan.textContent = `${isIndex ? "📑 " : `${i + 1}. `}${doc ? doc.title : docId}`;
    titleSpan.onclick = () => openDocument(docId);

    const actions = document.createElement("div");
    actions.className = "song-item-actions";

    const btnUp = document.createElement("button");
    btnUp.textContent = "↑";
    btnUp.title = "Sposta su";
    btnUp.onclick = (e) => { e.stopPropagation(); moveDocInSet(i, -1); };

    const btnDown = document.createElement("button");
    btnDown.textContent = "↓";
    btnDown.title = "Sposta giù";
    btnDown.onclick = (e) => { e.stopPropagation(); moveDocInSet(i, 1); };

    const btnDel = document.createElement("button");
    btnDel.textContent = "✕";
    btnDel.title = "Rimuovi dal set";
    btnDel.onclick = (e) => { e.stopPropagation(); removeDocFromSet(docId); };

    actions.append(btnUp, btnDown, btnDel);
    li.append(titleSpan, actions);
    list.appendChild(li);
  }
}

// --- Reader & Horizontal Pagination ---
async function openDocument(docId) {
  let doc = await dbGet("docs", docId);

  // Se non è ancora in locale ma siamo online, prova a scaricarlo al volo
  if (!doc && navigator.onLine && state.accessToken) {
    try {
      showToast("Scaricamento brano collegato...");
      doc = await fetchAndStoreDoc(docId, { recursive: false, addToActiveSet: false });
    } catch (e) {
      showToast("Brano non presente offline.");
      return;
    }
  }

  if (!doc) {
    showToast("Documento non disponibile offline. Sincronizza prima il set.");
    return;
  }

  state.activeDocId = doc.id;
  await dbPut("meta", { key: "activeDocId", value: doc.id });

  document.getElementById("currentDocTitle").textContent = doc.title;
  document.getElementById("syncInfo").textContent = formatDate(doc.lastSync);

  const container = document.getElementById("readerPages");
  container.innerHTML = doc.html;

  // Intercetta click sui link interni tra Google Docs
  container.querySelectorAll(".doc-internal-link").forEach((link) => {
    link.addEventListener("click", (e) => {
      e.preventDefault();
      const targetId = link.getAttribute("data-doc-id");
      if (targetId) openDocument(targetId);
    });
  });

  state.currentPage = 0;
  await renderSidebar();
  requestAnimationFrame(() => recalcPagination());
}

function recalcPagination() {
  const viewport = document.getElementById("readerViewport");
  const pagesEl = document.getElementById("readerPages");
  if (!viewport || !pagesEl) return;

  const viewportStyles = getComputedStyle(viewport);
  const padLeft = parseFloat(viewportStyles.paddingLeft) || 0;
  const padRight = parseFloat(viewportStyles.paddingRight) || 0;
  const innerWidth = viewport.clientWidth - padLeft - padRight;
  const gap = 64;
  const stepWidth = innerWidth + gap;

  pagesEl.style.columnWidth = `${innerWidth}px`;
  pagesEl.style.columnGap = `${gap}px`;

  const totalScrollWidth = pagesEl.scrollWidth;
  state.totalPages = Math.max(1, Math.round((totalScrollWidth + gap) / stepWidth));
  if (state.currentPage >= state.totalPages) {
    state.currentPage = state.totalPages - 1;
  }

  const offset = state.currentPage * stepWidth;
  pagesEl.style.transform = `translateX(-${offset}px)`;
  document.getElementById("pageIndicator").textContent = `Pag. ${state.currentPage + 1} / ${state.totalPages}`;
}

function goPage(delta) {
  const next = state.currentPage + delta;
  if (next >= 0 && next < state.totalPages) {
    state.currentPage = next;
    recalcPagination();
  } else if (delta > 0 && next >= state.totalPages) {
    showToast("Fine brano", 900);
  }
}

function goSongInSet(delta) {
  const set = getActiveSet();
  if (!set || set.docIds.length === 0) return;
  const idx = set.docIds.indexOf(state.activeDocId);
  if (idx === -1) {
    openDocument(set.docIds[0]);
    return;
  }
  const nextIdx = idx + delta;
  if (nextIdx >= 0 && nextIdx < set.docIds.length) {
    openDocument(set.docIds[nextIdx]);
  } else {
    showToast(delta > 0 ? "Ultimo brano del set" : "Primo brano del set", 1200);
  }
}

function goToIndexDoc() {
  const set = getActiveSet();
  if (!set || !set.indexDocId) {
    showToast("Nessun Indice impostato per questo set.");
    return;
  }
  openDocument(set.indexDocId);
}

// --- Refresh Actions ---
async function refreshCurrentDoc() {
  if (!state.activeDocId) {
    showToast("Nessun documento aperto.");
    return;
  }
  try {
    showToast("Aggiornamento brano in corso...");
    const updated = await fetchAndStoreDoc(state.activeDocId, { recursive: true });
    if (updated) {
      await openDocument(updated.id);
      showToast(`Aggiornato: ${updated.title}`);
    }
  } catch (err) {
    showToast(err.message);
  }
}

async function refreshEntireSet() {
  const set = getActiveSet();
  if (!set || set.docIds.length === 0) {
    showToast("Il set corrente è vuoto.");
    return;
  }
  try {
    const visited = new Set();
    let count = 0;
    for (const docId of [...set.docIds]) {
      showToast(`Sync (${count + 1}/${set.docIds.length})...`, 4000);
      await fetchAndStoreDoc(docId, { recursive: true, visited, addToActiveSet: false });
      count++;
    }
    if (state.activeDocId) {
      await openDocument(state.activeDocId);
    } else {
      await renderSidebar();
    }
    showToast(`Set "${set.name}" sincronizzato (${visited.size} documenti offline)!`, 3500);
  } catch (err) {
    showToast("Sync interrotto: " + err.message);
  }
}

// --- Wake Lock & Stage Mode ---
async function toggleStageMode(forceState) {
  const enable = typeof forceState === "boolean" ? forceState : !document.body.classList.contains("stage-mode");
  document.body.classList.toggle("stage-mode", enable);
  document.getElementById("btnExitStage").classList.toggle("hidden", !enable);

  if (enable) {
    try {
      if (document.documentElement.requestFullscreen && !document.fullscreenElement) {
        await document.documentElement.requestFullscreen();
      }
      if ("wakeLock" in navigator) {
        state.wakeLock = await navigator.wakeLock.request("screen");
      }
    } catch (_) {}
  } else {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      if (state.wakeLock) {
        await state.wakeLock.release();
        state.wakeLock = null;
      }
    } catch (_) {}
  }
  setTimeout(recalcPagination, 80);
}

// --- Font Size ---
async function changeFontSize(delta) {
  state.settings.fontSize = Math.min(54, Math.max(14, state.settings.fontSize + delta));
  document.documentElement.style.setProperty("--font-size", `${state.settings.fontSize}px`);
  document.getElementById("fontSizeLabel").textContent = `${state.settings.fontSize}px`;
  await dbPut("meta", { key: "settings", value: state.settings });
  recalcPagination();
}

// --- Keyboard / Pedal Listener ---
function normalizeKey(e) {
  if (e.code === "Space" || e.key === " ") return "Space";
  return e.key;
}

window.addEventListener("keydown", (e) => {
  // Ignora quando si scrive negli input dei modali
  if (["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement.tagName)) return;
  if (!document.getElementById("modalSearch").classList.contains("hidden")) return;
  if (!document.getElementById("modalSettings").classList.contains("hidden")) return;

  if (e.key === "Escape" && document.body.classList.contains("stage-mode")) {
    toggleStageMode(false);
    return;
  }

  const k = normalizeKey(e);
  const keys = state.settings.keys;

  if (keys.nextPage.includes(k)) {
    e.preventDefault();
    goPage(1);
  } else if (keys.prevPage.includes(k)) {
    e.preventDefault();
    goPage(-1);
  } else if (keys.nextSong.includes(k)) {
    e.preventDefault();
    goSongInSet(1);
  } else if (keys.prevSong.includes(k)) {
    e.preventDefault();
    goSongInSet(-1);
  } else if (keys.goIndex.includes(k)) {
    e.preventDefault();
    goToIndexDoc();
  }
});

window.addEventListener("resize", () => recalcPagination());
window.addEventListener("online", updateNetworkStatus);
window.addEventListener("offline", updateNetworkStatus);

// --- DOM Bindings & Init ---
async function init() {
  state.db = await openDB();

  // Carica impostazioni salvate
  const savedSettings = await dbGet("meta", "settings");
  if (savedSettings && savedSettings.value) {
    state.settings = { ...state.settings, ...savedSettings.value };
  }
  document.documentElement.style.setProperty("--font-size", `${state.settings.fontSize}px`);
  document.getElementById("fontSizeLabel").textContent = `${state.settings.fontSize}px`;

  // Popola form impostazioni
  document.getElementById("inputClientId").value = state.settings.clientId || "";
  document.getElementById("keyNextPage").value = state.settings.keys.nextPage.join(",");
  document.getElementById("keyPrevPage").value = state.settings.keys.prevPage.join(",");
  document.getElementById("keyNextSong").value = state.settings.keys.nextSong.join(",");
  document.getElementById("keyPrevSong").value = state.settings.keys.prevSong.join(",");
  document.getElementById("keyGoIndex").value = state.settings.keys.goIndex.join(",");

  // Carica setlist
  state.sets = await dbGetAll("sets");
  if (state.sets.length === 0) {
    await createSet("Set Principale");
  } else {
    const activeSetMeta = await dbGet("meta", "activeSetId");
    state.activeSetId = (activeSetMeta && activeSetMeta.value) || state.sets[0].id;
  }

  await renderSidebar();

  // Apri ultimo documento visto se presente
  const activeDocMeta = await dbGet("meta", "activeDocId");
  if (activeDocMeta && activeDocMeta.value) {
    const doc = await dbGet("docs", activeDocMeta.value);
    if (doc) await openDocument(doc.id);
  }

  // Event Listeners UI
  document.getElementById("btnToggleSidebar").onclick = () => {
    document.getElementById("sidebar").classList.toggle("collapsed");
    setTimeout(recalcPagination, 220);
  };

  document.getElementById("setSelector").onchange = async (e) => {
    state.activeSetId = e.target.value;
    await dbPut("meta", { key: "activeSetId", value: state.activeSetId });
    await renderSidebar();
  };

  document.getElementById("btnNewSet").onclick = async () => {
    const name = prompt("Nome del nuovo set (es. Serata Rock, Acustico):");
    if (name && name.trim()) await createSet(name.trim());
  };

  document.getElementById("btnRenameSet").onclick = async () => {
    const set = getActiveSet();
    if (!set) return;
    const name = prompt("Rinomina set:", set.name);
    if (name && name.trim()) {
      set.name = name.trim();
      await dbPut("sets", set);
      await renderSidebar();
    }
  };

  document.getElementById("btnDeleteSet").onclick = async () => {
    if (state.sets.length <= 1) {
      showToast("Devi mantenere almeno un set.");
      return;
    }
    const set = getActiveSet();
    if (confirm(`Eliminare il set "${set.name}"? (I testi restano in cache)`)) {
      await dbDelete("sets", set.id);
      state.sets = state.sets.filter((s) => s.id !== set.id);
      state.activeSetId = state.sets[0].id;
      await dbPut("meta", { key: "activeSetId", value: state.activeSetId });
      await renderSidebar();
    }
  };

  document.getElementById("btnSetAsIndex").onclick = async () => {
    const set = getActiveSet();
    if (!set || !state.activeDocId) {
      showToast("Apri prima il documento da usare come Indice.");
      return;
    }
    set.indexDocId = state.activeDocId;
    if (!set.docIds.includes(state.activeDocId)) {
      set.docIds.unshift(state.activeDocId);
    }
    await dbPut("sets", set);
    await renderSidebar();
    showToast("Documento impostato come Indice del set!");
  };

  document.getElementById("btnRefreshCurrent").onclick = refreshCurrentDoc;
  document.getElementById("btnRefreshSet").onclick = refreshEntireSet;
  document.getElementById("btnStageMode").onclick = () => toggleStageMode(true);
  document.getElementById("btnExitStage").onclick = () => toggleStageMode(false);

  document.getElementById("btnPrevPage").onclick = () => goPage(-1);
  document.getElementById("btnNextPage").onclick = () => goPage(1);
  document.getElementById("btnPrevSong").onclick = () => goSongInSet(-1);
  document.getElementById("btnNextSong").onclick = () => goSongInSet(1);
  document.getElementById("btnGoIndex").onclick = goToIndexDoc;
  document.getElementById("btnFontMinus").onclick = () => changeFontSize(-2);
  document.getElementById("btnFontPlus").onclick = () => changeFontSize(2);

  // Modals
  document.querySelectorAll("[data-close]").forEach((btn) => {
    btn.onclick = () => document.getElementById(btn.getAttribute("data-close")).classList.add("hidden");
  });

  document.getElementById("btnSettings").onclick = () => {
    document.getElementById("modalSettings").classList.remove("hidden");
  };

  document.getElementById("btnSaveSettings").onclick = async () => {
    const splitKeys = (id) =>
      document.getElementById(id).value.split(",").map((s) => s.trim()).filter(Boolean);

    state.settings.clientId = document.getElementById("inputClientId").value.trim();
    state.settings.keys = {
      nextPage: splitKeys("keyNextPage"),
      prevPage: splitKeys("keyPrevPage"),
      nextSong: splitKeys("keyNextSong"),
      prevSong: splitKeys("keyPrevSong"),
      goIndex: splitKeys("keyGoIndex")
    };
    await dbPut("meta", { key: "settings", value: state.settings });
    initGoogleAuth();
    document.getElementById("modalSettings").classList.add("hidden");
    showToast("Impostazioni salvate!");
  };

  document.getElementById("btnGoogleAuth").onclick = async () => {
    state.settings.clientId = document.getElementById("inputClientId").value.trim();
    await dbPut("meta", { key: "settings", value: state.settings });
    initGoogleAuth();
    try {
      await ensureToken();
    } catch (err) {
      showToast(err.message);
    }
  };

  document.getElementById("btnSearchDrive").onclick = () => {
    document.getElementById("modalSearch").classList.remove("hidden");
    document.getElementById("driveSearchInput").focus();
  };

  const runSearch = async () => {
    const status = document.getElementById("searchStatus");
    const resultsList = document.getElementById("searchResults");
    resultsList.innerHTML = "";
    status.textContent = "Ricerca su Google Drive...";
    try {
      const files = await searchGoogleDocs(document.getElementById("driveSearchInput").value);
      status.textContent = files.length ? `Trovati ${files.length} documenti:` : "Nessun Google Doc trovato.";
      for (const file of files) {
        const li = document.createElement("li");
        li.className = "search-result-item";
        li.innerHTML = `<span>${escapeHtml(file.name)}</span>`;

        const btnAdd = document.createElement("button");
        btnAdd.className = "btn btn-sm btn-accent";
        btnAdd.textContent = "+ Aggiungi & Scarica";
        btnAdd.onclick = async () => {
          btnAdd.disabled = true;
          btnAdd.textContent = "Download...";
          try {
            const follow = document.getElementById("chkFollowLinks").checked;
            const visited = new Set();
            const doc = await fetchAndStoreDoc(file.id, {
              recursive: follow,
              visited,
              addToActiveSet: true
            });
            await openDocument(doc.id);
            btnAdd.textContent = `✓ Aggiunto (${visited.size})`;
            showToast(`Scaricati ${visited.size} documenti offline!`);
          } catch (err) {
            btnAdd.disabled = false;
            btnAdd.textContent = "Riprova";
            showToast(err.message);
          }
        };

        li.appendChild(btnAdd);
        resultsList.appendChild(li);
      }
    } catch (err) {
      status.textContent = "Errore: " + err.message;
    }
  };

  document.getElementById("btnExecuteSearch").onclick = runSearch;
  document.getElementById("driveSearchInput").addEventListener("keydown", (e) => {
    if (e.key === "Enter") runSearch();
  });

  // Service Worker & Google Identity init
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("./sw.js").catch((e) => console.warn("SW non registrato:", e));
  }
  updateNetworkStatus();
  setTimeout(initGoogleAuth, 600);
}

init();
