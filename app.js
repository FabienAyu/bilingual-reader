import {
  saveBook,
  listBooks,
  getBook,
  deleteBook,
  getProgress,
  listAllProgress,
  saveProgress,
  getSettings,
  saveSettings,
  saveHighlight,
  deleteHighlight,
  listHighlights
} from "./db.js";

const DEFAULT_PREFS = {
  theme: "sepia",
  font: "serif",
  fontSize: 19,
  lineHeight: 1.85,
  maxWidth: 740,
  mode: "tap-zh",      // tap-zh | interlinear | tap-en | split
  layout: "paginated", // paginated (Apple Books horizontal slide) | scroll
  pageAnim: "slide",   // slide | none
  singleFocus: true,
  showNotes: true,
  unitDot: false
};

const NOTE_LABELS = {
  term: "术语 / 专词",
  culture: "史论 / 文化背景",
  note: "译注 / 边注",
  concept: "概念辨析"
};

const THEME_COLORS = {
  sepia: "#f7f2e8",
  light: "#ffffff",
  dark: "#14161a",
  cyber: "#0a0d11"
};

const COL_GAP = 48;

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
      title_en: "Tap, Swipe & Save",
      title_zh: "点句显英 · 横向翻页 · 句子摘录",
      word_count_en: 82,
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
              en: "Inside the revealed box, tap the star button to save any favorite bilingual sentence into your Excerpt Notebook.",
              zh: "在展开的英文卡片右下角，点击「☆ 收藏」就能把这组中英佳句存入摘录本，还可以随时写想法或导出 Markdown。",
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
              en: "Swipe left or right, tap the screen edges, or press arrow keys to turn pages just like Apple Books.",
              zh: "左右滑动、轻点屏幕左右边缘或按键盘方向键即可横向翻页；也可在顶部一键切回上下滚动。",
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
let bookHighlightsMap = new Map(); // unit_id -> highlight record
let scrollSaveTimer = null;
let memoTarget = null;
let searchScope = "all"; // all | chapter
let searchDebounceTimer = null;

// Horizontal pagination state
let currentPage = 0;
let totalPages = 1;
let pageStride = 0;
let colWidth = 0;
let touchStartX = 0;
let touchStartY = 0;
let isSwiping = false;
let swipeDeltaX = 0;

// Lightbox zoom/pan state
let lbBlock = null;
let lbIdx = 0;
let lbZoom = 1;
let lbPanX = 0;
let lbPanY = 0;
let lbDragging = false;
let lbDragStartX = 0;
let lbDragStartY = 0;
let lbOriginX = 0;
let lbOriginY = 0;
let figRelayoutTimer = null;

const $ = (id) => document.getElementById(id);

function isPaginatedActive() {
  return prefs.layout === "paginated" && prefs.mode !== "split";
}

function showToast(msg, duration = 2200) {
  const el = $("toast");
  el.textContent = msg;
  el.classList.remove("hidden");
  clearTimeout(el._t);
  el._t = setTimeout(() => el.classList.add("hidden"), duration);
}

function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function renderInlineItalics(text) {
  return escapeHtml(text).replace(/\*([^*]+)\*/g, "<em>$1</em>");
}

function renderZhWithNotes(zh, notes = [], unitId) {
  if (!notes || notes.length === 0) return renderInlineItalics(zh);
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

  const paginated = isPaginatedActive();
  const effectiveAnim = prefs.pageAnim === "none" ? "none" : "slide";
  $("reader-view").classList.toggle("layout-paginated", paginated);
  $("reader-view").dataset.pageAnim = effectiveAnim;
  $("paged-footer").classList.toggle("hidden", !paginated);
  $("tap-zone-prev").classList.toggle("hidden", !paginated);
  $("tap-zone-next").classList.toggle("hidden", !paginated);
  $("btn-toggle-layout").textContent = prefs.layout === "paginated" ? "翻页" : "滚动";

  document.querySelectorAll("#theme-picker .seg-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.theme === prefs.theme);
  });
  document.querySelectorAll("#font-picker .seg-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.font === prefs.font);
  });
  document.querySelectorAll("#layout-picker .seg-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.layout === prefs.layout);
  });
  document.querySelectorAll("#anim-picker .seg-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.anim === effectiveAnim);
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

async function persistPrefs(relayout = false) {
  const prevRatio = getCurrentReadRatio();
  applyPrefs();
  await saveSettings(prefs);
  if (relayout && currentBook && $("reader-view").classList.contains("active")) {
    if (isPaginatedActive()) {
      requestAnimationFrame(() => recalcPagination(prevRatio));
    } else {
      resetArticleTransform();
      requestAnimationFrame(() => restoreScrollByRatio(prevRatio));
    }
  }
}

function getCurrentReadRatio() {
  if (isPaginatedActive()) {
    return totalPages > 1 ? currentPage / (totalPages - 1) : 0;
  }
  const scroller = $("reader-scroll");
  const maxScroll = Math.max(1, scroller.scrollHeight - scroller.clientHeight);
  return Math.min(1, Math.max(0, scroller.scrollTop / maxScroll));
}

function restoreScrollByRatio(ratio) {
  const scroller = $("reader-scroll");
  const maxScroll = Math.max(1, scroller.scrollHeight - scroller.clientHeight);
  scroller.scrollTop = Math.round(maxScroll * Math.min(1, Math.max(0, ratio)));
  updateProgressUI(ratio);
}

function resetArticleTransform() {
  const article = $("reader-article");
  article.style.columnWidth = "";
  article.style.columnGap = "";
  article.style.transform = "";
}

// ============ PAGINATION ENGINE (Apple Books Horizontal Slide) ============
function recalcPagination(targetRatio = null, anchorUnitId = null) {
  if (!isPaginatedActive()) {
    resetArticleTransform();
    return;
  }
  const vp = $("paged-viewport");
  const article = $("reader-article");
  const w = vp.clientWidth;
  if (w < 100) return;

  colWidth = w;
  pageStride = colWidth + COL_GAP;
  article.style.columnWidth = `${colWidth}px`;
  article.style.columnGap = `${COL_GAP}px`;

  // Temporarily remove transform to measure true scrollWidth cleanly
  const prevTransition = article.style.transition;
  article.style.transition = "none";
  article.style.transform = "translate3d(0,0,0)";

  // Force reflow
  const sw = article.scrollWidth;
  totalPages = Math.max(1, Math.round((sw + COL_GAP) / pageStride));

  let nextPage = currentPage;
  if (anchorUnitId) {
    const el = article.querySelector(`.unit-wrap[data-unit-id="${anchorUnitId}"]`);
    if (el) {
      const vpRect = vp.getBoundingClientRect();
      const elRect = el.getBoundingClientRect();
      const relLeft = elRect.left - vpRect.left;
      nextPage = Math.max(0, Math.min(totalPages - 1, Math.floor((relLeft + 4) / pageStride)));
    }
  } else if (targetRatio !== null) {
    nextPage = Math.round(Math.min(1, Math.max(0, targetRatio)) * (totalPages - 1));
  }

  currentPage = Math.max(0, Math.min(totalPages - 1, nextPage));
  article.style.transform = `translate3d(${-currentPage * pageStride}px, 0, 0)`;

  // Restore transition on next frame
  requestAnimationFrame(() => {
    article.style.transition = prevTransition || "";
  });

  updatePaginationUI();
}

function goToPage(pageIdx, animate = true) {
  if (!isPaginatedActive()) return;
  if (pageIdx < 0) {
    if (currentChapterIdx > 0) {
      renderChapter(currentChapterIdx - 1, 1);
      showToast("已翻回上一章");
    } else {
      showToast("已是第一页");
    }
    return;
  }
  if (pageIdx >= totalPages) {
    if (currentBook && currentChapterIdx < currentBook.chapters.length - 1) {
      renderChapter(currentChapterIdx + 1, 0);
      showToast("已进入下一章");
    } else {
      showToast("已是本章末页");
    }
    return;
  }

  currentPage = pageIdx;
  const article = $("reader-article");
  if (!animate || prefs.pageAnim === "none") article.classList.add("dragging");
  article.style.transform = `translate3d(${-currentPage * pageStride}px, 0, 0)`;
  if (!animate || prefs.pageAnim === "none") {
    requestAnimationFrame(() => article.classList.remove("dragging"));
  }
  updatePaginationUI();
}

function updatePaginationUI() {
  const ratio = totalPages > 1 ? currentPage / (totalPages - 1) : 1;
  $("page-indicator").textContent = `第 ${currentPage + 1} / ${totalPages} 页 · ${Math.round(ratio * 100)}%`;
  const scrubber = $("page-scrubber");
  scrubber.max = String(Math.max(0, totalPages - 1));
  scrubber.value = String(currentPage);
  updateProgressUI(ratio);
  scheduleSaveProgress(ratio);
}

function updateProgressUI(ratio) {
  $("reading-progress-fill").style.width = `${(Math.min(1, Math.max(0, ratio)) * 100).toFixed(1)}%`;
}

function scheduleSaveProgress(ratio) {
  if (!currentBook) return;
  clearTimeout(scrollSaveTimer);
  scrollSaveTimer = setTimeout(() => {
    const ch = currentBook.chapters[currentChapterIdx];
    if (ch) {
      saveProgress(currentBook.book_id, {
        chapter_id: ch.id,
        scroll_ratio: Number(Math.min(1, Math.max(0, ratio)).toFixed(4))
      });
    }
  }, 300);
}

// ============ LIBRARY ============
async function renderLibrary() {
  const books = await listBooks();
  const progs = await listAllProgress();
  const allHighlights = await listHighlights();
  const progMap = new Map(progs.map((p) => [p.book_id, p]));
  const hlCountMap = new Map();
  for (const h of allHighlights) {
    hlCountMap.set(h.book_id, (hlCountMap.get(h.book_id) || 0) + 1);
  }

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
    const hlCnt = hlCountMap.get(bk.book_id) || 0;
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
        ${hlCnt > 0 ? `<span>· ★ ${hlCnt} 摘录</span>` : ""}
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

// ============ HIGHLIGHTS / SAVED SENTENCES ============
async function refreshBookHighlights() {
  bookHighlightsMap.clear();
  if (!currentBook) return;
  const list = await listHighlights(currentBook.book_id);
  for (const h of list) {
    bookHighlightsMap.set(h.unit_id, h);
  }
  const badge = $("highlights-badge");
  badge.textContent = String(list.length);
  badge.classList.toggle("hidden", list.length === 0);
  renderHighlightsDrawer($("highlights-search").value);
}

function renderHighlightsDrawer(query = "") {
  const container = $("highlights-list");
  const q = query.trim().toLowerCase();
  const list = Array.from(bookHighlightsMap.values()).filter((h) => {
    if (!q) return true;
    return (
      (h.zh || "").toLowerCase().includes(q) ||
      (h.en || "").toLowerCase().includes(q) ||
      (h.memo || "").toLowerCase().includes(q)
    );
  });

  if (list.length === 0) {
    container.innerHTML = `<p class="muted" style="padding:1.2rem 0;text-align:center;">还没有收藏的句子。<br/><br/>轻点正文任意句子展开英文后，点右下角「☆ 收藏」即可存入摘录本。</p>`;
    return;
  }

  container.innerHTML = "";
  for (const h of list) {
    const card = document.createElement("div");
    card.className = "excerpt-card";
    card.innerHTML = `
      <div class="excerpt-meta">
        <span>${escapeHtml(h.chapter_title || h.chapter_id)}</span>
        <span>${escapeHtml((h.created_at || "").slice(0, 10))}</span>
      </div>
      <p class="excerpt-zh">${renderInlineItalics(h.zh)}</p>
      <p class="excerpt-en">${renderInlineItalics(h.en)}</p>
      ${h.memo ? `<div class="excerpt-memo">✎ ${escapeHtml(h.memo)}</div>` : ""}
      <div class="excerpt-actions">
        <button class="unit-act-btn btn-jump">定位原文</button>
        <button class="unit-act-btn btn-edit-memo">✎ 想法</button>
        <button class="unit-act-btn btn-copy-hl">复制</button>
        <button class="unit-act-btn btn-del-hl">删除</button>
      </div>
    `;
    const jumpFn = () => jumpToSavedUnit(h.chapter_id, h.unit_id);
    card.querySelector(".excerpt-zh").addEventListener("click", jumpFn);
    card.querySelector(".excerpt-en").addEventListener("click", jumpFn);
    card.querySelector(".btn-jump").addEventListener("click", jumpFn);
    card.querySelector(".btn-edit-memo").addEventListener("click", () => openMemoModal(h.unit_id, h.chapter_id));
    card.querySelector(".btn-copy-hl").addEventListener("click", () => copyBilingualText(h.zh, h.en));
    card.querySelector(".btn-del-hl").addEventListener("click", async () => {
      await deleteHighlight(currentBook.book_id, h.unit_id);
      await refreshBookHighlights();
      syncUnitSavedDOM(h.unit_id);
      showToast("已移出摘录本");
    });
    container.appendChild(card);
  }
}

async function toggleSaveUnit(unitId) {
  if (!currentBook) return;
  const existing = bookHighlightsMap.get(unitId);
  if (existing) {
    await deleteHighlight(currentBook.book_id, unitId);
    await refreshBookHighlights();
    syncUnitSavedDOM(unitId);
    showToast("已取消收藏");
    return;
  }
  const found = findUnitInfo(unitId);
  if (!found) return;
  await saveHighlight({
    book_id: currentBook.book_id,
    book_title: currentBook.metadata?.title_zh || currentBook.book_id,
    chapter_id: found.chapter.id,
    chapter_title: found.chapter.title_zh || found.chapter.title_en,
    block_id: found.block.id,
    unit_id: unitId,
    zh: found.unit.zh,
    en: found.unit.en,
    memo: ""
  });
  await refreshBookHighlights();
  syncUnitSavedDOM(unitId);
  showToast("已收藏到双语摘录本 ★");
}

function syncUnitSavedDOM(unitId) {
  const isSaved = bookHighlightsMap.has(unitId);
  const wrap = document.querySelector(`.unit-wrap[data-unit-id="${unitId}"]`);
  if (wrap) {
    wrap.classList.toggle("saved", isSaved);
    const btn = wrap.querySelector(".btn-save-unit");
    if (btn) {
      btn.textContent = isSaved ? "★ 已收藏" : "☆ 收藏";
      btn.classList.toggle("is-saved", isSaved);
    }
  }
  document.querySelectorAll(`.split-unit[data-unit-id="${unitId}"]`).forEach((el) => {
    el.classList.toggle("saved", isSaved);
  });
  if (activeUnitId === unitId) {
    $("btn-split-save").textContent = isSaved ? "★ 已收藏" : "☆ 收藏该句";
  }
}

function openMemoModal(unitId, chapterId = null) {
  const existing = bookHighlightsMap.get(unitId);
  let zh = existing?.zh;
  let en = existing?.en;
  let metaInfo = null;
  if (!zh) {
    metaInfo = findUnitInfo(unitId, chapterId);
    if (!metaInfo) return;
    zh = metaInfo.unit.zh;
    en = metaInfo.unit.en;
  }
  memoTarget = { unitId, chapterId, existing, metaInfo };
  $("memo-preview").innerHTML = `
    <div>${renderInlineItalics(zh)}</div>
    <div class="en-line">${renderInlineItalics(en)}</div>
  `;
  $("memo-input").value = existing?.memo || "";
  $("memo-modal").classList.remove("hidden");
  setTimeout(() => $("memo-input").focus(), 40);
}

function closeMemoModal() {
  $("memo-modal").classList.add("hidden");
  memoTarget = null;
}

async function saveMemoFromModal() {
  if (!memoTarget || !currentBook) return;
  const memo = $("memo-input").value.trim();
  const { unitId, existing, metaInfo } = memoTarget;
  const info = metaInfo || findUnitInfo(unitId, existing?.chapter_id);
  await saveHighlight({
    book_id: currentBook.book_id,
    book_title: currentBook.metadata?.title_zh || currentBook.book_id,
    chapter_id: existing?.chapter_id || info.chapter.id,
    chapter_title: existing?.chapter_title || info.chapter.title_zh || info.chapter.title_en,
    block_id: existing?.block_id || info.block.id,
    unit_id: unitId,
    zh: existing?.zh || info.unit.zh,
    en: existing?.en || info.unit.en,
    memo,
    created_at: existing?.created_at
  });
  await refreshBookHighlights();
  syncUnitSavedDOM(unitId);
  closeMemoModal();
  showToast("摘录与想法已保存");
}

function exportHighlightsMarkdown() {
  const list = Array.from(bookHighlightsMap.values());
  if (list.length === 0) {
    showToast("当前书本暂无摘录可导出");
    return;
  }
  const title = currentBook?.metadata?.title_zh || currentBook?.book_id || "双语摘录";
  const lines = [`# 《${title}》双语摘录本\n`, `> 导出自 BilingualStudio · 共 ${list.length} 条\n`];
  for (const h of list) {
    lines.push(`### ${h.chapter_title || h.chapter_id}`);
    lines.push(`- **中**：${h.zh}`);
    lines.push(`- **英**：${h.en}`);
    if (h.memo) lines.push(`- **想法**：${h.memo}`);
    lines.push("");
  }
  const blob = new Blob([lines.join("\n")], { type: "text/markdown;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `${currentBook.book_id}-excerpts-${new Date().toISOString().slice(0, 10)}.md`;
  a.click();
  URL.revokeObjectURL(a.href);
  showToast("已导出 Markdown 摘录本");
}

async function copyBilingualText(zh, en) {
  const cleanZh = zh.replace(/\*/g, "");
  const cleanEn = en.replace(/\*/g, "");
  const txt = `${cleanZh}\n${cleanEn}`;
  try {
    await navigator.clipboard.writeText(txt);
    showToast("已复制中英双语");
  } catch {
    showToast("复制受限，请长按文本复制");
  }
}

function jumpToUnit(chapterId, unitId, closeDrawerId = null) {
  if (closeDrawerId) closeDrawer(closeDrawerId);
  const targetChIdx = currentBook.chapters.findIndex((c) => c.id === chapterId);
  if (targetChIdx < 0) return;

  const focusUnit = () => {
    const el =
      document.querySelector(`.unit-wrap[data-unit-id="${unitId}"]`) ||
      document.querySelector(`.split-unit[data-unit-id="${unitId}"]`);
    if (!el) return;
    if (el.classList.contains("unit-wrap") && (prefs.mode === "tap-zh" || prefs.mode === "tap-en")) {
      if (prefs.singleFocus) {
        document.querySelectorAll(".unit-wrap.expanded").forEach((x) => x.classList.remove("expanded"));
        expandedUnits.clear();
      }
      el.classList.add("expanded");
      expandedUnits.add(unitId);
      updateCollapseFab();
    }
    if (isPaginatedActive()) {
      requestAnimationFrame(() => {
        recalcPagination(null, unitId);
        el.classList.add("jump-flash");
        setTimeout(() => el.classList.remove("jump-flash"), 1400);
      });
    } else {
      el.scrollIntoView({ behavior: "smooth", block: "center" });
      el.classList.add("jump-flash");
      setTimeout(() => el.classList.remove("jump-flash"), 1400);
    }
  };

  if (targetChIdx !== currentChapterIdx) {
    renderChapter(targetChIdx, 0, focusUnit);
  } else {
    focusUnit();
  }
}

function jumpToSavedUnit(chapterId, unitId) {
  jumpToUnit(chapterId, unitId, "drawer-highlights");
}

// ============ FULL-TEXT BILINGUAL SEARCH ============
function highlightMatchHtml(rawText, query) {
  const clean = String(rawText || "").replace(/\*/g, "");
  if (!query) return escapeHtml(clean);
  const lower = clean.toLowerCase();
  const qLower = query.toLowerCase();
  const parts = [];
  let cursor = 0;
  while (cursor < clean.length) {
    const idx = lower.indexOf(qLower, cursor);
    if (idx === -1) {
      parts.push(escapeHtml(clean.slice(cursor)));
      break;
    }
    if (idx > cursor) parts.push(escapeHtml(clean.slice(cursor, idx)));
    parts.push(`<mark class="search-hl">${escapeHtml(clean.slice(idx, idx + query.length))}</mark>`);
    cursor = idx + query.length;
  }
  return parts.join("");
}

function runBookSearch() {
  const container = $("book-search-results");
  const metaEl = $("book-search-meta");
  const query = ($("book-search-input").value || "").trim();
  const includeNotes = $("search-include-notes").checked;

  if (!currentBook) return;
  if (!query) {
    metaEl.textContent = "支持搜中文译文、英文原词或点击注释";
    container.innerHTML = `<p class="muted" style="padding:1.2rem 0;text-align:center;">输入关键词即可毫秒检索全书，点击结果直接跳转定位到对应页码。</p>`;
    return;
  }

  const qLower = query.toLowerCase();
  const chaptersToScan =
    searchScope === "chapter"
      ? [currentBook.chapters[currentChapterIdx]].filter(Boolean)
      : currentBook.chapters || [];

  const hits = [];
  const matchedChapters = new Set();

  for (const ch of chaptersToScan) {
    for (const blk of ch.blocks || []) {
      for (const u of blk.units || []) {
        const zhPlain = (u.zh || "").replace(/\*/g, "");
        const enPlain = (u.en || "").replace(/\*/g, "");
        const hitZh = zhPlain.toLowerCase().includes(qLower);
        const hitEn = enPlain.toLowerCase().includes(qLower);
        let matchedNote = null;
        if (includeNotes && Array.isArray(u.notes)) {
          for (const n of u.notes) {
            if (
              (n.text || "").toLowerCase().includes(qLower) ||
              (n.anchor || "").toLowerCase().includes(qLower)
            ) {
              matchedNote = n;
              break;
            }
          }
        }
        if (hitZh || hitEn || matchedNote) {
          matchedChapters.add(ch.id);
          const tags = [];
          if (hitZh) tags.push("中文");
          if (hitEn) tags.push("英文");
          if (matchedNote) tags.push("注释");
          hits.push({
            chapter_id: ch.id,
            chapter_title: ch.title_zh || ch.title_en || ch.id,
            unit_id: u.id,
            zh: zhPlain,
            en: enPlain,
            matchedNote,
            tagText: tags.join(" + ")
          });
        }
      }
    }
  }

  if (hits.length === 0) {
    metaEl.textContent = `未找到包含“${query}”的结果`;
    container.innerHTML = `<p class="muted" style="padding:1.5rem 0;text-align:center;">换个关键词试试，或切换为「全书」范围。</p>`;
    return;
  }

  const MAX_RENDER = 120;
  const shown = hits.slice(0, MAX_RENDER);
  metaEl.textContent =
    hits.length > MAX_RENDER
      ? `共找到 ${hits.length} 处（跨 ${matchedChapters.size} 章），当前显示前 ${MAX_RENDER} 处`
      : `共找到 ${hits.length} 处（跨 ${matchedChapters.size} 章）`;

  container.innerHTML = "";
  const frag = document.createDocumentFragment();
  for (const h of shown) {
    const card = document.createElement("div");
    card.className = "search-card";
    card.innerHTML = `
      <div class="search-card-head">
        <span>${escapeHtml(h.chapter_title)}</span>
        <span class="search-hit-tag">${escapeHtml(h.tagText)}</span>
      </div>
      <p class="search-zh">${highlightMatchHtml(h.zh, query)}</p>
      <p class="search-en">${highlightMatchHtml(h.en, query)}</p>
      ${h.matchedNote ? `<div class="search-note-hit">注 · ${highlightMatchHtml(h.matchedNote.anchor || "", query)}：${highlightMatchHtml(h.matchedNote.text || "", query)}</div>` : ""}
    `;
    card.addEventListener("click", () => jumpToUnit(h.chapter_id, h.unit_id, "drawer-search"));
    frag.appendChild(card);
  }
  container.appendChild(frag);
}

// ============ READER ============
async function openBook(bookId) {
  const bk = await getBook(bookId);
  if (!bk || !bk.chapters || bk.chapters.length === 0) {
    showToast("书本数据为空或已损坏");
    return;
  }
  currentBook = bk;
  await refreshBookHighlights();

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
  applyPrefs();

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

function renderFigureBlockHtml(blk, captionHtml, isSplit = false) {
  const imgs = Array.isArray(blk.images) ? blk.images : [];
  if (imgs.length === 0) {
    return `<div class="block block-figure" data-block-id="${blk.id}">${captionHtml}</div>`;
  }
  const active = imgs[0];
  const figLabel = blk.fig_label ? `图 ${escapeHtml(blk.fig_label)}` : "插图";
  const tabsHtml =
    imgs.length > 1
      ? `<div class="figure-tabs">${imgs
          .map(
            (im, idx) =>
              `<button type="button" class="fig-tab-btn${idx === 0 ? " active" : ""}${im.kind === "hd" ? " kind-hd" : ""}" data-block-id="${blk.id}" data-img-idx="${idx}">${escapeHtml(im.label || (im.kind === "hd" ? "高清实景" : `图 ${idx + 1}`))}</button>`
          )
          .join("")}</div>`
      : "";
  const navHtml =
    imgs.length > 1
      ? `<button type="button" class="fig-nav-btn prev" data-block-id="${blk.id}" data-dir="-1" aria-label="上一张">‹</button>
         <button type="button" class="fig-nav-btn next" data-block-id="${blk.id}" data-dir="1" aria-label="下一张">›</button>`
      : "";
  const creditHtml = active.credit
    ? `<div class="figure-credit" data-role="fig-credit">${escapeHtml(active.credit)}</div>`
    : `<div class="figure-credit hidden" data-role="fig-credit"></div>`;

  return `
    <figure class="block block-figure${isSplit ? " split-block" : ""}" data-block-id="${blk.id}" data-active-idx="0">
      <div class="figure-head">
        <span class="figure-num-badge">${figLabel}</span>
        ${tabsHtml}
      </div>
      <div class="fig-img-stage" data-block-id="${blk.id}">
        ${navHtml}
        <img class="fig-img" src="${escapeHtml(active.src)}" alt="${escapeHtml(active.alt || figLabel)}" loading="lazy" />
        <span class="fig-zoom-hint">点击放大细节</span>
      </div>
      <figcaption class="figure-caption${isSplit ? " figure-split-caption" : ""}">${captionHtml}</figcaption>
      ${creditHtml}
    </figure>
  `;
}

function findBlockById(blockId) {
  if (!currentBook) return null;
  const ch = currentBook.chapters[currentChapterIdx];
  if (!ch) return null;
  return (ch.blocks || []).find((b) => b.id === blockId) || null;
}

function switchFigureImage(blockId, targetIdx) {
  const blk = findBlockById(blockId);
  if (!blk || !Array.isArray(blk.images) || blk.images.length === 0) return;
  const len = blk.images.length;
  const idx = ((targetIdx % len) + len) % len;
  const im = blk.images[idx];

  const card = document.querySelector(`.block-figure[data-block-id="${blockId}"]`);
  if (!card) return;
  card.dataset.activeIdx = String(idx);
  const imgEl = card.querySelector(".fig-img");
  if (imgEl) {
    imgEl.src = im.src || "";
    imgEl.alt = im.alt || im.label || "";
  }
  const creditEl = card.querySelector('[data-role="fig-credit"]');
  if (creditEl) {
    creditEl.textContent = im.credit || "";
    creditEl.classList.toggle("hidden", !im.credit);
  }
  card.querySelectorAll(".fig-tab-btn").forEach((b, i) => {
    b.classList.toggle("active", i === idx);
  });
}

function applyLightboxTransform() {
  const img = $("lb-img");
  img.style.transform = `translate3d(${lbPanX}px, ${lbPanY}px, 0) scale(${lbZoom})`;
  $("lb-zoom-val").textContent = `${Math.round(lbZoom * 100)}%`;
}

function resetLightboxTransform() {
  lbZoom = 1;
  lbPanX = 0;
  lbPanY = 0;
  applyLightboxTransform();
}

function setLightboxZoom(nextZoom) {
  lbZoom = Math.max(0.75, Math.min(4.5, nextZoom));
  if (lbZoom <= 1.01) {
    lbPanX = 0;
    lbPanY = 0;
  }
  applyLightboxTransform();
}

function renderLightboxImage() {
  if (!lbBlock || !Array.isArray(lbBlock.images) || lbBlock.images.length === 0) return;
  const imgs = lbBlock.images;
  lbIdx = ((lbIdx % imgs.length) + imgs.length) % imgs.length;
  const im = imgs[lbIdx];

  const badge = $("lb-kind-badge");
  const isHd = im.kind === "hd";
  badge.textContent = isHd ? "高清增补" : "原书图纸";
  badge.className = `lb-badge${isHd ? " kind-hd" : ""}`;
  $("lb-label").textContent = im.label || (lbBlock.fig_label ? `图 ${lbBlock.fig_label}` : "");
  $("lb-counter").textContent = imgs.length > 1 ? `${lbIdx + 1} / ${imgs.length}` : "";

  $("lb-img").src = im.src || "";
  $("lb-img").alt = im.alt || "";
  $("lb-prev").classList.toggle("hidden", imgs.length <= 1);
  $("lb-next").classList.toggle("hidden", imgs.length <= 1);

  const tabs = $("lb-tabs");
  if (imgs.length > 1) {
    tabs.classList.remove("hidden");
    tabs.innerHTML = imgs
      .map(
        (x, i) =>
          `<button type="button" class="lb-tab-btn${i === lbIdx ? " active" : ""}" data-lb-idx="${i}">${escapeHtml(x.label || (x.kind === "hd" ? "高清实景" : `图 ${i + 1}`))}</button>`
      )
      .join("");
  } else {
    tabs.classList.add("hidden");
    tabs.innerHTML = "";
  }

  const zhCap = (lbBlock.units || []).map((u) => (u.zh || "").replace(/\*/g, "")).join(" ");
  const enCap = (lbBlock.units || []).map((u) => (u.en || "").replace(/\*/g, "")).join(" ");
  $("lb-caption-zh").textContent = zhCap;
  $("lb-caption-en").textContent = enCap;
  $("lb-credit").textContent = im.credit || "";

  resetLightboxTransform();
}

function openLightbox(blockId, startIdx = 0) {
  const blk = findBlockById(blockId);
  if (!blk || !Array.isArray(blk.images) || blk.images.length === 0) return;
  lbBlock = blk;
  lbIdx = startIdx;
  renderLightboxImage();
  $("lightbox-modal").classList.remove("hidden");
}

function closeLightbox() {
  $("lightbox-modal").classList.add("hidden");
  lbBlock = null;
}

function renderChapter(idx, restoreRatio = 0, onAfterRender = null) {
  currentChapterIdx = idx;
  expandedUnits.clear();
  activeUnitId = null;
  hideNotePopover();
  $("split-action-bar").classList.add("hidden");
  updateCollapseFab();

  const ch = currentBook.chapters[idx];
  const partsMap = new Map((currentBook.parts || []).map((p) => [p.id, p]));
  const part = ch.part_id ? partsMap.get(ch.part_id) : null;

  $("topbar-chapter-label").textContent = `${ch.title_zh || ch.title_en} (${idx + 1}/${currentBook.chapters.length})`;
  $("chapter-nav-info").textContent = `${idx + 1} / ${currentBook.chapters.length}`;
  $("btn-prev-chapter").disabled = idx === 0;
  $("btn-next-chapter").disabled = idx === currentBook.chapters.length - 1;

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
        .map((u) => {
          const savedCls = bookHighlightsMap.has(u.id) ? " saved" : "";
          return `<span class="split-unit zh-text${savedCls}" data-unit-id="${u.id}">${renderZhWithNotes(u.zh, u.notes, u.id)}</span>`;
        })
        .join(" ");
      const enCol = units
        .map((u) => {
          const savedCls = bookHighlightsMap.has(u.id) ? " saved" : "";
          return `<span class="split-unit en-text${savedCls}" data-unit-id="${u.id}">${renderInlineItalics(u.en)}</span>`;
        })
        .join(" ");
      if (btype === "figure") {
        const splitCap = `<div class="split-col-zh">${zhCol}</div><div class="split-col-en">${enCol}</div>`;
        partsHtml.push(renderFigureBlockHtml(blk, splitCap, true));
      } else {
        partsHtml.push(`
        <div class="block block-${btype} split-block" data-block-id="${blk.id}">
          <div class="split-col-zh">${zhCol}</div>
          <div class="split-col-en">${enCol}</div>
        </div>
      `);
      }
    } else {
      const isEnPrimary = prefs.mode === "tap-en";
      const unitsHtml = units
        .map((u, uIdx) => {
          const isSaved = bookHighlightsMap.has(u.id);
          const primaryHtml = isEnPrimary
            ? `<span class="unit-primary en-text">${renderInlineItalics(u.en)}</span>`
            : `<span class="unit-primary zh-text">${renderZhWithNotes(u.zh, u.notes, u.id)}</span>`;
          const secondaryBody = isEnPrimary
            ? `<span class="unit-reveal-body zh-text">${renderZhWithNotes(u.zh, u.notes, u.id)}</span>`
            : `<span class="unit-reveal-body en-text">${renderInlineItalics(u.en)}</span>`;
          const actionsHtml = `
            <span class="unit-actions">
              <button class="unit-act-btn btn-save-unit${isSaved ? " is-saved" : ""}" data-action="save" data-unit-id="${u.id}">${isSaved ? "★ 已收藏" : "☆ 收藏"}</button>
              <button class="unit-act-btn" data-action="memo" data-unit-id="${u.id}">✎ 想法</button>
              <button class="unit-act-btn" data-action="copy" data-unit-id="${u.id}">复制</button>
            </span>`;
          const revealHtml = `<span class="unit-reveal">${secondaryBody}${actionsHtml}</span>`;
          const dot = uIdx < units.length - 1 ? `<span class="unit-dot">·</span>` : "";
          const sep = isEnPrimary && uIdx < units.length - 1 ? " " : "";
          return `<span class="unit-wrap${isSaved ? " saved" : ""}" data-unit-id="${u.id}">${primaryHtml}${dot}${revealHtml}</span>${sep}`;
        })
        .join("");

      if (btype === "figure") {
        partsHtml.push(renderFigureBlockHtml(blk, unitsHtml, false));
      } else {
        partsHtml.push(`<div class="block block-${btype}" data-block-id="${blk.id}">${unitsHtml}</div>`);
      }
    }
  }

  article.innerHTML = partsHtml.join("");
  applyPrefs();

  // Recalculate horizontal pagination whenever figure images finish loading
  article.querySelectorAll(".fig-img").forEach((imgEl) => {
    imgEl.addEventListener("load", () => {
      if (!isPaginatedActive()) return;
      clearTimeout(figRelayoutTimer);
      figRelayoutTimer = setTimeout(() => recalcPagination(getCurrentReadRatio()), 90);
    });
  });

  requestAnimationFrame(() => {
    if (isPaginatedActive()) {
      recalcPagination(restoreRatio);
    } else {
      resetArticleTransform();
      restoreScrollByRatio(restoreRatio);
    }
    if (onAfterRender) onAfterRender();
  });
}

function findUnitInfo(unitId, preferredChapterId = null) {
  if (!currentBook) return null;
  const chapters = preferredChapterId
    ? [currentBook.chapters.find((c) => c.id === preferredChapterId), ...currentBook.chapters].filter(Boolean)
    : [currentBook.chapters[currentChapterIdx], ...currentBook.chapters].filter(Boolean);
  for (const ch of chapters) {
    for (const blk of ch.blocks || []) {
      for (const u of blk.units || []) {
        if (u.id === unitId) return { chapter: ch, block: blk, unit: u };
      }
    }
  }
  return null;
}

function handleArticleClick(e) {
  // 0. Architecture figure tabs, prev/next nav, and lightbox open
  const figTab = e.target.closest(".fig-tab-btn");
  if (figTab) {
    e.stopPropagation();
    switchFigureImage(figTab.dataset.blockId, Number(figTab.dataset.imgIdx || 0));
    return;
  }
  const figNav = e.target.closest(".fig-nav-btn");
  if (figNav) {
    e.stopPropagation();
    const card = figNav.closest(".block-figure");
    const cur = Number(card?.dataset.activeIdx || 0);
    switchFigureImage(figNav.dataset.blockId, cur + Number(figNav.dataset.dir || 1));
    return;
  }
  const figStage = e.target.closest(".fig-img-stage");
  if (figStage) {
    e.stopPropagation();
    const card = figStage.closest(".block-figure");
    const cur = Number(card?.dataset.activeIdx || 0);
    openLightbox(figStage.dataset.blockId, cur);
    return;
  }

  // 1. Unit action buttons inside expanded box (Save / Memo / Copy)
  const actBtn = e.target.closest(".unit-act-btn[data-action]");
  if (actBtn) {
    e.stopPropagation();
    const uid = actBtn.dataset.unitId;
    const action = actBtn.dataset.action;
    if (action === "save") {
      toggleSaveUnit(uid);
    } else if (action === "memo") {
      openMemoModal(uid);
    } else if (action === "copy") {
      const info = findUnitInfo(uid);
      if (info) copyBilingualText(info.unit.zh, info.unit.en);
    }
    return;
  }

  // 2. Annotation anchor click
  const anchor = e.target.closest(".note-anchor");
  if (anchor && prefs.showNotes) {
    e.stopPropagation();
    const uid = anchor.dataset.unitId;
    const nIdx = Number(anchor.dataset.noteIdx);
    const info = findUnitInfo(uid);
    const note = info?.unit?.notes?.[nIdx];
    if (note) showNotePopover(note, anchor);
    return;
  }

  hideNotePopover();

  // 3. Split mode twin highlight + action bar
  if (prefs.mode === "split") {
    const su = e.target.closest(".split-unit");
    if (!su) return;
    const uid = su.dataset.unitId;
    document.querySelectorAll(".split-unit.twin-active").forEach((el) => el.classList.remove("twin-active"));
    if (activeUnitId === uid) {
      activeUnitId = null;
      $("split-action-bar").classList.add("hidden");
    } else {
      activeUnitId = uid;
      document.querySelectorAll(`.split-unit[data-unit-id="${uid}"]`).forEach((el) => el.classList.add("twin-active"));
      $("btn-split-save").textContent = bookHighlightsMap.has(uid) ? "★ 已收藏" : "☆ 收藏该句";
      $("split-action-bar").classList.remove("hidden");
    }
    return;
  }

  // 4. Interlinear mode needs no tap-to-expand
  if (prefs.mode === "interlinear") return;

  // 5. Tap-to-reveal sentence toggle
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

  // Keep tapped sentence anchored in current page during horizontal pagination!
  if (isPaginatedActive()) {
    requestAnimationFrame(() => recalcPagination(null, uid));
  }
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

// ============ TOUCH SWIPE FOR HORIZONTAL PAGINATION ============
function setupSwipeGestures() {
  const stage = $("reader-scroll");
  const article = $("reader-article");

  stage.addEventListener(
    "touchstart",
    (e) => {
      if (!isPaginatedActive() || e.touches.length !== 1) return;
      touchStartX = e.touches[0].clientX;
      touchStartY = e.touches[0].clientY;
      isSwiping = false;
      swipeDeltaX = 0;
    },
    { passive: true }
  );

  stage.addEventListener(
    "touchmove",
    (e) => {
      if (!isPaginatedActive() || e.touches.length !== 1) return;
      const dx = e.touches[0].clientX - touchStartX;
      const dy = e.touches[0].clientY - touchStartY;
      if (!isSwiping && Math.abs(dx) > 14 && Math.abs(dx) > Math.abs(dy) * 1.25) {
        isSwiping = true;
        article.classList.add("dragging");
      }
      if (isSwiping) {
        e.preventDefault();
        swipeDeltaX = dx;
        // Gentle edge resistance on first/last page
        let resist = dx;
        if ((currentPage === 0 && dx > 0) || (currentPage === totalPages - 1 && dx < 0)) {
          resist = dx * 0.3;
        }
        article.style.transform = `translate3d(${-currentPage * pageStride + resist}px, 0, 0)`;
      }
    },
    { passive: false }
  );

  stage.addEventListener(
    "touchend",
    () => {
      if (!isPaginatedActive() || !isSwiping) return;
      article.classList.remove("dragging");
      const threshold = Math.min(80, colWidth * 0.16);
      if (swipeDeltaX < -threshold) {
        goToPage(currentPage + 1);
      } else if (swipeDeltaX > threshold) {
        goToPage(currentPage - 1);
      } else {
        goToPage(currentPage);
      }
      isSwiping = false;
      swipeDeltaX = 0;
    },
    { passive: true }
  );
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
  const highlights = await listHighlights();
  const payload = {
    exported_at: new Date().toISOString(),
    prefs,
    progress: progs,
    highlights
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `bilingual-studio-backup-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  URL.revokeObjectURL(a.href);
  showToast(`已导出备份（含 ${highlights.length} 条摘录）`);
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
        if (p.book_id && p.chapter_id) await saveProgress(p.book_id, p);
      }
    }
    if (Array.isArray(data.highlights)) {
      for (const h of data.highlights) {
        if (h.book_id && h.unit_id) await saveHighlight(h);
      }
    }
    showToast("已恢复阅读进度、设置与摘录");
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
    $("split-action-bar").classList.add("hidden");
    $("reader-view").classList.remove("active");
    $("library-view").classList.add("active");
    await renderLibrary();
  });

  $("btn-open-toc").addEventListener("click", () => openDrawer("drawer-toc"));
  $("btn-open-search").addEventListener("click", () => {
    openDrawer("drawer-search");
    runBookSearch();
    setTimeout(() => $("book-search-input").focus(), 50);
  });
  $("btn-open-highlights").addEventListener("click", () => openDrawer("drawer-highlights"));
  $("btn-open-glossary").addEventListener("click", () => openDrawer("drawer-glossary"));
  $("btn-open-settings").addEventListener("click", () => openDrawer("sheet-settings"));

  $("btn-toggle-layout").addEventListener("click", () => {
    prefs.layout = prefs.layout === "paginated" ? "scroll" : "paginated";
    persistPrefs(true);
    showToast(prefs.layout === "paginated" ? "已切为横向翻页模式" : "已切为上下滚动模式");
  });

  document.querySelectorAll("[data-close]").forEach((el) => {
    el.addEventListener("click", () => closeDrawer(el.dataset.close));
  });

  // Chapter buttons (scroll mode)
  $("btn-prev-chapter").addEventListener("click", () => {
    if (currentChapterIdx > 0) renderChapter(currentChapterIdx - 1, 0);
  });
  $("btn-next-chapter").addEventListener("click", () => {
    if (currentBook && currentChapterIdx < currentBook.chapters.length - 1) {
      renderChapter(currentChapterIdx + 1, 0);
    }
  });

  // Pagination controls
  $("tap-zone-prev").addEventListener("click", () => goToPage(currentPage - 1));
  $("tap-zone-next").addEventListener("click", () => goToPage(currentPage + 1));
  $("btn-page-prev").addEventListener("click", () => goToPage(currentPage - 1));
  $("btn-page-next").addEventListener("click", () => goToPage(currentPage + 1));
  $("page-scrubber").addEventListener("input", (e) => goToPage(Number(e.target.value), false));

  document.addEventListener("keydown", (e) => {
    if (!$("lightbox-modal").classList.contains("hidden")) {
      if (e.key === "Escape") {
        e.preventDefault();
        closeLightbox();
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        lbIdx += 1;
        renderLightboxImage();
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        lbIdx -= 1;
        renderLightboxImage();
      } else if (e.key === "+" || e.key === "=") {
        e.preventDefault();
        setLightboxZoom(lbZoom + 0.35);
      } else if (e.key === "-") {
        e.preventDefault();
        setLightboxZoom(lbZoom - 0.35);
      } else if (e.key === "0") {
        e.preventDefault();
        resetLightboxTransform();
      }
      return;
    }
    if (!$("reader-view").classList.contains("active")) return;
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "f") {
      e.preventDefault();
      openDrawer("drawer-search");
      runBookSearch();
      setTimeout(() => $("book-search-input").focus(), 40);
      return;
    }
    if (!isPaginatedActive()) return;
    if (e.target.tagName === "INPUT" || e.target.tagName === "TEXTAREA") return;
    if (e.key === "ArrowRight" || e.key === "PageDown") {
      e.preventDefault();
      goToPage(currentPage + 1);
    } else if (e.key === "ArrowLeft" || e.key === "PageUp") {
      e.preventDefault();
      goToPage(currentPage - 1);
    }
  });

  setupSwipeGestures();

  let resizeTimer = null;
  window.addEventListener("resize", () => {
    if (!isPaginatedActive() || !$("reader-view").classList.contains("active")) return;
    const ratio = getCurrentReadRatio();
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => recalcPagination(ratio), 120);
  });

  // Mode switcher
  document.querySelectorAll("#mode-pills .pill").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const ratio = getCurrentReadRatio();
      prefs.mode = btn.dataset.mode;
      await persistPrefs();
      if (currentBook) renderChapter(currentChapterIdx, ratio);
    });
  });

  // Split mode action bar
  $("btn-split-save").addEventListener("click", () => {
    if (activeUnitId) toggleSaveUnit(activeUnitId);
  });
  $("btn-split-memo").addEventListener("click", () => {
    if (activeUnitId) openMemoModal(activeUnitId);
  });
  $("btn-split-copy").addEventListener("click", () => {
    if (!activeUnitId) return;
    const info = findUnitInfo(activeUnitId);
    if (info) copyBilingualText(info.unit.zh, info.unit.en);
  });

  // Reader article interactions
  $("reader-article").addEventListener("click", handleArticleClick);
  $("reader-scroll").addEventListener(
    "scroll",
    () => {
      if (isPaginatedActive()) return;
      const ratio = getCurrentReadRatio();
      updateProgressUI(ratio);
      scheduleSaveProgress(ratio);
    },
    { passive: true }
  );
  $("note-pop-close").addEventListener("click", hideNotePopover);
  $("btn-collapse-all").addEventListener("click", () => {
    document.querySelectorAll(".unit-wrap.expanded").forEach((el) => el.classList.remove("expanded"));
    expandedUnits.clear();
    updateCollapseFab();
    if (isPaginatedActive()) requestAnimationFrame(() => recalcPagination());
  });

  // Search, Highlights & Glossary
  $("book-search-input").addEventListener("input", () => {
    clearTimeout(searchDebounceTimer);
    searchDebounceTimer = setTimeout(runBookSearch, 110);
  });
  document.querySelectorAll("#search-scope-row .scope-pill").forEach((btn) => {
    btn.addEventListener("click", () => {
      searchScope = btn.dataset.scope;
      document.querySelectorAll("#search-scope-row .scope-pill").forEach((b) => {
        b.classList.toggle("active", b.dataset.scope === searchScope);
      });
      runBookSearch();
    });
  });
  $("search-include-notes").addEventListener("change", runBookSearch);

  $("highlights-search").addEventListener("input", (e) => renderHighlightsDrawer(e.target.value));
  $("btn-export-md").addEventListener("click", exportHighlightsMarkdown);
  $("glossary-search").addEventListener("input", (e) => renderGlossary(e.target.value));

  // Memo modal events
  $("memo-backdrop").addEventListener("click", closeMemoModal);
  $("memo-close").addEventListener("click", closeMemoModal);
  $("memo-cancel").addEventListener("click", closeMemoModal);
  $("memo-save").addEventListener("click", saveMemoFromModal);

  // Lightbox modal events (zoom, drag-pan, double-tap/click, gallery switch)
  $("lb-close").addEventListener("click", closeLightbox);
  $("lb-zoom-in").addEventListener("click", () => setLightboxZoom(lbZoom + 0.4));
  $("lb-zoom-out").addEventListener("click", () => setLightboxZoom(lbZoom - 0.4));
  $("lb-zoom-reset").addEventListener("click", resetLightboxTransform);
  $("lb-prev").addEventListener("click", () => {
    lbIdx -= 1;
    renderLightboxImage();
  });
  $("lb-next").addEventListener("click", () => {
    lbIdx += 1;
    renderLightboxImage();
  });
  $("lb-tabs").addEventListener("click", (e) => {
    const btn = e.target.closest(".lb-tab-btn");
    if (!btn) return;
    lbIdx = Number(btn.dataset.lbIdx || 0);
    renderLightboxImage();
  });
  const lbCanvas = $("lb-canvas");
  lbCanvas.addEventListener("dblclick", () => {
    if (lbZoom > 1.15) resetLightboxTransform();
    else setLightboxZoom(2.2);
  });
  lbCanvas.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      setLightboxZoom(lbZoom + (e.deltaY < 0 ? 0.22 : -0.22));
    },
    { passive: false }
  );
  lbCanvas.addEventListener("pointerdown", (e) => {
    if (lbZoom <= 1.01) return;
    lbDragging = true;
    lbDragStartX = e.clientX;
    lbDragStartY = e.clientY;
    lbOriginX = lbPanX;
    lbOriginY = lbPanY;
    lbCanvas.classList.add("dragging");
    lbCanvas.setPointerCapture?.(e.pointerId);
  });
  lbCanvas.addEventListener("pointermove", (e) => {
    if (!lbDragging) return;
    lbPanX = lbOriginX + (e.clientX - lbDragStartX);
    lbPanY = lbOriginY + (e.clientY - lbDragStartY);
    applyLightboxTransform();
  });
  const endLbDrag = () => {
    lbDragging = false;
    lbCanvas.classList.remove("dragging");
  };
  lbCanvas.addEventListener("pointerup", endLbDrag);
  lbCanvas.addEventListener("pointercancel", endLbDrag);

  // Settings events
  document.querySelectorAll("#layout-picker .seg-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      prefs.layout = btn.dataset.layout;
      persistPrefs(true);
    });
  });
  document.querySelectorAll("#anim-picker .seg-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      prefs.pageAnim = btn.dataset.anim;
      persistPrefs(false);
    });
  });
  document.querySelectorAll("#theme-picker .seg-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      prefs.theme = btn.dataset.theme;
      persistPrefs();
    });
  });
  document.querySelectorAll("#font-picker .seg-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      prefs.font = btn.dataset.font;
      persistPrefs(true);
    });
  });
  $("range-fontsize").addEventListener("input", (e) => {
    prefs.fontSize = Number(e.target.value);
    persistPrefs(true);
  });
  $("range-lineheight").addEventListener("input", (e) => {
    prefs.lineHeight = Number(e.target.value);
    persistPrefs(true);
  });
  $("range-maxwidth").addEventListener("input", (e) => {
    prefs.maxWidth = Number(e.target.value);
    persistPrefs(true);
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
