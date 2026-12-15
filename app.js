/* StageDocs PWA — Offline Google Docs Setlist & Lyrics Reader */

const APP_VERSION = "v28";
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
  songEntry: 0,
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

function extractDocIdFromUrl(rawUrl) {
  if (!rawUrl) return null;
  let url = rawUrl;
  const qMatch = url.match(/[?&]q=([^&]+)/);
  if (qMatch && qMatch[1]) {
    try {
      url = decodeURIComponent(qMatch[1]);
    } catch (_) {}
  }
  const docMatch = url.match(/(?:docs\.google\.com\/document|drive\.google\.com\/file)(?:\/u\/\d+)?\/d\/([a-zA-Z0-9_-]+)/);
  if (docMatch) return docMatch[1];
  const idMatch = url.match(/[?&]id=([a-zA-Z0-9_-]+)/);
  return idMatch ? idMatch[1] : null;
}

function escapeHtml(str) {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function renderParagraphElements(elements, linkedDocIds) {
  let inner = "";
  for (const el of elements || []) {
    if (el.richLink && el.richLink.richLinkProperties) {
      const props = el.richLink.richLinkProperties;
      const label = escapeHtml(props.title || props.uri || "Link");
      const targetDocId = extractDocIdFromUrl(props.uri);
      if (targetDocId) {
        linkedDocIds.add(targetDocId);
        inner += `<a href="#doc/${targetDocId}" class="doc-internal-link" data-doc-id="${targetDocId}">${label}</a>`;
      } else if (props.uri) {
        inner += `<a href="${escapeHtml(props.uri)}" class="doc-external-link" target="_blank" rel="noopener">${label}</a>`;
      }
      continue;
    }

    if (el.textRun && el.textRun.content) {
      let text = escapeHtml(el.textRun.content).replace(/\n/g, "").replace(/\u000b/g, "\n");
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
  return inner;
}

function buildParagraphIndentAttr(paragraphStyle) {
  const ps = paragraphStyle || {};
  const indentStartPt = (ps.indentStart && ps.indentStart.magnitude) || 0;
  const indentFirstPt = (ps.indentFirstLine && ps.indentFirstLine.magnitude) || 0;
  const styles = [];
  if (indentStartPt > 0) {
    styles.push(`padding-left: ${(indentStartPt / 18).toFixed(2)}em`);
  }
  if (indentFirstPt !== indentStartPt) {
    styles.push(`text-indent: ${((indentFirstPt - indentStartPt) / 18).toFixed(2)}em`);
  }
  return styles.length ? ` style="${styles.join("; ")}"` : "";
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

      const inner = renderParagraphElements(p.elements, linkedDocIds);
      if (inner.trim() === "") {
        htmlParts.push(`<${tag}>&nbsp;</${tag}>`);
      } else {
        const styleAttr = buildParagraphIndentAttr(p.paragraphStyle);
        htmlParts.push(`<${tag}${styleAttr}>${inner}</${tag}>`);
      }
    } else if (block.table) {
      let tableHtml = `<table style="width:100%; border-collapse:collapse; margin: 12px 0;">`;
      for (const row of block.table.tableRows || []) {
        tableHtml += "<tr>";
        for (const cell of row.tableCells || []) {
          let cellHtml = "";
          for (const cBlock of cell.content || []) {
            if (cBlock.paragraph) {
              const styleAttr = buildParagraphIndentAttr(cBlock.paragraph.paragraphStyle);
              cellHtml += `<div${styleAttr}>${renderParagraphElements(cBlock.paragraph.elements, linkedDocIds)}</div>`;
            }
          }
          tableHtml += `<td style="border:1px solid #2a3244; padding:6px;">${cellHtml}</td>`;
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
        await fetchAndStoreDoc(childId, {
          recursive: false,
          visited,
          addToActiveSet: addToActiveSet || Boolean(state.activeSetId)
        });
      } catch (err) {
        console.warn("Link collegato non scaricato:", childId, err);
      }
    }
    await renderSidebar();
  }

  return record;
}

function openDocInGoogleDocsEdit(docId) {
  if (!docId) {
    showToast("Nessun documento selezionato.");
    return;
  }
  const editUrl = `https://docs.google.com/document/d/${encodeURIComponent(docId)}/edit`;
  window.open(editUrl, "_blank", "noopener,noreferrer");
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

let activeSongDrag = null;
let songListAnnounceTimer = null;

function announceSongOrder(message) {
  const el = document.getElementById("songListAnnouncer");
  if (!el) return;
  el.textContent = "";
  clearTimeout(songListAnnounceTimer);
  songListAnnounceTimer = setTimeout(() => {
    el.textContent = message;
  }, 500);
}

function moveNodeBefore(container, item, referenceNode) {
  if ("moveBefore" in Element.prototype) {
    container.moveBefore(item, referenceNode);
  } else if (referenceNode) {
    referenceNode.before(item);
  } else {
    container.append(item);
  }
}

function updateSongItemNumbers(list) {
  const set = getActiveSet();
  if (!set) return;
  const items = [...list.children];
  items.forEach((li, idx) => {
    const titleSpan = li.querySelector(".song-item-title");
    if (!titleSpan) return;
    const rawTitle = li.dataset.docTitle || li.dataset.docId;
    const isIndex = set.indexDocId === li.dataset.docId;
    titleSpan.textContent = `${isIndex ? "📑 " : `${idx + 1}. `}${rawTitle}`;
  });
}

async function persistSongOrderFromDom(list) {
  const set = getActiveSet();
  if (!set) return;
  set.docIds = [...list.children].map((li) => li.dataset.docId).filter(Boolean);
  updateSongItemNumbers(list);
  await dbPut("sets", set);
}

function animateListFlip(list, oldRects, releasedItem = null, scrollDeltaY = 0) {
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  if (releasedItem) {
    releasedItem.classList.add("is-settling");
  }
  const children = [...list.children];
  let releasedAnim = null;
  for (const child of children) {
    const oldRect = oldRects.get(child);
    if (!oldRect) continue;
    const newRect = child.getBoundingClientRect();
    const dx = oldRect.left - newRect.left;
    const dy = oldRect.top - newRect.top - scrollDeltaY;
    if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) continue;
    const anim = child.animate(
      [{ translate: `${dx}px ${dy}px` }, { translate: "0 0" }],
      { duration: 180, easing: "cubic-bezier(0.2, 0, 0, 1)" }
    );
    if (child === releasedItem) releasedAnim = anim;
  }
  if (releasedItem) {
    if (releasedAnim) {
      releasedAnim.finished
        .catch(() => {})
        .finally(() => {
          if (!activeSongDrag || activeSongDrag.item !== releasedItem) {
            releasedItem.classList.remove("is-settling");
          }
        });
    } else {
      releasedItem.classList.remove("is-settling");
    }
  }
}

function clearDropMarker(list) {
  delete list.dataset.drop;
  list.style.removeProperty("--drop-x");
  list.style.removeProperty("--drop-y");
  list.style.removeProperty("--drop-w");
}

function computeDropReferenceNode(list, draggedItem, clientY) {
  const listRect = list.getBoundingClientRect();
  const clampedY = Math.max(listRect.top, Math.min(clientY, listRect.bottom));
  const pointerY = clampedY - listRect.top + list.scrollTop - list.clientTop;
  for (const child of list.children) {
    if (child === draggedItem) continue;
    const mid = child.offsetTop + child.offsetHeight / 2;
    if (pointerY < mid) return child;
  }
  return null;
}

function updateDropMarker(list, draggedItem, referenceNode) {
  if (referenceNode === draggedItem.nextElementSibling) {
    clearDropMarker(list);
    return;
  }
  const siblings = [...list.children].filter((c) => c !== draggedItem);
  if (siblings.length === 0) {
    clearDropMarker(list);
    return;
  }
  const nextIdx = referenceNode ? siblings.indexOf(referenceNode) : siblings.length;
  const prevEl = nextIdx > 0 ? siblings[nextIdx - 1] : null;
  const nextEl = nextIdx < siblings.length ? siblings[nextIdx] : null;

  let y = 0;
  if (prevEl && nextEl) {
    y = (prevEl.getBoundingClientRect().bottom + nextEl.getBoundingClientRect().top) / 2;
  } else if (nextEl) {
    y = nextEl.getBoundingClientRect().top - 2;
  } else if (prevEl) {
    y = prevEl.getBoundingClientRect().bottom + 2;
  }

  const listRect = list.getBoundingClientRect();
  list.style.setProperty("--drop-x", `${listRect.left + 8}px`);
  list.style.setProperty("--drop-y", `${y}px`);
  list.style.setProperty("--drop-w", `${Math.max(0, listRect.width - 16)}px`);
  list.dataset.drop = "true";
}

function cleanupSongDrag(drag) {
  activeSongDrag = null;
  cancelAnimationFrame(drag.rafId);
  drag.rafId = 0;
  document.documentElement.classList.remove("is-dragging-list");
  clearDropMarker(drag.list);
  drag.item.classList.remove("is-dragging");
  drag.item.style.translate = "";
  if (drag.handle.hasPointerCapture(drag.pointerId)) {
    try {
      drag.handle.releasePointerCapture(drag.pointerId);
    } catch (_) {}
  }
}

function finishSongDrag(commit) {
  const drag = activeSongDrag;
  if (!drag) return;
  const { list, item, referenceNode, startScrollTop } = drag;

  item.getAnimations().forEach((a) => a.finish());
  const oldScrollTop = list.scrollTop;
  const oldRects = new Map();
  for (const child of list.children) {
    oldRects.set(child, child.getBoundingClientRect());
  }

  cleanupSongDrag(drag);

  if (!commit) {
    list.scrollTop = startScrollTop;
    item.scrollIntoView({ block: "nearest", inline: "nearest" });
    animateListFlip(list, oldRects, item, list.scrollTop - oldScrollTop);
    announceSongOrder("Riordino annullato");
    return;
  }

  if (referenceNode !== item.nextElementSibling) {
    moveNodeBefore(list, item, referenceNode);
    item.scrollIntoView({ block: "nearest", inline: "nearest" });
    animateListFlip(list, oldRects, item, list.scrollTop - oldScrollTop);
    persistSongOrderFromDom(list);
    const pos = [...list.children].indexOf(item) + 1;
    announceSongOrder(`${item.dataset.docTitle || "Brano"} spostato alla posizione ${pos}`);
  } else {
    animateListFlip(list, oldRects, item, 0);
  }
}

function initSongDragListeners() {
  if (initSongDragListeners.initialized) return;
  initSongDragListeners.initialized = true;

  document.addEventListener("pointermove", (e) => {
    const drag = activeSongDrag;
    if (!drag || e.pointerId !== drag.pointerId) return;
    drag.lastClientY = e.clientY;
    const dy = e.clientY - drag.startY + (drag.list.scrollTop - drag.startScrollTop);
    drag.item.style.translate = `0 ${dy}px`;
    drag.referenceNode = computeDropReferenceNode(drag.list, drag.item, e.clientY);
    updateDropMarker(drag.list, drag.item, drag.referenceNode);
  });

  document.addEventListener("pointerup", (e) => {
    const drag = activeSongDrag;
    if (!drag || e.pointerId !== drag.pointerId) return;
    finishSongDrag(true);
  });

  document.addEventListener("pointercancel", (e) => {
    const drag = activeSongDrag;
    if (!drag || e.pointerId !== drag.pointerId) return;
    finishSongDrag(false);
  });

  document.addEventListener("keydown", (e) => {
    if (activeSongDrag && e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      finishSongDrag(false);
    }
  });
}

function startSongPointerDrag(e, list, item, handle) {
  if (e.button !== 0 && e.pointerType === "mouse") return;
  if (activeSongDrag) return;
  e.preventDefault();
  e.stopPropagation();

  item.getAnimations().forEach((a) => a.finish());
  item.classList.remove("is-settling");

  const drag = {
    pointerId: e.pointerId,
    list,
    item,
    handle,
    startY: e.clientY,
    lastClientY: e.clientY,
    startScrollTop: list.scrollTop,
    itemHeight: item.offsetHeight || 40,
    referenceNode: item.nextElementSibling,
    rafId: 0,
    lastFrame: performance.now()
  };

  activeSongDrag = drag;
  document.documentElement.classList.add("is-dragging-list");
  item.classList.add("is-dragging");
  try {
    handle.setPointerCapture(e.pointerId);
  } catch (_) {}

  const stepAutoScroll = (now) => {
    if (!activeSongDrag || activeSongDrag !== drag) return;
    const dt = Math.min(32, now - drag.lastFrame) / 16.67;
    drag.lastFrame = now;

    if (list.scrollHeight > list.clientHeight) {
      const rect = list.getBoundingClientRect();
      const edge = Math.min(drag.itemHeight, rect.height / 3);
      let speed = 0;
      if (drag.lastClientY < rect.top + edge) {
        const dist = rect.top + edge - drag.lastClientY;
        speed = -Math.min(18, Math.max(2, (dist / edge) * 10));
      } else if (drag.lastClientY > rect.bottom - edge) {
        const dist = drag.lastClientY - (rect.bottom - edge);
        speed = Math.min(18, Math.max(2, (dist / edge) * 10));
      }
      if (speed !== 0) {
        const prevScroll = list.scrollTop;
        list.scrollTop += speed * dt;
        if (list.scrollTop !== prevScroll) {
          const dy = drag.lastClientY - drag.startY + (list.scrollTop - drag.startScrollTop);
          drag.item.style.translate = `0 ${dy}px`;
          drag.referenceNode = computeDropReferenceNode(list, drag.item, drag.lastClientY);
          updateDropMarker(list, drag.item, drag.referenceNode);
        }
      }
    }
    drag.rafId = requestAnimationFrame(stepAutoScroll);
  };
  drag.rafId = requestAnimationFrame(stepAutoScroll);
}

function attachSongKeyboardReorder(list, li, handle) {
  let grabbed = false;
  let originalNextSibling = null;
  let ignoreBlur = false;

  const setGrabbed = (next) => {
    grabbed = next;
    handle.setAttribute("aria-pressed", String(next));
    li.classList.toggle("is-grabbed", next);
  };

  const performKeyboardMove = (referenceNode) => {
    const oldScrollTop = list.scrollTop;
    const oldRects = new Map();
    for (const child of list.children) {
      oldRects.set(child, child.getBoundingClientRect());
    }
    ignoreBlur = true;
    moveNodeBefore(list, li, referenceNode);
    li.scrollIntoView({ block: "nearest", inline: "nearest" });
    handle.focus({ preventScroll: true });
    ignoreBlur = false;
    animateListFlip(list, oldRects, null, list.scrollTop - oldScrollTop);
  };

  handle.addEventListener("keydown", async (e) => {
    if (e.key === " " || e.key === "Enter") {
      e.preventDefault();
      e.stopPropagation();
      if (!grabbed) {
        originalNextSibling = li.nextElementSibling;
        setGrabbed(true);
        const pos = [...list.children].indexOf(li) + 1;
        announceSongOrder(`${li.dataset.docTitle || "Brano"} preso, posizione ${pos} di ${list.children.length}. Usa frecce su/giù per spostare, Spazio per rilasciare, Esc per annullare.`);
      } else {
        setGrabbed(false);
        const pos = [...list.children].indexOf(li) + 1;
        announceSongOrder(`${li.dataset.docTitle || "Brano"} rilasciato alla posizione ${pos}`);
      }
      return;
    }

    if (!grabbed) return;

    if (e.key === "ArrowUp") {
      e.preventDefault();
      e.stopPropagation();
      const prev = li.previousElementSibling;
      if (!prev) return;
      performKeyboardMove(prev);
      await persistSongOrderFromDom(list);
      const pos = [...list.children].indexOf(li) + 1;
      announceSongOrder(`Spostato alla posizione ${pos} di ${list.children.length}`);
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      e.stopPropagation();
      const next = li.nextElementSibling;
      if (!next) return;
      performKeyboardMove(next.nextElementSibling);
      await persistSongOrderFromDom(list);
      const pos = [...list.children].indexOf(li) + 1;
      announceSongOrder(`Spostato alla posizione ${pos} di ${list.children.length}`);
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      setGrabbed(false);
      if (originalNextSibling !== li.nextElementSibling) {
        performKeyboardMove(originalNextSibling);
        await persistSongOrderFromDom(list);
      }
      announceSongOrder("Riordino annullato");
    }
  });

  handle.addEventListener("blur", () => {
    if (ignoreBlur || !grabbed) return;
    setGrabbed(false);
  });
}

function normalizeSearchText(str) {
  return (str || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

function applySongFilter() {
  const input = document.getElementById("songFilterInput");
  const clearBtn = document.getElementById("btnClearSongFilter");
  const list = document.getElementById("songList");
  if (!input || !list) return;

  const rawQuery = input.value.trim();
  const query = normalizeSearchText(rawQuery);
  if (clearBtn) clearBtn.classList.toggle("hidden", !rawQuery);
  list.classList.toggle("is-filtered", Boolean(query));

  const existingEmpty = list.querySelector(".song-list-empty");
  if (existingEmpty) existingEmpty.remove();

  const items = [...list.querySelectorAll(".song-item")];
  let visibleCount = 0;
  for (const li of items) {
    const title = normalizeSearchText(li.dataset.docTitle || "");
    const matches = !query || title.includes(query);
    li.classList.toggle("hidden", !matches);
    if (matches) visibleCount++;
  }

  if (query && items.length > 0 && visibleCount === 0) {
    const emptyLi = document.createElement("li");
    emptyLi.className = "song-list-empty";
    emptyLi.textContent = "Nessun brano trovato";
    list.appendChild(emptyLi);
  }
}

function scrollActiveSongToTop() {
  const list = document.getElementById("songList");
  if (!list) return;
  const activeItem = list.querySelector(".song-item.active:not(.hidden)");
  if (!activeItem) return;
  list.scrollTop = Math.max(0, activeItem.offsetTop - 8);
}

function setSidebarCollapsed(collapsed, { persist = true, delay = 220 } = {}) {
  const sidebar = document.getElementById("sidebar");
  if (!sidebar) return;
  sidebar.classList.toggle("collapsed", collapsed);
  if (!collapsed) requestAnimationFrame(scrollActiveSongToTop);
  if (persist) {
    dbPut("meta", { key: "sidebarCollapsed", value: collapsed }).catch((e) => console.warn(e));
  }
  if (delay > 0) setTimeout(recalcPagination, delay);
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
  initSongDragListeners();
  list.innerHTML = "";

  for (let i = 0; i < set.docIds.length; i++) {
    const docId = set.docIds[i];
    const doc = await dbGet("docs", docId);
    const titleText = doc ? doc.title : docId;
    const li = document.createElement("li");
    li.className = "song-item" + (docId === state.activeDocId ? " active" : "");
    li.dataset.docId = docId;
    li.dataset.docTitle = titleText;
    li.onclick = () => openDocument(docId);

    const handle = document.createElement("button");
    handle.type = "button";
    handle.className = "song-drag-handle";
    handle.textContent = "⋮⋮";
    handle.title = "Trascina o premi Spazio per riordinare";
    handle.setAttribute("aria-label", `Riordina ${titleText}`);
    handle.setAttribute("aria-pressed", "false");
    handle.onclick = (e) => e.stopPropagation();
    handle.addEventListener("pointerdown", (e) => startSongPointerDrag(e, list, li, handle));
    handle.addEventListener("lostpointercapture", (e) => {
      if (activeSongDrag && activeSongDrag.pointerId === e.pointerId && activeSongDrag.handle === handle) {
        finishSongDrag(false);
      }
    });
    attachSongKeyboardReorder(list, li, handle);

    const isIndex = set.indexDocId === docId;
    const titleSpan = document.createElement("span");
    titleSpan.className = "song-item-title";
    titleSpan.style.pointerEvents = "none";
    titleSpan.textContent = `${isIndex ? "📑 " : `${i + 1}. `}${titleText}`;

    const actions = document.createElement("div");
    actions.className = "song-item-actions";

    const btnEdit = document.createElement("button");
    btnEdit.textContent = "✎";
    btnEdit.title = "Modifica su Google Docs";
    btnEdit.onclick = (e) => { e.stopPropagation(); openDocInGoogleDocsEdit(docId); };

    const btnDel = document.createElement("button");
    btnDel.textContent = "✕";
    btnDel.title = "Rimuovi dal set";
    btnDel.onclick = (e) => { e.stopPropagation(); removeDocFromSet(docId); };

    actions.append(btnEdit, btnDel);
    li.append(handle, titleSpan, actions);
    list.appendChild(li);
  }

  applySongFilter();
  requestAnimationFrame(scrollActiveSongToTop);
}

// --- Reader & Horizontal Pagination ---
async function openDocument(docId) {
  const entry = state.songEntry;
  state.songEntry = 0;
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

  // -1: arrivo da pagina oltre il limite → ultima pagina (come un libro);
  // -2: navigazione diretta al brano precedente → prima pagina
  state.currentPage = entry === -1 ? Number.MAX_SAFE_INTEGER : 0;
  await renderSidebar();
  requestAnimationFrame(() => {
    recalcPagination();
    if (entry !== 0) animateSongEntry(entry);
  });
}

// Ingresso nel brano con l'animazione "pagina di un libro": il contenuto
// scorre nella direzione di navigazione (entra da destra per il brano
// successivo, da sinistra per il precedente)
function animateSongEntry(delta) {
  const metrics = getReaderMetrics();
  if (!metrics || metrics.stepWidth <= 0) return;
  const { pagesEl, stepWidth } = metrics;

  pagesEl.classList.add("is-dragging"); // transizione disattivata per il posizionamento iniziale
  pagesEl.style.transform = delta > 0
    ? `translateX(${stepWidth}px)`
    : `translateX(${-(state.currentPage * stepWidth + stepWidth)}px)`;
  pagesEl.getBoundingClientRect(); // forza il reflow
  pagesEl.classList.remove("is-dragging");
  pagesEl.style.transform = `translateX(${-(state.currentPage * stepWidth)}px)`;
}

function getReaderMetrics() {
  const viewport = document.getElementById("readerViewport");
  const pagesEl = document.getElementById("readerPages");
  if (!viewport || !pagesEl) return null;

  const viewportStyles = getComputedStyle(viewport);
  const padLeft = parseFloat(viewportStyles.paddingLeft) || 0;
  const padRight = parseFloat(viewportStyles.paddingRight) || 0;
  const innerWidth = viewport.clientWidth - padLeft - padRight;
  const gap = 64;
  return { viewport, pagesEl, innerWidth, gap, stepWidth: innerWidth + gap };
}

function recalcPagination() {
  const metrics = getReaderMetrics();
  if (!metrics) return;
  const { pagesEl, innerWidth, gap, stepWidth } = metrics;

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
    return;
  }
  // Oltre l'ultima / la prima pagina: passa al brano successivo / precedente
  // del set (goSongInSet gestisce già i limiti della scaletta)
  const set = getActiveSet();
  if (set && set.docIds.length > 0) {
    goSongInSet(delta, true);
  } else {
    recalcPagination();
    if (delta > 0) showToast("Fine brano", 900);
  }
}

function isNarrowOrPortrait() {
  return window.innerWidth <= 768 || window.matchMedia("(orientation: portrait)").matches;
}

function collapseSidebarIfNarrow() {
  const sidebar = document.getElementById("sidebar");
  if (!sidebar || sidebar.classList.contains("collapsed")) return;
  if (!isNarrowOrPortrait()) return;
  setSidebarCollapsed(true);
}

function initReaderSwipe() {
  const viewport = document.getElementById("readerViewport");
  const pagesEl = document.getElementById("readerPages");
  if (!viewport || !pagesEl) return;

  let swipe = null;
  let touchSwipe = null;
  let suppressNextClick = false;
  let touchStart = null;

  const canStart = () =>
    document.getElementById("modalSearch").classList.contains("hidden") &&
    document.getElementById("modalSettings").classList.contains("hidden");

  viewport.addEventListener("dragstart", (e) => e.preventDefault());

  // --- Percorso Touch Events (iOS/Android) ---
  // Su iOS WebKit i pointer events del tocco vengono annullati dal gesture
  // recognizer nativo (WebKit bug 193962), quindi lo swipe col dito è guidato
  // interamente dagli eventi touch, che arrivano sempre.
  viewport.addEventListener("touchstart", (e) => {
    if (e.touches.length !== 1) { touchStart = null; return; }
    const t = e.touches[0];
    // Solo gli elementi interattivi conservano il comportamento nativo del tap;
    // su ogni altra parte blocchiamo subito il default del browser (scroll,
    // selezione, gesture di sistema) così lo swipe parte da qualunque punto
    // della pagina, non solo dal bordo.
    const interactive = !!e.target.closest("a, button, input, select, textarea");
    touchStart = { x: t.clientX, y: t.clientY, interactive };
    if (!interactive && canStart()) e.preventDefault();
  }, { passive: false });

  viewport.addEventListener("touchmove", (e) => {
    if (!touchStart || e.touches.length !== 1) return;
    if (!touchStart.interactive) e.preventDefault();
    if (touchStart.interactive || !canStart() || swipe) return;

    const t = e.touches[0];
    const dx = t.clientX - touchStart.x;
    const dy = t.clientY - touchStart.y;

    if (!touchSwipe) {
      if (Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx)) {
        touchStart = null;
        return;
      }
      if (Math.abs(dx) < 8 || Math.abs(dx) <= Math.abs(dy)) return;

      const metrics = getReaderMetrics();
      if (!metrics || metrics.stepWidth <= 0) return;

      touchSwipe = {
        pointerId: -1,
        startX: touchStart.x,
        startTime: performance.now(),
        dx: 0,
        active: true,
        stepWidth: metrics.stepWidth,
        baseOffset: state.currentPage * metrics.stepWidth
      };
      pagesEl.classList.add("is-dragging");
      viewport.classList.add("is-swiping");
    }

    touchSwipe.dx = dx;
    const atStartEdge = state.currentPage === 0 && dx > 0;
    const atEndEdge = state.currentPage >= state.totalPages - 1 && dx < 0;
    const visualDx = (atStartEdge || atEndEdge) ? dx * 0.25 : dx;
    pagesEl.style.transform = `translateX(${-touchSwipe.baseOffset + visualDx}px)`;
  }, { passive: false });

  viewport.addEventListener("touchend", () => {
    const wasTapCandidate = touchStart && !touchStart.interactive && canStart();
    touchStart = null;
    if (touchSwipe) {
      const current = touchSwipe;
      touchSwipe = null;
      finishSwipe(current, true);
    } else if (wasTapCandidate) {
      setTimeout(collapseSidebarIfNarrow, 0);
    }
  });

  viewport.addEventListener("touchcancel", () => {
    touchStart = null;
    if (!touchSwipe) return;
    const current = touchSwipe;
    touchSwipe = null;
    finishSwipe(current, false);
  });

  // --- Percorso Pointer Events (mouse/pen su desktop) ---

  viewport.addEventListener("click", (e) => {
    if (!suppressNextClick) return;
    suppressNextClick = false;
    e.preventDefault();
    e.stopPropagation();
  }, true);

  viewport.addEventListener("pointerdown", (e) => {
    if (e.pointerType === "touch") return; // il tocco è gestito dagli eventi touch
    if (e.button !== 0 && e.pointerType === "mouse") return;
    if (swipe || touchSwipe) return;
    if (!canStart()) return;
    if (e.target.closest("button, input, select, textarea")) return;

    const metrics = getReaderMetrics();
    if (!metrics || metrics.stepWidth <= 0) return;

    swipe = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      startTime: performance.now(),
      dx: 0,
      active: false,
      cancelled: false,
      stepWidth: metrics.stepWidth,
      baseOffset: state.currentPage * metrics.stepWidth
    };
  });

  const finishSwipe = (current, commit) => {
    pagesEl.classList.remove("is-dragging");
    viewport.classList.remove("is-swiping");
    if (current.pointerId >= 0 && viewport.hasPointerCapture(current.pointerId)) {
      try {
        viewport.releasePointerCapture(current.pointerId);
      } catch (_) {}
    }

    if (!current.active) {
      if (commit) setTimeout(collapseSidebarIfNarrow, 0);
      return;
    }

    suppressNextClick = true;
    setTimeout(() => { suppressNextClick = false; }, 0);
    collapseSidebarIfNarrow();

    if (!commit) {
      recalcPagination();
      return;
    }

    const dt = Math.max(1, performance.now() - current.startTime);
    const velocity = current.dx / dt;
    const distThreshold = Math.min(90, current.stepWidth * 0.18);
    const shouldTurn = Math.abs(current.dx) >= distThreshold || (Math.abs(velocity) >= 0.35 && Math.abs(current.dx) >= 24);

    if (shouldTurn && current.dx < 0) {
      goPage(1);
    } else if (shouldTurn && current.dx > 0) {
      goPage(-1);
    } else {
      recalcPagination();
    }
  };

  const endSwipe = (commit) => {
    if (!swipe) return;
    const current = swipe;
    swipe = null;
    finishSwipe(current, commit);
  };

  viewport.addEventListener("pointermove", (e) => {
    if (!swipe || e.pointerId !== swipe.pointerId || swipe.cancelled) return;
    const dx = e.clientX - swipe.startX;
    const dy = e.clientY - swipe.startY;

    if (!swipe.active) {
      if (Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx)) {
        swipe.cancelled = true;
        return;
      }
      if (Math.abs(dx) < 8 || Math.abs(dx) <= Math.abs(dy)) return;
      swipe.active = true;
      pagesEl.classList.add("is-dragging");
      viewport.classList.add("is-swiping");
      try {
        viewport.setPointerCapture(e.pointerId);
      } catch (_) {}
    }

    swipe.dx = dx;
    const atStartEdge = state.currentPage === 0 && dx > 0;
    const atEndEdge = state.currentPage >= state.totalPages - 1 && dx < 0;
    const visualDx = (atStartEdge || atEndEdge) ? dx * 0.25 : dx;
    pagesEl.style.transform = `translateX(${-swipe.baseOffset + visualDx}px)`;
  });

  viewport.addEventListener("pointerup", (e) => {
    if (!swipe || e.pointerId !== swipe.pointerId) return;
    endSwipe(!swipe.cancelled);
  });

  viewport.addEventListener("pointercancel", (e) => {
    if (!swipe || e.pointerId !== swipe.pointerId) return;
    endSwipe(false);
  });

  viewport.addEventListener("lostpointercapture", (e) => {
    if (!swipe || e.pointerId !== swipe.pointerId) return;
    endSwipe(false);
  });
}

function goSongInSet(delta, chained) {
  const set = getActiveSet();
  if (!set || set.docIds.length === 0) return;
  // Direzione di ingresso nel brano, per l'animazione "pagina di un libro":
  // chained (arrivo da pagina oltre il limite) atterra sull'ultima pagina se
  // si torna indietro, la navigazione diretta (pulsanti/tasti) sulla prima.
  state.songEntry = delta > 0 ? 1 : (chained ? -1 : -2);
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
    const updated = await fetchAndStoreDoc(state.activeDocId, { recursive: true, addToActiveSet: true });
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
      await fetchAndStoreDoc(docId, { recursive: true, visited, addToActiveSet: true });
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
  if (activeSongDrag) return;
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
window.addEventListener("orientationchange", () => setTimeout(recalcPagination, 150));
window.addEventListener("online", updateNetworkStatus);
window.addEventListener("offline", updateNetworkStatus);

// --- DOM Bindings & Init ---
async function init() {
  state.db = await openDB();

  const readerViewport = document.getElementById("readerViewport");
  if (readerViewport && "ResizeObserver" in window) {
    let resizeRaf = 0;
    new ResizeObserver(() => {
      cancelAnimationFrame(resizeRaf);
      resizeRaf = requestAnimationFrame(recalcPagination);
    }).observe(readerViewport);
  }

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

  // Ripristina stato visibilità sidebar
  const sidebarMeta = await dbGet("meta", "sidebarCollapsed");
  if (sidebarMeta && typeof sidebarMeta.value === "boolean") {
    const sidebar = document.getElementById("sidebar");
    if (sidebar) {
      sidebar.style.transition = "none";
      setSidebarCollapsed(sidebarMeta.value, { persist: false, delay: 0 });
      sidebar.offsetHeight;
      sidebar.style.transition = "";
    }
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
    const sidebar = document.getElementById("sidebar");
    if (!sidebar) return;
    setSidebarCollapsed(!sidebar.classList.contains("collapsed"));
  };

  document.getElementById("setSelector").onchange = async (e) => {
    state.activeSetId = e.target.value;
    await dbPut("meta", { key: "activeSetId", value: state.activeSetId });
    const filterInput = document.getElementById("songFilterInput");
    if (filterInput) filterInput.value = "";
    await renderSidebar();
  };

  const songFilterInput = document.getElementById("songFilterInput");
  const btnClearSongFilter = document.getElementById("btnClearSongFilter");
  if (songFilterInput) {
    songFilterInput.addEventListener("input", applySongFilter);
    songFilterInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        const firstVisible = document.querySelector("#songList .song-item:not(.hidden)");
        if (firstVisible && firstVisible.dataset.docId) {
          e.preventDefault();
          openDocument(firstVisible.dataset.docId);
          songFilterInput.blur();
        }
      } else if (e.key === "Escape") {
        e.preventDefault();
        if (songFilterInput.value) {
          songFilterInput.value = "";
          applySongFilter();
          requestAnimationFrame(scrollActiveSongToTop);
        } else {
          songFilterInput.blur();
        }
      }
    });
  }
  if (btnClearSongFilter && songFilterInput) {
    btnClearSongFilter.onclick = () => {
      songFilterInput.value = "";
      applySongFilter();
      requestAnimationFrame(scrollActiveSongToTop);
      songFilterInput.focus();
    };
  }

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

    if (navigator.onLine) {
      try {
        showToast("Indice impostato. Scarico i brani collegati...");
        const updated = await fetchAndStoreDoc(state.activeDocId, { recursive: true, addToActiveSet: true });
        if (updated) {
          await openDocument(updated.id);
          showToast(`Indice pronto (${updated.linkedDocIds.length} link trovati)!`);
        }
      } catch (err) {
        showToast("Indice impostato (sync link: " + err.message + ")");
      }
    } else {
      showToast("Documento impostato come Indice del set!");
    }
  };

  const btnEditCurrent = document.getElementById("btnEditCurrent");
  if (btnEditCurrent) {
    btnEditCurrent.onclick = () => openDocInGoogleDocsEdit(state.activeDocId);
  }

  document.getElementById("btnRefreshCurrent").onclick = refreshCurrentDoc;
  document.getElementById("btnRefreshSet").onclick = refreshEntireSet;
  document.getElementById("btnStageMode").onclick = () => toggleStageMode(true);
  document.getElementById("btnExitStage").onclick = () => toggleStageMode(false);

  document.getElementById("btnPrevPage").onclick = () => goPage(-1);
  document.getElementById("btnNextPage").onclick = () => goPage(1);
  initReaderSwipe();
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
  const versionLabel = document.getElementById("appVersionLabel");
  if (versionLabel) versionLabel.textContent = `Versione ${APP_VERSION}`;

  if ("serviceWorker" in navigator) {
    const hadController = Boolean(navigator.serviceWorker.controller);
    let swRefreshing = false;
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      if (!hadController || swRefreshing) return;
      swRefreshing = true;
      window.location.reload();
    });
    navigator.serviceWorker.register("./sw.js", { updateViaCache: "none" })
      .then((reg) => reg.update().catch(() => {}))
      .catch((e) => console.warn("SW non registrato:", e));
  }
  updateNetworkStatus();
  setTimeout(initGoogleAuth, 600);
}

init();