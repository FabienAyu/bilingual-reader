import {
  saveBook,
  listBooks,
  getBook,
  deleteBook,
  getProgress,
  listAllProgress,
  saveProgress,
  getSettings,
  saveSettings
} from "./db.js";

const DEFAULT_PREFS = {
  theme: "sepia",
  font: "serif",
  fontSize: 19,
  lineHeight: 1.85,
  maxWidth: 740,
  mode: "tap-zh", // tap-zh | interlinear | tap-en | split
  singleFocus: true,
  showNotes: true,
  unitDot: false
};

const NOTE_LABELS = {
  term: "术语 / 黑话",
  culture: "文化 / 背景",
  note: "译注",
  concept: "概念辨析"
};

const THEME_COLORS = {
  sepia: "#f7f2e8",
  light: "#ffffff",
  dark: "#14161a",
  cyber: "#0a0d11"
};

// Zero-copyright interactive onboarding sample
const DEMO_BOOK = {
  schema_version: "1.0",
  book_id: "demo-guide",
  series_id: null,
  book_type: "guide",
  metadata: {
    title_en: "Interactive Reading Guide",
    title_zh: "双语交互体验样例",
    author_en: "BilingualStudio",
    author_zh: "BilingualStudio",
    year: 2026,
    series_title_zh: "快速上手指南",
    build_type: "complete"
  },
  glossary: [
    {
      id: "demo_sense_unit",
      en: "Sense-Unit Alignment",
      zh: "意群对齐",
      category: "term",
      brief: "以自然语义单元而非僵硬机械句式进行中英对应，兼顾文学流畅度与紧贴对照。"
    }
  ],
  parts: [{ id: "p1", label: "GUIDE", title_en: "How It Works", title_zh: "交互演示" }],
  chapters: [
    {
      id: "ch01",
      part_id: "p1",
      number: 1,
      title_en: "Tap Any Sentence",
      title_zh: "轻点任意句子试试看",
      word_count_en: 68,
      blocks: [
        {
          id: "d_p001",
          type: "paragraph",
          scene_break: false,
          units: [
            {
              id: "d_p001_u01",
              en: "Tap this Chinese sentence, and its exact English counterpart will slide open directly underneath.",
              zh: "轻点这句中文，对应的英文原句就会紧贴下方原地滑出。",
              notes: []
            },
            {
              id: "d_p001_u02",
              en: "Your eyes barely move, keeping the flow of literary immersion completely intact.",
              zh: "你的视线几乎无需移动，文学阅读的沉浸感不会被打破。",
              notes: []
            }
          ]
        },
        {
          id: "d_p002",
          type: "paragraph",
          scene_break: false,
          units: [
            {
              id: "d_p002_u01",
              en: "Words with a subtle dotted underline carry clickable annotations for slang, drugs, cultural references, or translation nuances.",
              zh: "带有极淡虚线的词组支持意群对齐与点击式注释，用来解释黑话、药物作用、80年代文化梗或译者取舍。",
              notes: [
                {
                  type: "term",
                  anchor: "意群对齐",
                  text: "绝大多数为 1 句对 1 句；遇到必须拆合句才能去翻译腔的地方，则将相邻 1–2 句打包为短单元。"
                },
                {
                  type: "culture",
                  anchor: "80年代文化梗",
                  text: "点击虚线词只会弹出这张卡片，不会误触收起英文译文。"
                }
              ]
            },
            {
              id: "d_p002_u02",
              en: "Use the top bar to switch between Tap-to-Reveal, Interlinear, Reverse English, or iPad Landscape Split View.",
              zh: "随时点击顶部栏，即可在「点句显英」「逐句对照」「点英显中」和「横屏双栏」四种模式间无缝切换。",
              notes: []
            }
          ]
        }
      ]
    }
  ]
};

let prefs = { ...DEFAULT_PREFS };
let currentBook = null;
let currentChapterIdx = 0;
let activeUnitId = null;
let expandedUnits = new Set();
let scrollSaveTimer = null;

// DOM refs
const $ = (id) => document.getElementById(id);

function showToast(msg, duration = 2400) {
  const el = $("toast");
  el.textContent = msg;
  el.classList.remove("hidden");
  clearTimeout(el._t);
  el._t = setTimeout(() => el.classList.add("hidden"), duration);
}

function escapeHtml(str) {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function renderInlineItalics(text) {
  // Convert *italic* safely after escaping HTML
  const escaped = escapeHtml(text);
  return escaped.replace(/\*([^*]+)\*/g, "<em>$1</em>");
}

function renderZhWithNotes(zh, notes = [], unitId) {
  if (!notes || notes.length === 0) {
    return renderInlineItalics(zh);
  }
  // Build clean text without * for reliable anchor matching, then re-inject italics on segments
  // Simple robust approach: match each anchor once on rendered HTML text segments
  let html = renderInlineItalics(zh);
  notes.forEach((n, idx) => {
    if (!n.anchor) return;
    const escapedAnchor = escapeHtml(n.anchor);
    const pos = html.indexOf(escapedAnchor);
    if (pos !== -1) {
      const replacement = `<span class="note-anchor" data-unit-id="${unitId}" data-note-idx="${idx}" data-note-type="${escapeHtml(n.type || "note")}">${escapedAnchor}</span>`;
      html = html.slice(0, pos) + replacement + html.slice(pos + escapedAnchor.length);
    }
  });
  return html;
}

function applyPrefs() {
  document.body.dataset.theme = prefs.theme;
  document.body.dataset.font = prefs.font;
  document.body.classList.toggle("hide-notes", !prefs.showNotes);
  document.body.classList.toggle("show-unit-dot", !!prefs.unitDot);

  const root = document.documentElement.style;
  root.setProperty("--reader-font-size", `${prefs.fontSize}px`);
  root.setProperty("--reader-line-height", String(prefs.lineHeight));
  root.setProperty("--reader-max-width", `${prefs.maxWidth}px`);

  const metaTheme = $("meta-theme-color");
  if (metaTheme) metaTheme.setAttribute("content", THEME_COLORS[prefs.theme] || "#f7f2e8");

  // Sync UI controls
  document.querySelectorAll("#theme-picker .seg-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.theme === prefs.theme);
  });
  document.querySelectorAll("#font-picker .seg-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.font === prefs.font);
  });
  document.querySelectorAll("#mode-pills .pill").forEach((b) => {
    b.classList.toggle("active", b.dataset.mode === prefs.mode);
  });

  $("range-fontsize").value = prefs.fontSize;
  $("val-fontsize").textContent = `${prefs.fontSize}px`;
  $("range-lineheight").value = prefs.lineHeight;
  $("val-lineheight").textContent = Number(prefs.lineHeight).toFixed(2);
  $("range-maxwidth").value = prefs.maxWidth;
  $("val-maxwidth").textContent = `${prefs.maxWidth}px`;
  $("toggle-single-focus").checked = !!prefs.singleFocus;
  $("toggle-show-notes").checked = !!prefs.showNotes;
  $("toggle-unit-dot").checked = !!prefs.unitDot;
}

async function persistPrefs() {
  applyPrefs();
  await saveSettings(prefs);
}

// ============ LIBRARY ============
async function renderLibrary() {
  const books = await listBooks();
  const progs = await listAllProgress();
  const progMap = new Map(progs.map((p) => [p.book_id, p]));

  const grid = $("book-grid");
  const empty = $("empty-state");
  grid.innerHTML = "";

  if (books.length === 0) {
    empty.classList.remove("hidden");
    return;
  }
  empty.classList.add("hidden");

  for (const bk of books) {
    const prog = progMap.get(bk.book_id);
    const totalCh = (bk.chapters || []).length;
    let pct = 0;
    let progText = "尚未开始";
    if (prog && totalCh > 0) {
      const idx = bk.chapters.findIndex((c) => c.id === prog.chapter_id);
      if (idx >= 0) {
        pct = Math.min(100, Math.round(((idx + (prog.scroll_ratio || 0)) / totalCh) * 100));
        progText = `${bk.chapters[idx].title_zh || bk.chapters[idx].id} · ${pct}%`;
      }
    }

    const meta = bk.metadata || {};
    const buildLabel =
      meta.build_type === "mvp"
        ? "样章 MVP"
        : meta.build_type === "partial"
          ? `已收录 ${totalCh} 章`
          : `全本 ${totalCh} 章`;

    const card = document.createElement("div");
    card.className = "book-card";
    card.innerHTML = `
      <div class="book-card-tag">
        <span>${escapeHtml(meta.series_title_zh || "双语精读")}</span>
        <span>·</span>
        <span>${escapeHtml(buildLabel)}</span>
      </div>
      <h3>${escapeHtml(meta.title_zh || bk.book_id)}</h3>
      <p class="en-title">${escapeHtml(meta.title_en || "")}</p>
      <div class="meta-row">
        <span>${escapeHtml(meta.author_zh || meta.author_en || "")}</span>
        <span>${escapeHtml(progText)}</span>
      </div>
      <div class="book-progress-track">
        <div class="book-progress-bar" style="width:${pct}%"></div>
      </div>
      <div class="book-card-actions">
        <button class="btn primary btn-open-book">继续阅读</button>
        <button class="btn danger btn-del-book" title="从本机移除">移除</button>
      </div>
    `;
    card.querySelector(".btn-open-book").addEventListener("click", () => openBook(bk.book_id));
    card.querySelector(".btn-del-book").addEventListener("click", async () => {
      if (confirm(`确定从本机书架移除《${meta.title_zh || bk.book_id}》吗？`)) {
        await deleteBook(bk.book_id);
        showToast("已从本机移除");
        renderLibrary();
      }
    });
    grid.appendChild(card);
  }
}

// ============ READER ============
async function openBook(bookId) {
  const bk = await getBook(bookId);
  if (!bk || !bk.chapters || bk.chapters.length === 0) {
    showToast("书本数据为空或已损坏");
    return;
  }
  currentBook = bk;
  const prog = await getProgress(bookId);
  let startIdx = 0;
  let restoreRatio = 0;
  if (prog) {
    const found = bk.chapters.findIndex((c) => c.id === prog.chapter_id);
    if (found >= 0) {
      startIdx = found;
      restoreRatio = prog.scroll_ratio || 0;
    }
  }

  $("library-view").classList.remove("active");
  $("reader-view").classList.add("active");
  $("topbar-book-title").textContent = bk.metadata?.title_zh || bk.book_id;

  renderTOC();
  renderGlossary("");
  renderChapter(startIdx, restoreRatio);
}

function renderTOC() {
  const list = $("toc-list");
  list.innerHTML = "";
  const partsMap = new Map((currentBook.parts || []).map((p) => [p.id, p]));
  let lastPart = null;

  currentBook.chapters.forEach((ch, idx) => {
    if (ch.part_id && ch.part_id !== lastPart) {
      lastPart = ch.part_id;
      const pt = partsMap.get(ch.part_id);
      if (pt) {
        const div = document.createElement("div");
        div.className = "toc-part";
        div.textContent = pt.title_zh || `${pt.label} · ${pt.title_en}`;
        list.appendChild(div);
      }
    }
    const btn = document.createElement("button");
    btn.className = `toc-item ${idx === currentChapterIdx ? "active" : ""}`;
    btn.innerHTML = `
      <span>${escapeHtml(ch.title_zh || ch.title_en)}</span>
      <span class="wc">${ch.word_count_en ? `${ch.word_count_en}词` : ""}</span>
    `;
    btn.addEventListener("click", () => {
      closeDrawer("drawer-toc");
      renderChapter(idx, 0);
    });
    list.appendChild(btn);
  });
}

function renderGlossary(query = "") {
  const list = $("glossary-list");
  const q = query.trim().toLowerCase();
  const entries = (currentBook?.glossary || []).filter((g) => {
    if (!q) return true;
    return (
      (g.zh || "").toLowerCase().includes(q) ||
      (g.en || "").toLowerCase().includes(q) ||
      (g.brief || "").toLowerCase().includes(q)
    );
  });

  if (entries.length === 0) {
    list.innerHTML = `<p class="muted" style="padding:1rem 0;">未找到匹配术语</p>`;
    return;
  }

  list.innerHTML = entries
    .map(
      (g) => `
    <div class="glossary-card">
      <div class="glossary-card-head">
        <strong>${escapeHtml(g.zh || "")}</strong>
        <span>${escapeHtml(g.en || "")}</span>
      </div>
      <p>${escapeHtml(g.brief || "")}</p>
    </div>
  `
    )
    .join("");
}

function renderChapter(idx, restoreScrollRatio = 0) {
  currentChapterIdx = idx;
  expandedUnits.clear();
  activeUnitId = null;
  hideNotePopover();
  updateCollapseFab();

  const ch = currentBook.chapters[idx];
  const partsMap = new Map((currentBook.parts || []).map((p) => [p.id, p]));
  const part = ch.part_id ? partsMap.get(ch.part_id) : null;

  $("topbar-chapter-label").textContent = `${ch.title_zh || ch.title_en} (${idx + 1}/${currentBook.chapters.length})`;
  $("chapter-nav-info").textContent = `${idx + 1} / ${currentBook.chapters.length}`;
  $("btn-prev-chapter").disabled = idx === 0;
  $("btn-next-chapter").disabled = idx === currentBook.chapters.length - 1;

  // Update active state in TOC
  document.querySelectorAll("#toc-list .toc-item").forEach((el, i) => {
    el.classList.toggle("active", i === idx);
  });

  const article = $("reader-article");
  article.className = `reader-article mode-${prefs.mode}`;

  const partsHtml = [];
  partsHtml.push(`
    <header class="chapter-header">
      ${part ? `<div class="chapter-part-label">${escapeHtml(part.title_zh || part.title_en)}</div>` : ""}
      <h2>${escapeHtml(ch.title_zh || ch.title_en)}</h2>
      ${ch.title_en ? `<div class="chapter-en-sub">${escapeHtml(ch.title_en)}</div>` : ""}
    </header>
  `);

  for (const blk of ch.blocks || []) {
    if (blk.scene_break) {
      partsHtml.push(`<div class="scene-break" aria-hidden="true">···</div>`);
    }

    const btype = blk.type || "paragraph";
    const units = blk.units || [];

    if (prefs.mode === "split") {
      const zhCol = units
        .map(
          (u) =>
            `<span class="split-unit zh-text" data-unit-id="${u.id}">${renderZhWithNotes(u.zh, u.notes, u.id)}</span>`
        )
        .join(" ");
      const enCol = units
        .map(
          (u) => `<span class="split-unit en-text" data-unit-id="${u.id}">${renderInlineItalics(u.en)}</span>`
        )
        .join(" ");
      partsHtml.push(`
        <div class="block block-${btype} split-block" data-block-id="${blk.id}">
          <div class="split-col-zh">${zhCol}</div>
          <div class="split-col-en">${enCol}</div>
        </div>
      `);
    } else {
      const isEnPrimary = prefs.mode === "tap-en";
      const unitsHtml = units
        .map((u, uIdx) => {
          const primaryHtml = isEnPrimary
            ? `<span class="unit-primary en-text">${renderInlineItalics(u.en)}</span>`
            : `<span class="unit-primary zh-text">${renderZhWithNotes(u.zh, u.notes, u.id)}</span>`;
          const revealHtml = isEnPrimary
            ? `<span class="unit-reveal zh-text">${renderZhWithNotes(u.zh, u.notes, u.id)}</span>`
            : `<span class="unit-reveal en-text">${renderInlineItalics(u.en)}</span>`;
          const dot = uIdx < units.length - 1 ? `<span class="unit-dot">·</span>` : "";
          const sep = isEnPrimary && uIdx < units.length - 1 ? " " : "";
          return `<span class="unit-wrap" data-unit-id="${u.id}">${primaryHtml}${dot}${revealHtml}</span>${sep}`;
        })
        .join("");

      partsHtml.push(`<div class="block block-${btype}" data-block-id="${blk.id}">${unitsHtml}</div>`);
    }
  }

  article.innerHTML = partsHtml.join("");

  const scroller = $("reader-scroll");
  requestAnimationFrame(() => {
    const maxScroll = Math.max(1, scroller.scrollHeight - scroller.clientHeight);
    scroller.scrollTop = Math.round(maxScroll * restoreScrollRatio);
    updateScrollBar();
  });
}

function findUnitById(unitId) {
  const ch = currentBook?.chapters?.[currentChapterIdx];
  if (!ch) return null;
  for (const blk of ch.blocks || []) {
    for (const u of blk.units || []) {
      if (u.id === unitId) return u;
    }
  }
  return null;
}

function handleArticleClick(e) {
  // 1. Check if user tapped an annotation anchor first
  const anchor = e.target.closest(".note-anchor");
  if (anchor && prefs.showNotes) {
    e.stopPropagation();
    const uid = anchor.dataset.unitId;
    const nIdx = Number(anchor.dataset.noteIdx);
    const unit = findUnitById(uid);
    const note = unit?.notes?.[nIdx];
    if (note) {
      showNotePopover(note, anchor);
    }
    return;
  }

  // Close open note popover if tapping elsewhere
  hideNotePopover();

  // 2. Split mode twin highlight
  if (prefs.mode === "split") {
    const su = e.target.closest(".split-unit");
    if (!su) return;
    const uid = su.dataset.unitId;
    document.querySelectorAll(".split-unit.twin-active").forEach((el) => el.classList.remove("twin-active"));
    if (activeUnitId === uid) {
      activeUnitId = null;
    } else {
      activeUnitId = uid;
      document.querySelectorAll(`.split-unit[data-unit-id="${uid}"]`).forEach((el) => el.classList.add("twin-active"));
    }
    return;
  }

  // 3. Interlinear mode needs no tap-to-expand
  if (prefs.mode === "interlinear") return;

  // 4. Tap-to-reveal sentence toggle
  const wrap = e.target.closest(".unit-wrap");
  if (!wrap) return;
  const uid = wrap.dataset.unitId;
  const isOpen = wrap.classList.contains("expanded");

  if (isOpen) {
    wrap.classList.remove("expanded");
    expandedUnits.delete(uid);
  } else {
    if (prefs.singleFocus) {
      document.querySelectorAll(".unit-wrap.expanded").forEach((el) => el.classList.remove("expanded"));
      expandedUnits.clear();
    }
    wrap.classList.add("expanded");
    expandedUnits.add(uid);
  }
  updateCollapseFab();
}

function updateCollapseFab() {
  const fab = $("btn-collapse-all");
  const shouldShow =
    (prefs.mode === "tap-zh" || prefs.mode === "tap-en") && expandedUnits.size >= 2;
  fab.classList.toggle("hidden", !shouldShow);
}

function showNotePopover(note, anchorEl) {
  document.querySelectorAll(".note-anchor.active").forEach((el) => el.classList.remove("active"));
  anchorEl.classList.add("active");

  const pop = $("note-popover");
  const badge = $("note-pop-badge");
  const ntype = note.type || "note";
  badge.textContent = NOTE_LABELS[ntype] || "注释";
  badge.className = `note-badge type-${ntype}`;
  $("note-pop-anchor").textContent = note.anchor || "";
  $("note-pop-text").textContent = note.text || "";
  pop.classList.remove("hidden");
}

function hideNotePopover() {
  $("note-popover").classList.add("hidden");
  document.querySelectorAll(".note-anchor.active").forEach((el) => el.classList.remove("active"));
}

function updateScrollBar() {
  const scroller = $("reader-scroll");
  const maxScroll = Math.max(1, scroller.scrollHeight - scroller.clientHeight);
  const ratio = Math.min(1, Math.max(0, scroller.scrollTop / maxScroll));
  $("reading-progress-fill").style.width = `${(ratio * 100).toFixed(1)}%`;

  if (currentBook) {
    clearTimeout(scrollSaveTimer);
    scrollSaveTimer = setTimeout(() => {
      const ch = currentBook.chapters[currentChapterIdx];
      if (ch) {
        saveProgress(currentBook.book_id, {
          chapter_id: ch.id,
          scroll_ratio: Number(ratio.toFixed(4))
        });
      }
    }, 350);
  }
}

// ============ DRAWERS ============
function openDrawer(id) {
  const el = $(id);
  el.classList.remove("hidden");
  el.setAttribute("aria-hidden", "false");
}
function closeDrawer(id) {
  const el = $(id);
  el.classList.add("hidden");
  el.setAttribute("aria-hidden", "true");
}

// ============ IMPORT / BACKUP ============
async function handleBookFileImport(file) {
  try {
    const text = await file.text();
    const data = JSON.parse(text);
    if (!data.book_id || !Array.isArray(data.chapters)) {
      throw new Error("无效的 .bilingual.json 格式");
    }
    await saveBook(data);
    showToast(`已导入《${data.metadata?.title_zh || data.book_id}》（${data.chapters.length}章）`);
    await renderLibrary();
  } catch (err) {
    alert(`导入失败：${err.message}`);
  }
}

async function exportProgressBackup() {
  const progs = await listAllProgress();
  const payload = {
    exported_at: new Date().toISOString(),
    prefs,
    progress: progs
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `bilingual-studio-backup-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  URL.revokeObjectURL(a.href);
  showToast("已导出进度与设置备份");
}

async function restoreProgressBackup(file) {
  try {
    const data = JSON.parse(await file.text());
    if (data.prefs) {
      prefs = { ...DEFAULT_PREFS, ...data.prefs };
      await persistPrefs();
    }
    if (Array.isArray(data.progress)) {
      for (const p of data.progress) {
        if (p.book_id && p.chapter_id) {
          await saveProgress(p.book_id, p);
        }
      }
    }
    showToast("已恢复阅读进度与设置");
    await renderLibrary();
  } catch (err) {
    alert(`恢复失败：${err.message}`);
  }
}

// ============ INIT ============
async function init() {
  const saved = await getSettings();
  if (saved) prefs = { ...DEFAULT_PREFS, ...saved };
  applyPrefs();

  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("./sw.js").catch(() => {});
  }

  // Library events
  $("btn-import-book").addEventListener("click", () => $("file-import-book").click());
  $("btn-empty-import").addEventListener("click", () => $("file-import-book").click());
  $("file-import-book").addEventListener("change", (e) => {
    const f = e.target.files?.[0];
    if (f) handleBookFileImport(f);
    e.target.value = "";
  });

  $("btn-load-demo").addEventListener("click", async () => {
    await saveBook(DEMO_BOOK);
    await renderLibrary();
    openBook(DEMO_BOOK.book_id);
  });

  $("btn-backup-progress").addEventListener("click", exportProgressBackup);
  $("btn-restore-progress").addEventListener("click", () => $("file-restore-progress").click());
  $("file-restore-progress").addEventListener("change", (e) => {
    const f = e.target.files?.[0];
    if (f) restoreProgressBackup(f);
    e.target.value = "";
  });

  // Reader navigation
  $("btn-back-library").addEventListener("click", async () => {
    hideNotePopover();
    $("reader-view").classList.remove("active");
    $("library-view").classList.add("active");
    await renderLibrary();
  });

  $("btn-open-toc").addEventListener("click", () => openDrawer("drawer-toc"));
  $("btn-open-glossary").addEventListener("click", () => openDrawer("drawer-glossary"));
  $("btn-open-settings").addEventListener("click", () => openDrawer("sheet-settings"));

  document.querySelectorAll("[data-close]").forEach((el) => {
    el.addEventListener("click", () => closeDrawer(el.dataset.close));
  });

  $("btn-prev-chapter").addEventListener("click", () => {
    if (currentChapterIdx > 0) renderChapter(currentChapterIdx - 1, 0);
  });
  $("btn-next-chapter").addEventListener("click", () => {
    if (currentBook && currentChapterIdx < currentBook.chapters.length - 1) {
      renderChapter(currentChapterIdx + 1, 0);
    }
  });

  // Mode switcher
  document.querySelectorAll("#mode-pills .pill").forEach((btn) => {
    btn.addEventListener("click", async () => {
      prefs.mode = btn.dataset.mode;
      await persistPrefs();
      if (currentBook) {
        const scroller = $("reader-scroll");
        const maxScroll = Math.max(1, scroller.scrollHeight - scroller.clientHeight);
        const ratio = scroller.scrollTop / maxScroll;
        renderChapter(currentChapterIdx, ratio);
      }
    });
  });

  // Reader article interactions
  $("reader-article").addEventListener("click", handleArticleClick);
  $("reader-scroll").addEventListener("scroll", updateScrollBar, { passive: true });
  $("note-pop-close").addEventListener("click", hideNotePopover);
  $("btn-collapse-all").addEventListener("click", () => {
    document.querySelectorAll(".unit-wrap.expanded").forEach((el) => el.classList.remove("expanded"));
    expandedUnits.clear();
    updateCollapseFab();
  });

  // Glossary search
  $("glossary-search").addEventListener("input", (e) => renderGlossary(e.target.value));

  // Settings events
  document.querySelectorAll("#theme-picker .seg-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      prefs.theme = btn.dataset.theme;
      persistPrefs();
    });
  });
  document.querySelectorAll("#font-picker .seg-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      prefs.font = btn.dataset.font;
      persistPrefs();
    });
  });
  $("range-fontsize").addEventListener("input", (e) => {
    prefs.fontSize = Number(e.target.value);
    persistPrefs();
  });
  $("range-lineheight").addEventListener("input", (e) => {
    prefs.lineHeight = Number(e.target.value);
    persistPrefs();
  });
  $("range-maxwidth").addEventListener("input", (e) => {
    prefs.maxWidth = Number(e.target.value);
    persistPrefs();
  });
  $("toggle-single-focus").addEventListener("change", (e) => {
    prefs.singleFocus = e.target.checked;
    persistPrefs();
  });
  $("toggle-show-notes").addEventListener("change", (e) => {
    prefs.showNotes = e.target.checked;
    persistPrefs();
  });
  $("toggle-unit-dot").addEventListener("change", (e) => {
    prefs.unitDot = e.target.checked;
    persistPrefs();
  });

  await renderLibrary();
}

init();
