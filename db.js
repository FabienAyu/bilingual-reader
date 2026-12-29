/**
 * Local IndexedDB storage for BilingualStudio Reader (v2).
 * Keeps all imported .bilingual.json books, reading progress, and saved sentence excerpts strictly on-device.
 */

const DB_NAME = "BilingualStudioDB";
const DB_VERSION = 2;

function openDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = (e) => {
      const db = e.target.result;
      if (!db.objectStoreNames.contains("books")) {
        db.createObjectStore("books", { keyPath: "book_id" });
      }
      if (!db.objectStoreNames.contains("progress")) {
        db.createObjectStore("progress", { keyPath: "book_id" });
      }
      if (!db.objectStoreNames.contains("settings")) {
        db.createObjectStore("settings", { keyPath: "key" });
      }
      if (!db.objectStoreNames.contains("highlights")) {
        const hs = db.createObjectStore("highlights", { keyPath: "key" });
        hs.createIndex("by_book", "book_id", { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function tx(storeName, mode, fn) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const t = db.transaction(storeName, mode);
    const store = t.objectStore(storeName);
    const req = fn(store);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function saveBook(bookData) {
  const record = {
    ...bookData,
    imported_at: new Date().toISOString()
  };
  await tx("books", "readwrite", (s) => s.put(record));
  return record;
}

export async function listBooks() {
  const all = await tx("books", "readonly", (s) => s.getAll());
  return all.sort((a, b) => (b.imported_at || "").localeCompare(a.imported_at || ""));
}

export async function getBook(bookId) {
  return tx("books", "readonly", (s) => s.get(bookId));
}

export async function deleteBook(bookId) {
  await tx("books", "readwrite", (s) => s.delete(bookId));
  await tx("progress", "readwrite", (s) => s.delete(bookId));
}

export async function getProgress(bookId) {
  return (await tx("progress", "readonly", (s) => s.get(bookId))) || null;
}

export async function listAllProgress() {
  return tx("progress", "readonly", (s) => s.getAll());
}

export async function saveProgress(bookId, prog) {
  const record = {
    book_id: bookId,
    chapter_id: prog.chapter_id,
    block_id: prog.block_id || null,
    scroll_ratio: prog.scroll_ratio ?? 0,
    updated_at: new Date().toISOString()
  };
  await tx("progress", "readwrite", (s) => s.put(record));
  return record;
}

export async function getSettings() {
  const rec = await tx("settings", "readonly", (s) => s.get("user_prefs"));
  return rec ? rec.value : null;
}

export async function saveSettings(prefs) {
  await tx("settings", "readwrite", (s) => s.put({ key: "user_prefs", value: prefs }));
}

// ============ SAVED SENTENCES / HIGHLIGHTS ============
export async function saveHighlight(item) {
  const key = `${item.book_id}::${item.unit_id}`;
  const record = {
    ...item,
    key,
    created_at: item.created_at || new Date().toISOString(),
    updated_at: new Date().toISOString()
  };
  await tx("highlights", "readwrite", (s) => s.put(record));
  return record;
}

export async function deleteHighlight(bookId, unitId) {
  const key = `${bookId}::${unitId}`;
  await tx("highlights", "readwrite", (s) => s.delete(key));
}

export async function listHighlights(bookId = null) {
  const all = await tx("highlights", "readonly", (s) => s.getAll());
  const filtered = bookId ? all.filter((h) => h.book_id === bookId) : all;
  return filtered.sort((a, b) => (b.created_at || "").localeCompare(a.created_at || ""));
}
