/* =============================================================================
 * vx-proof-ui.js — Module 3: Giao diện Tab chương, Khung xem trước 3 cột & Xuất file
 *  - Bám sát bố cục Dịch manga: Trái = Ảnh Raw (khung cố định, kéo giãn 160-680px)
 *    · Giữa = Bản dịch nạp vào · Phải = Bản AI hiệu đính (sửa trực tiếp, hoàn tác 1 chạm)
 *  - Quản lý Tab chương (.ctabs), chọn số chap chạy hàng loạt, xuất .txt / .docx / .zip
 * ========================================================================== */
(function () {
  'use strict';
  const VB = (window.VBS = window.VBS || {});
  const Proof = (VB.proof = VB.proof || {});
  const Parser = Proof.parser;
  const Engine = Proof.engine;
  const state = Proof.state;
  const $ = (id) => document.getElementById(id);

  const LS_IMG_W = 'vx_proof_img_w_v1';
  const LS_FONT_SZ = 'vx_proof_font_sz_v1';
  const MIN_IMG_W = 160, MAX_IMG_W = 680, DEF_IMG_W = 240;

  let viewFilter = 'all'; // 'all' | 'changed'
  let previewWidth = DEF_IMG_W;
  let contentFontSize = 14;
  const editModePages = new Set(); // key: `${chap.id}::${pageIndex}`
  const urlCache = new Map();

  const esc = (s) => String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

  const notify = (msg, ms) => {
    if (window.VX && VX.toast) VX.toast(msg, ms);
    else if (VB.toast) VB.toast(msg, ms);
  };

  /* ========================== NHẬT KÝ & TIẾN ĐỘ ========================== */
  function appendLog(msg, cls) {
    const box = $('p-log');
    if (!box) return;
    const line = document.createElement('div');
    if (cls) line.className = cls;
    else if (/^✔/.test(msg)) line.className = 'ok';
    else if (/^✘|lỗi/i.test(msg)) line.className = 'bad';
    else if (/^⏹|⚠|429|tạm nghỉ/i.test(msg)) line.className = 'warn';
    const ts = new Date().toLocaleTimeString('vi-VN', { hour12: false });
    line.textContent = `[${ts}] ${msg}`;
    box.appendChild(line);
    while (box.childNodes.length > 300) box.removeChild(box.firstChild);
    box.scrollTop = box.scrollHeight;
  }

  function setProgress(pct, text, show) {
    const wrap = $('p-prog-wrap');
    if (!wrap) return;
    if (show !== false) wrap.hidden = false;
    const clamped = Math.max(0, Math.min(100, Number(pct) || 0));
    if ($('p-prog-bar')) $('p-prog-bar').style.width = clamped + '%';
    if ($('p-prog-pct')) $('p-prog-pct').textContent = Math.round(clamped) + '%';
    if ($('p-prog-text') && text != null) $('p-prog-text').textContent = text;
  }

  function syncRunningUI() {
    const busy = !!state.running;
    if ($('p-btn-build-bible')) $('p-btn-build-bible').disabled = busy;
    if ($('p-btn-run-current')) $('p-btn-run-current').disabled = busy || !getActiveChapter();
    if ($('p-btn-run-batch')) $('p-btn-run-batch').disabled = busy || !state.chapters.length;
    if ($('p-btn-stop')) $('p-btn-stop').disabled = !busy;
  }

  /* ========================== QUẢN LÝ URL ẢNH RAW ========================== */
  function clearUrlCache() {
    for (const u of urlCache.values()) {
      try { URL.revokeObjectURL(u); } catch (_) {}
    }
    urlCache.clear();
  }

  function getPageImageUrl(chap, page, pageIdx) {
    if (!chap || !chap.matchedRawFolder) return null;
    const folderRec = state.rawFolders.get(chap.matchedRawFolder);
    if (!folderRec) return null;
    const entry = Parser.resolvePageImageEntry(folderRec, page, pageIdx);
    if (!entry || !entry.blob) return null;
    const key = `${chap.matchedRawFolder}::${entry.name.toLowerCase()}`;
    if (!urlCache.has(key)) {
      urlCache.set(key, URL.createObjectURL(entry.blob));
    }
    return { url: urlCache.get(key), fileName: entry.name };
  }

  /* ========================== KÍCH THƯỚC CỘT ẢNH & CỠ CHỮ ========================== */
  function applyPreviewWidth(px, persist) {
    previewWidth = Math.max(MIN_IMG_W, Math.min(MAX_IMG_W, Math.round(Number(px) || DEF_IMG_W)));
    document.documentElement.style.setProperty('--img-preview-width', previewWidth + 'px');
    document.querySelectorAll('#p-results .image-size-slider').forEach((sl) => {
      sl.value = String(previewWidth);
    });
    document.querySelectorAll('#p-results .image-size-val').forEach((lb) => {
      lb.textContent = previewWidth + 'px';
    });
    if (persist !== false) {
      try { localStorage.setItem(LS_IMG_W, String(previewWidth)); } catch (_) {}
    }
  }

  function applyFontSize(px) {
    contentFontSize = Math.max(12, Math.min(22, Math.round(Number(px) || 14)));
    document.documentElement.style.setProperty('--content-font-size', contentFontSize + 'px');
    if ($('p-font-val')) $('p-font-val').textContent = contentFontSize + 'px';
    try { localStorage.setItem(LS_FONT_SZ, String(contentFontSize)); } catch (_) {}
  }

  /* ========================== BƯỚC 1: NẠP DỮ LIỆU & BẢNG CHƯƠNG ========================== */
  function getActiveChapter() {
    if (!state.chapters.length) return null;
    let found = state.chapters.find((c) => c.id === state.activeChapterId);
    if (!found) {
      found = state.chapters[0];
      state.activeChapterId = found.id;
    }
    return found;
  }

  function sortChaptersNaturally() {
    const coll = VB.coll || new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
    state.chapters.sort((a, b) => {
      const na = a.chapNum != null ? parseFloat(a.chapNum) : NaN;
      const nb = b.chapNum != null ? parseFloat(b.chapNum) : NaN;
      if (!Number.isNaN(na) && !Number.isNaN(nb) && na !== nb) return na - nb;
      return coll.compare(a.name || a.fileName, b.name || b.fileName);
    });
  }

  function upsertChapters(parsedList) {
    let added = 0, updated = 0;
    for (const ch of parsedList) {
      const normName = (ch.name || ch.fileName).toLowerCase().trim();
      const idx = state.chapters.findIndex((x) => (x.name || x.fileName).toLowerCase().trim() === normName);
      if (idx >= 0) {
        ch.id = state.chapters[idx].id;
        ch.matchedRawFolder = state.chapters[idx].matchedRawFolder;
        state.chapters[idx] = ch;
        updated++;
      } else {
        state.chapters.push(ch);
        added++;
      }
      if (!state.bible.seriesName && ch.seriesGuess) {
        Engine.saveBibleState({ seriesName: ch.seriesGuess });
        if ($('p-series')) $('p-series').value = ch.seriesGuess;
      }
    }
    sortChaptersNaturally();
    if (!state.activeChapterId && state.chapters.length) {
      state.activeChapterId = state.chapters[0].id;
    }
    Parser.autoMatchChaptersToRaw(state.chapters, state.rawFolders);
    refreshAllViews();
    return { added, updated };
  }

  async function ingestTranslationFiles(files) {
    const list = Array.from(files || []).filter((f) => /\.(txt|docx)$/i.test(f.name));
    if (!list.length) return 0;
    let totalChaps = 0;
    for (const f of list) {
      try {
        const text = await VB.file.read(f);
        const chaps = Parser.parseTransDocument(text, f.name, '*');
        if (chaps.length) {
          upsertChapters(chaps);
          totalChaps += chaps.length;
        }
      } catch (e) {
        appendLog(`✘ Không đọc được ${f.name}: ${e.message}`, 'bad');
        notify(`Lỗi đọc ${f.name}: ${e.message}`, 3500);
      }
    }
    if (totalChaps) {
      notify(`Đã nạp ${totalChaps} chương từ ${list.length} file bản dịch.`);
      appendLog(`📝 Đã nạp ${totalChaps} chương bản dịch (${list.map((x) => x.name).join(', ')}).`);
    }
    return totalChaps;
  }

  function ingestRawImageEntries(entries, fallbackFolder) {
    let count = 0;
    for (const it of entries) {
      const rel = String(it.path || it.file.webkitRelativePath || it.file.name).replace(/\\/g, '/');
      const parts = rel.split('/').filter(Boolean);
      const fileName = parts[parts.length - 1];
      const folderName = parts.length >= 2 ? parts[parts.length - 2] : (fallbackFolder || 'Raw_Images');
      if (Parser.registerRawImage(state.rawFolders, folderName, fileName, it.file)) count++;
    }
    if (count) {
      Parser.finalizeRawFolders(state.rawFolders);
      Parser.autoMatchChaptersToRaw(state.chapters, state.rawFolders);
      refreshAllViews();
      notify(`Đã nạp ${count} ảnh Raw vào ${state.rawFolders.size} thư mục.`);
      appendLog(`🖼 Đã nạp ${count} ảnh Raw (tổng ${state.rawFolders.size} thư mục Raw).`);
    }
    return count;
  }

  async function ingestRawZipFiles(zipFiles) {
    const list = Array.from(zipFiles || []).filter((f) => /\.(zip|cbz)$/i.test(f.name));
    if (!list.length) return 0;
    let totalImgs = 0;
    for (const zf of list) {
      try {
        notify(`Đang giải nén ${zf.name}…`, 1800);
        const zip = await JSZip.loadAsync(zf);
        const fallback = Parser.stripExt(zf.name);
        const entries = Object.values(zip.files).filter((e) => !e.dir && !e.name.includes('__MACOSX'));
        for (const entry of entries) {
          const parts = entry.name.replace(/\\/g, '/').split('/').filter(Boolean);
          const base = parts[parts.length - 1];
          if (!base || base.startsWith('.')) continue;
          if (/\.(txt|docx)$/i.test(base)) {
            const blob = await entry.async('blob');
            const fObj = new File([blob], base);
            await ingestTranslationFiles([fObj]);
            continue;
          }
          if (!Parser.IMG_RE.test(base)) continue;
          const folderName = parts.length >= 2 ? parts[parts.length - 2] : fallback;
          const blob = await entry.async('blob');
          if (Parser.registerRawImage(state.rawFolders, folderName, base, blob)) totalImgs++;
        }
      } catch (e) {
        appendLog(`✘ Lỗi giải nén ${zf.name}: ${e.message}`, 'bad');
        notify(`Lỗi đọc ZIP ${zf.name}: ${e.message}`, 3500);
      }
    }
    if (totalImgs) {
      Parser.finalizeRawFolders(state.rawFolders);
      Parser.autoMatchChaptersToRaw(state.chapters, state.rawFolders);
      refreshAllViews();
      notify(`Đã giải nén ${totalImgs} ảnh Raw từ ${list.length} file ZIP/CBZ.`);
      appendLog(`🗜 Đã giải nén ${totalImgs} ảnh Raw từ ${list.length} file ZIP/CBZ.`);
    }
    return totalImgs;
  }

  function makeDemoRawBlob(chapLabel, pageLabel, jpLines) {
    const linesXml = (jpLines || []).slice(0, 4).map((t, idx) =>
      `<text x="220" y="${150 + idx * 54}" text-anchor="middle" fill="#e8e6e1" font-family="sans-serif" font-size="16">${esc(t.slice(0, 26))}</text>`
    ).join('');
    const svg =
      `<svg xmlns="http://www.w3.org/2000/svg" width="440" height="620" viewBox="0 0 440 620">` +
      `<rect width="440" height="620" fill="#181b22"/>` +
      `<rect x="18" y="18" width="404" height="584" rx="10" fill="#20242e" stroke="#363c4c" stroke-width="2"/>` +
      `<text x="220" y="64" text-anchor="middle" fill="#ff6a5c" font-family="monospace" font-weight="bold" font-size="17">${esc(chapLabel)}</text>` +
      `<text x="220" y="94" text-anchor="middle" fill="#8b8f9c" font-family="monospace" font-size="14">${esc(pageLabel)}</text>` +
      `<rect x="44" y="118" width="352" height="220" rx="12" fill="#14161c" stroke="#2c3140"/>` +
      linesXml +
      `<rect x="44" y="362" width="166" height="206" rx="8" fill="#151820" stroke="#2c3140"/>` +
      `<rect x="230" y="362" width="166" height="206" rx="8" fill="#151820" stroke="#2c3140"/>` +
      `<text x="220" y="592" text-anchor="middle" fill="#687082" font-family="sans-serif" font-size="12">Ảnh Raw minh họa · Khớp khung chuẩn</text>` +
      `</svg>`;
    return new Blob([svg], { type: 'image/svg+xml' });
  }

  function loadDemoDataset() {
    const demoMulti =
      Parser.DEMO_CHAP_11 + '\n\n' +
      `=== EIYUU SHOUJO TO NOROWARE NO GIN HIME - Chapter 12 ===\n\n` +
      `[Trang 01 — 01.jpg]\n` +
      `Nafuka-san, anh vẫn còn thức trong xưởng rèn sao?\n` +
      `*ナフカさん、まだ工房で起きていたんですか？\n\n` +
      `Ừ, tôi phải hiệu chỉnh xong lõi ma đạo trước bình minh.\n` +
      `*ああ、夜明け前に魔導核の調整を終えないとな\n\n` +
      `[Trang 02 — 02.jpg]\n` +
      `Anastasia bảo tôi mang súp nóng sang cho anh này.\n` +
      `*アナスタシアさんが温かいスープを持っていけって\n\n` +
      `=== EIYUU SHOUJO TO NOROWARE NO GIN HIME - Chapter 13 ===\n\n` +
      `[Trang 01 — 01.jpg]\n` +
      `"Cổ vật" của Đô đốc đang cộng hưởng với ấn nguyền rủa của Công chúa Bạc!\n` +
      `*アドミラルの“古代遺物”が銀姫の呪印と共鳴している！\n\n` +
      `Naphka, mau lùi lại phía sau em ngay!\n` +
      `*ナフカ、今すぐ私の後ろに下がって！\n`;

    const chaps = Parser.parseTransDocument(demoMulti, 'Eiyuu_Shoujo_TAT-CA.txt', '*');
    chaps.forEach((ch) => {
      const folder = `Raw_Chap_${ch.chapNum || '00'}`;
      ch.pages.forEach((p) => {
        const blob = makeDemoRawBlob(ch.name, p.marker, p.lines.map((l) => l.origRaw || l.origVi));
        Parser.registerRawImage(state.rawFolders, folder, p.imgName, blob);
      });
    });
    Parser.finalizeRawFolders(state.rawFolders);

    if (!state.bible.characters && !state.bible.summary) {
      Engine.saveBibleState({
        seriesName: 'Eiyuu Shoujo to Noroware no Gin Hime',
        userNotes: 'Chuẩn hóa tên nhân vật chính là Naphka (nữ, thợ ma đạo cụ) và Anastasia (nữ, đàn chị). Đàn em gọi Naphka và Anastasia là "chị", tự xưng "em".',
        summary: 'Giả tưởng đen tối (Dark Fantasy) pha hành động ma đạo cụ. Giọng thoại tự nhiên, giàu cảm xúc, phân biệt rõ kính ngữ đàn em (-san, desu/masu) và giọng điềm tĩnh của Naphka.',
        characters:
          '• Naphka (ナフカ) | Nữ | Thợ chế tác ma đạo cụ | Điềm tĩnh, hay thức trắng đêm làm việc; gọi đàn em là "em" - xưng "chị", với Anastasia xưng "tôi/mình - cậu". (Lưu ý bản dịch thô hay dịch nhầm Naphka thành "anh" hoặc viết lệch Nafuka/Naphka).\n' +
          '• Anastasia (アナスタシア) | Nữ | Tiền bối / Công chúa Bạc | Chững chạc, quan tâm Naphka; đàn em gọi là "chị Anastasia".\n' +
          '• Đàn em phụ tá | Nữ | Trợ lý xưởng | Lễ phép, luôn gọi Naphka-san & Anastasia-san là "chị", tự xưng "em".',
        glossary:
          '• 英雄少女と呪われの銀姫 -> Thiếu nữ Anh hùng và Nàng Công chúa Bạc bị nguyền rủa\n' +
          '• 古代遺物 -> Cổ vật\n' +
          '• アドミラル -> Đô đốc\n' +
          '• 魔導具 -> Ma đạo cụ',
        sourceLabel: 'Ngữ cảnh mẫu (3 chương)'
      });
      syncBibleInputsFromState();
    }

    upsertChapters(chaps);
    notify('Đã nạp 3 chương mẫu kèm ảnh Raw minh họa và Series Bible!');
  }

  /* ========================== RENDER BẢNG CHƯƠNG & TAB CHƯƠNG ========================== */
  function renderChapterTable() {
    const badge = $('p-step1-badge');
    if (badge) badge.textContent = `${state.chapters.length} chương · ${state.rawFolders.size} thư mục Raw`;
    if ($('p-btn-clear-all')) $('p-btn-clear-all').hidden = !state.chapters.length && !state.rawFolders.size;

    const wrap = $('p-table-wrap');
    const tbody = $('p-chap-tbody');
    if (!wrap || !tbody) return;
    if (!state.chapters.length) {
      wrap.hidden = true;
      tbody.innerHTML = '';
      return;
    }
    wrap.hidden = false;

    const rawOpts = ['<option value="">— Chưa ghép ảnh Raw —</option>'];
    for (const [fName, rec] of state.rawFolders.entries()) {
      rawOpts.push(`<option value="${esc(fName)}">${esc(fName)} (${rec.byLower.size} ảnh)</option>`);
    }

    tbody.innerHTML = state.chapters.map((c, idx) => {
      const st = Engine.countChapterStats(c);
      let statusHtml = '<span class="vx-chip">Chờ xử lý</span>';
      if (c.status === 'processing') statusHtml = '<span class="vx-chip warn">⏳ Đang chạy…</span>';
      else if (c.status === 'done') statusHtml = `<span class="vx-chip ok">✔ Xong (${st.activeChanged} sửa)</span>`;
      else if (c.status === 'error') statusHtml = `<span class="vx-chip red" title="${esc(c.error)}">✘ Lỗi</span>`;

      const selHtml = rawOpts.map((opt) => {
        if (c.matchedRawFolder && opt.includes(`value="${esc(c.matchedRawFolder)}"`)) {
          return opt.replace('value="', 'selected value="');
        }
        return opt;
      }).join('');

      return (
        `<tr class="${c.id === state.activeChapterId ? 'is-active' : ''}" data-cid="${esc(c.id)}">` +
        `<td><input type="checkbox" class="p-chap-chk" data-cid="${esc(c.id)}" ${c.selected !== false ? 'checked' : ''}></td>` +
        `<td style="font-family:var(--font-mono);font-weight:700;color:var(--acc)">${c.chapNum != null ? ('#' + esc(c.chapNum)) : ('#' + (idx + 1))}</td>` +
        `<td><button type="button" class="vxp-chap-link" data-open-cid="${esc(c.id)}">${esc(c.name)}</button></td>` +
        `<td class="vbs-hint">${st.pages} trang · ${st.lines} dòng</td>` +
        `<td><select class="vxp-raw-select" data-raw-cid="${esc(c.id)}">${selHtml}</select></td>` +
        `<td>${statusHtml}</td>` +
        `</tr>`
      );
    }).join('');
  }

  function renderChapterTabs() {
    const bar = $('p-chapter-tabs');
    if (!bar) return;
    if (!state.chapters.length) {
      bar.hidden = true;
      bar.innerHTML = '';
      return;
    }
    bar.hidden = false;
    bar.innerHTML = '';

    state.chapters.forEach((c) => {
      const st = Engine.countChapterStats(c);
      const tab = document.createElement('div');
      tab.className = 'ctab' +
        (c.id === state.activeChapterId ? ' on' : '') +
        (c.status === 'done' ? ' is-done' : '') +
        (c.status === 'processing' ? ' is-processing' : '');
      tab.title = `${c.name} — ${st.pages} trang, đã sửa ${st.activeChanged}/${st.lines} dòng`;

      const nm = document.createElement('span');
      nm.className = 'ctab-name';
      nm.textContent = c.name;
      tab.appendChild(nm);

      const badge = document.createElement('span');
      badge.className = 'ctab-n';
      badge.textContent = (c.status === 'done' || st.activeChanged > 0)
        ? `✎ ${st.activeChanged}`
        : `${st.pages} tr`;
      tab.appendChild(badge);

      const ed = document.createElement('button');
      ed.type = 'button';
      ed.className = 'ctab-edit';
      ed.textContent = '✎';
      ed.title = 'Đổi tên chương';
      ed.onclick = (e) => {
        e.stopPropagation();
        const inp = document.createElement('input');
        inp.type = 'text';
        inp.className = 'ctab-input';
        inp.value = c.name;
        inp.onclick = (ev) => ev.stopPropagation();
        const commit = () => {
          const v = inp.value.trim();
          if (v) {
            c.name = v;
            c.headerTitle = `=== ${v} ===`;
            c.chapNum = Parser.extractChapterNumber(v) || c.chapNum;
          }
          renderChapterTabs();
          renderChapterTable();
          updateSummaryBoxes();
        };
        inp.onkeydown = (ev) => {
          if (ev.key === 'Enter') inp.blur();
          if (ev.key === 'Escape') { inp.value = c.name; inp.blur(); }
        };
        inp.onblur = commit;
        nm.replaceWith(inp);
        inp.focus();
        inp.select();
      };
      tab.appendChild(ed);

      const closeBtn = document.createElement('button');
      closeBtn.type = 'button';
      closeBtn.className = 'ctab-x';
      closeBtn.textContent = '×';
      closeBtn.title = 'Đóng chương này';
      closeBtn.onclick = (e) => {
        e.stopPropagation();
        if (state.running) return notify('Hãy dừng tiến trình đang chạy trước khi xoá tab.');
        const idx = state.chapters.findIndex((x) => x.id === c.id);
        if (idx < 0) return;
        state.chapters.splice(idx, 1);
        if (state.activeChapterId === c.id) {
          const next = state.chapters[Math.min(idx, state.chapters.length - 1)];
          state.activeChapterId = next ? next.id : '';
        }
        refreshAllViews();
      };
      tab.appendChild(closeBtn);

      tab.onclick = () => selectActiveChapter(c.id, false);
      bar.appendChild(tab);
    });

    const addBtn = document.createElement('button');
    addBtn.type = 'button';
    addBtn.className = 'ctab-add';
    addBtn.textContent = '+ Thêm chương';
    addBtn.title = 'Nạp thêm file bản dịch .txt / .docx';
    addBtn.onclick = () => { if ($('p-in-trans')) $('p-in-trans').click(); };
    bar.appendChild(addBtn);
  }

  function selectActiveChapter(chapId, scrollWorkspace) {
    if (!chapId) return;
    state.activeChapterId = chapId;
    renderChapterTable();
    renderChapterTabs();
    renderActiveChapterWorkspace();
    if (scrollWorkspace && $('p-workspace')) {
      $('p-workspace').scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }

  /* ========================== RENDER KHUNG 3 CỘT (.MANGA-ITEM) ========================== */
  function pageCardStatusInfo(page) {
    if (page.status === 'processing') return { cls: 'processing', badge: 'Đang hiệu đính…' };
    if (page.status === 'error') return { cls: 'error', badge: 'Lỗi: ' + (page.error || 'API') };
    const anyChanged = page.lines.some((l) => l.changed);
    if (page.status === 'done' || anyChanged) return { cls: 'completed', badge: 'Đã hiệu đính' };
    return { cls: '', badge: page.lines.length ? 'Chờ hiệu đính' : 'Trang trống' };
  }

  function buildPageLinesHTML(chap, page, pageIdx, side, isEditMode) {
    if (!page.lines.length) {
      return '<div class="line-empty-placeholder text-content empty">(không có chữ)</div>';
    }
    const rows = [];
    for (let li = 0; li < page.lines.length; li++) {
      const line = page.lines[li];
      if (viewFilter === 'changed' && !line.changed) continue;
      const num = li + 1;
      const rawSpan = line.origRaw ? `<span class="vxp-raw-line">*${esc(line.origRaw)}</span>` : '';

      if (side === 'orig') {
        rows.push(
          `<div class="line-row" data-lid="${esc(line.id)}">` +
          `<span class="line-num">${num}</span>` +
          `<span class="line-text"><span class="vxp-line-main">${esc(line.origVi)}</span>${rawSpan}</span>` +
          `</div>`
        );
      } else {
        const finalVi = line.keepOrig ? line.origVi : (line.revisedVi || line.origVi);
        const rowCls = line.changed ? (line.keepOrig ? ' is-kept-orig' : ' is-changed') : '';
        const revBar = line.changed
          ? `<span class="vxp-rev-bar">` +
            `<span class="vxp-reason-tag">${line.keepOrig ? '↩ Đang giữ bản gốc' : ('✨ ' + esc(line.reason || 'Đã hiệu đính'))}</span>` +
            `<button type="button" class="vxp-toggle-orig" data-act="toggle-line" data-pidx="${pageIdx}" data-lidx="${li}">` +
            `${line.keepOrig ? '✨ Dùng bản AI' : '↩ Giữ bản gốc'}</button>` +
            `</span>`
          : '';
        rows.push(
          `<div class="line-row${rowCls}" data-lid="${esc(line.id)}">` +
          `<span class="line-num">${num}</span>` +
          `<span class="line-text">` +
          `<span class="vxp-line-main" data-pidx="${pageIdx}" data-lidx="${li}" ${isEditMode ? 'contenteditable="true" spellcheck="false"' : 'title="Nhấp đúp hoặc bật Edit mode để sửa tay"'}>${esc(finalVi)}</span>` +
          `${revBar}${rawSpan}` +
          `</span>` +
          `</div>`
        );
      }
    }
    if (!rows.length) {
      return '<div class="line-empty-placeholder text-content empty">(Không có dòng nào thay đổi ở trang này)</div>';
    }
    return rows.join('');
  }

  function buildPageCardInnerHTML(chap, page, pageIdx) {
    const st = pageCardStatusInfo(page);
    const editKey = `${chap.id}::${pageIdx}`;
    const isEdit = editModePages.has(editKey);
    const imgInfo = getPageImageUrl(chap, page, pageIdx);
    const changedCnt = page.lines.filter((l) => l.changed && !l.keepOrig).length;
    const subInfo = page.lines.length
      ? `${page.lines.length} dòng${changedCnt ? ` · ${changedCnt} đã sửa` : ''}`
      : 'không có thoại';

    const imgSectionHtml = imgInfo
      ? `<div class="manga-image-frame" data-act="zoom-img" data-url="${esc(imgInfo.url)}" data-title="${esc(chap.name + ' · ' + page.marker)}" title="Bấm để phóng to ảnh Raw (${esc(imgInfo.fileName)})">` +
        `<img src="${esc(imgInfo.url)}" alt="${esc(page.imgName)}" loading="lazy">` +
        `</div>`
      : `<div class="manga-image-frame is-empty-raw">` +
        `<div style="font-size:24px;opacity:.45">🖼️</div>` +
        `<div>Chưa ghép ảnh Raw cho <b>${esc(page.imgName)}</b></div>` +
        `<button type="button" class="vbs-btn" data-act="pick-raw" style="padding:4px 10px;font-size:11.5px">📁 Nạp ảnh Raw</button>` +
        `</div>`;

    return (
      `<div class="manga-item-body">` +
      `<div class="manga-item-header">` +
      `<div class="manga-item-title">` +
      `<div class="image-size-dropdown">` +
      `<button type="button" class="image-size-btn" data-act="size-menu" title="Chỉnh độ rộng khung ảnh Raw">⤢</button>` +
      `<div class="image-size-menu">` +
      `<span class="image-size-menu-label">Khung ảnh <b class="image-size-val">${previewWidth}px</b></span>` +
      `<input type="range" class="image-size-slider" min="${MIN_IMG_W}" max="${MAX_IMG_W}" step="10" value="${previewWidth}">` +
      `<button type="button" class="image-size-reset" data-act="size-reset" title="Về mặc định 240px">↺</button>` +
      `</div>` +
      `</div>` +
      `<span><b>Trang ${esc(page.pageNum)}</b> — ${esc(page.imgName)}</span>` +
      `<small>${esc(subInfo)}</small>` +
      `</div>` +
      `<div class="manga-item-actions">` +
      `<span class="status-badge">${esc(st.badge)}</span>` +
      (imgInfo ? `<button type="button" class="btn btn-secondary" data-act="zoom-img" data-url="${esc(imgInfo.url)}" data-title="${esc(chap.name + ' · ' + page.marker)}">🔍 Ảnh</button>` : '') +
      `<button type="button" class="btn btn-secondary edit-item-btn${isEdit ? ' active' : ''}" data-act="toggle-edit" data-pidx="${pageIdx}">${isEdit ? '✔ Đang sửa' : 'Edit mode'}</button>` +
      `<button type="button" class="btn btn-secondary" data-act="proof-page" data-pidx="${pageIdx}" ${state.running ? 'disabled' : ''}>✨ Hiệu đính trang</button>` +
      (page.lines.some((l) => l.changed)
        ? `<button type="button" class="btn btn-secondary" data-act="revert-page" data-pidx="${pageIdx}" title="Đổi giữa bản gốc và bản AI cho toàn trang">${changedCnt ? '↩ Giữ gốc trang' : '✨ Dùng AI trang'}</button>`
        : '') +
      `</div>` +
      `</div>` +
      `<div class="manga-item-content">` +
      `<div class="manga-image-section">${imgSectionHtml}</div>` +
      `<div class="image-resize-handle" title="Kéo sang trái/phải để phóng to khung ảnh Raw (không sinh thanh cuộn dọc)"></div>` +
      `<div class="manga-text-section">` +
      `<div class="text-column">` +
      `<div class="text-column-header"><span>Bản dịch nạp vào</span><button type="button" class="copy-btn" data-act="copy-col" data-side="orig" data-pidx="${pageIdx}">Copy</button></div>` +
      `<div class="text-content-body">${buildPageLinesHTML(chap, page, pageIdx, 'orig', false)}</div>` +
      `</div>` +
      `<div class="text-column">` +
      `<div class="text-column-header"><span>Bản AI hiệu đính</span><button type="button" class="copy-btn" data-act="copy-col" data-side="rev" data-pidx="${pageIdx}">Copy</button></div>` +
      `<div class="text-content-body">${buildPageLinesHTML(chap, page, pageIdx, 'rev', isEdit)}</div>` +
      `</div>` +
      `</div>` +
      `</div>` +
      `</div>`
    );
  }

  function renderActiveChapterWorkspace() {
    const chap = getActiveChapter();
    const toolbar = $('p-toolbar');
    const results = $('p-results');
    const summary = $('p-summary');
    const fab = $('p-fab');
    if (!results) return;

    if (!chap) {
      if (toolbar) toolbar.hidden = true;
      if (summary) summary.hidden = true;
      if (fab) fab.hidden = true;
      results.innerHTML =
        '<div class="placeholder"><p>Chưa có chương nào được nạp — kéo thả file bản dịch (<code>.txt</code>, <code>.docx</code>) cùng thư mục/ZIP ảnh Raw vào khung Bước 1, hoặc bấm <b>📄 Nạp mẫu thử (3 chương)</b> để trải nghiệm ngay.</p></div>';
      return;
    }

    if (toolbar) toolbar.hidden = false;
    if (summary) summary.hidden = false;

    const cfg = Engine.loadConfig();
    results.classList.toggle('vxp-hide-raw', !cfg.showRawLine);

    const frag = document.createDocumentFragment();
    let renderedCount = 0;

    chap.pages.forEach((page, pIdx) => {
      if (viewFilter === 'changed' && !page.lines.some((l) => l.changed)) return;
      renderedCount++;
      const st = pageCardStatusInfo(page);
      const card = document.createElement('article');
      card.className = 'manga-item' + (st.cls ? ' ' + st.cls : '');
      card.id = `p-page-card-${pIdx}`;
      card.dataset.pidx = String(pIdx);
      card.innerHTML = buildPageCardInnerHTML(chap, page, pIdx);
      frag.appendChild(card);
    });

    results.innerHTML = '';
    if (!renderedCount) {
      results.innerHTML =
        '<div class="placeholder"><p>Chưa có dòng nào thay đổi trong chương này (hoặc chương chưa chạy hiệu đính). Hãy chuyển bộ lọc sang <b>Tất cả trang</b> hoặc bấm <b>✨ Hiệu đính Tab đang mở</b>.</p></div>';
    } else {
      results.appendChild(frag);
    }

    updateActiveToolbarStats();
    updateSummaryBoxes();
    renderFabJumpMenu();
  }

  /** Cập nhật tức thì đúng 1 thẻ trang khi AI đang chạy mà không giật cuộn trang */
  function refreshSinglePageCard(chap, page) {
    if (!chap || chap.id !== state.activeChapterId) return;
    const pIdx = chap.pages.indexOf(page);
    if (pIdx < 0) return;
    const card = document.getElementById(`p-page-card-${pIdx}`);
    if (!card) {
      if (viewFilter === 'changed' && page.lines.some((l) => l.changed)) {
        renderActiveChapterWorkspace();
      }
      return;
    }
    const st = pageCardStatusInfo(page);
    card.className = 'manga-item' + (st.cls ? ' ' + st.cls : '');
    card.innerHTML = buildPageCardInnerHTML(chap, page, pIdx);
    updateActiveToolbarStats();
    updateSummaryBoxes();
    renderFabJumpMenu();
  }

  function updateActiveToolbarStats() {
    const chap = getActiveChapter();
    const el = $('p-active-stats');
    if (!chap || !el) return;
    const st = Engine.countChapterStats(chap);
    const rawNote = chap.matchedRawFolder ? ` · Raw: ${chap.matchedRawFolder}` : ' · Chưa ghép Raw';
    el.innerHTML = `${st.pages} trang · Đã sửa <b>${st.activeChanged}</b>/${st.lines} dòng${esc(rawNote)}`;
  }

  function buildOriginalChapterText(chap, bilingual) {
    if (!chap) return '';
    const out = [`=== ${chap.name} ===`, ''];
    for (const p of chap.pages) {
      out.push(p.marker);
      if (!p.lines.length) {
        out.push('(không có chữ)', '');
        continue;
      }
      for (const l of p.lines) {
        out.push(l.origVi);
        if (bilingual && l.origRaw) out.push('*' + l.origRaw);
        if (bilingual) out.push('');
      }
      out.push('');
    }
    return out.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n';
  }

  function updateSummaryBoxes() {
    const chap = getActiveChapter();
    if (!chap) return;
    const bi = $('p-out-bilingual') ? $('p-out-bilingual').checked : true;
    if ($('p-sum-orig')) $('p-sum-orig').textContent = buildOriginalChapterText(chap, bi);
    if ($('p-sum-rev')) $('p-sum-rev').textContent = Parser.serializeChapter(chap, { bilingual: bi, marker: '*' });
  }

  function renderFabJumpMenu() {
    const chap = getActiveChapter();
    const fab = $('p-fab'), menu = $('p-fab-menu');
    if (!fab || !menu) return;
    if (!chap || chap.pages.length < 2) {
      fab.hidden = true;
      return;
    }
    fab.hidden = false;
    menu.innerHTML = chap.pages.map((p, idx) => {
      const chg = p.lines.filter((l) => l.changed && !l.keepOrig).length;
      return (
        `<button type="button" class="vxp-fab-item" data-jump-idx="${idx}">` +
        `<span>Trang ${esc(p.pageNum)} (${esc(p.imgName)})</span>` +
        `<span style="font-family:var(--font-mono);font-size:11px;color:${chg ? 'var(--ok)' : 'var(--text-muted)'}">${chg ? ('✎ ' + chg) : (p.lines.length + 'd')}</span>` +
        `</button>`
      );
    }).join('');
  }

  function refreshAllViews() {
    renderChapterTable();
    renderChapterTabs();
    renderActiveChapterWorkspace();
    updateBatchTargetUI();
    syncRunningUI();
  }

  /* ========================== BƯỚC 2: NẠP TRƯỚC NGỮ CẢNH & SERIES BIBLE ========================== */
  function syncBibleInputsFromState() {
    const b = state.bible;
    if ($('p-series')) $('p-series').value = b.seriesName || '';
    if ($('p-notes')) $('p-notes').value = b.userNotes || '';
    if ($('p-bible-summary')) $('p-bible-summary').value = b.summary || '';
    if ($('p-bible-chars')) $('p-bible-chars').value = b.characters || '';
    if ($('p-bible-glossary')) $('p-bible-glossary').value = b.glossary || '';
    updateBibleBadge();
  }

  function pullBibleStateFromInputs() {
    Engine.saveBibleState({
      seriesName: $('p-series') ? $('p-series').value.trim() : '',
      userNotes: $('p-notes') ? $('p-notes').value.trim() : '',
      summary: $('p-bible-summary') ? $('p-bible-summary').value.trim() : '',
      characters: $('p-bible-chars') ? $('p-bible-chars').value.trim() : '',
      glossary: $('p-bible-glossary') ? $('p-bible-glossary').value.trim() : ''
    });
    updateBibleBadge();
  }

  function updateBibleBadge() {
    const badge = $('p-ctx-badge');
    if (!badge) return;
    const b = state.bible;
    const charsLen = (b.summary.length + b.characters.length + b.glossary.length + b.userNotes.length);
    if (!charsLen) {
      badge.className = 'vx-chip';
      badge.textContent = 'Chưa nạp ngữ cảnh';
    } else {
      badge.className = 'vx-chip ok';
      badge.textContent = `${b.sourceLabel ? b.sourceLabel + ' · ' : ''}${charsLen.toLocaleString('vi-VN')} ký tự`;
    }
  }

  function refreshContextPresetDropdown(autoPreloadIfEmpty) {
    const sel = $('p-ctx-preset');
    if (!sel) return;
    const list = Engine.listVisionBoxContexts();
    sel.innerHTML = '';
    if (!list.length) {
      const o = document.createElement('option');
      o.value = '';
      o.textContent = '— Chưa có hồ sơ trong Kho Context (hãy tạo ở tab Context hoặc nạp file bên cạnh) —';
      sel.appendChild(o);
      return;
    }
    list.forEach((item) => {
      const o = document.createElement('option');
      o.value = item.key;
      o.textContent = item.name;
      sel.appendChild(o);
    });

    // Tự động nạp trước Ngữ cảnh hiện hành của VisionBox nếu bảng Bible đang trống
    const b = state.bible;
    if (autoPreloadIfEmpty && !b.summary && !b.characters && !b.glossary && list[0]) {
      try {
        const parsed = Engine.parseContextTextToBible(list[0].text, list[0].rawName);
        Engine.saveBibleState(parsed);
        syncBibleInputsFromState();
      } catch (_) {}
    }
  }

  function renderOfficialMetaBox() {
    const box = $('p-meta-box');
    const meta = state.officialMeta;
    if (!box) return;
    if (!meta) {
      box.classList.remove('on');
      return;
    }
    box.classList.add('on');
    const title = (meta.title && (meta.title.romaji || meta.title.english || meta.title.native)) || meta.name || 'Tác phẩm';
    if ($('p-meta-title')) $('p-meta-title').textContent = title;
    if ($('p-meta-cover')) {
      $('p-meta-cover').src = meta.cover || '';
      $('p-meta-cover').hidden = !meta.cover;
    }
    const chars = Array.isArray(meta.characters) ? meta.characters : [];
    if ($('p-meta-count')) $('p-meta-count').textContent = `${chars.length} nhân vật chuẩn`;
    if ($('p-meta-desc')) {
      const charPreview = chars.slice(0, 12).map((c) => `${c.name}${c.gender ? ' (' + c.gender + ')' : ''}`).join(' · ');
      $('p-meta-desc').textContent = charPreview || (meta.description || '');
    }
  }

  /* ========================== BƯỚC 3: CẤU HÌNH & CHẠY HÀNG LOẠT ========================== */
  function syncConfigToInputs() {
    const cfg = Engine.loadConfig();
    if ($('p-provider')) $('p-provider').value = cfg.provider || 'gemini';
    if ($('p-oa-url')) $('p-oa-url').value = cfg.oaBaseUrl || '';
    if ($('p-oa-key')) $('p-oa-key').value = cfg.oaKey || '';
    if ($('p-oa-model')) $('p-oa-model').value = cfg.oaModel || '';
    if ($('p-oa-proxy')) $('p-oa-proxy').value = cfg.oaProxy || '';
    if ($('p-chap-limit')) $('p-chap-limit').value = String(cfg.chapLimit || 0);
    if ($('p-chap-from')) $('p-chap-from').value = cfg.chapFrom || '';
    if ($('p-chap-to')) $('p-chap-to').value = cfg.chapTo || '';
    if ($('p-batch-pages')) $('p-batch-pages').value = String(cfg.batchPages || 6);
    if ($('p-conc')) $('p-conc').value = String(cfg.conc || 'auto');
    if ($('p-use-vision')) $('p-use-vision').checked = !!cfg.useVision;
    if ($('p-use-style')) $('p-use-style').checked = cfg.useStyle !== false;
    if ($('p-rerun-done')) $('p-rerun-done').checked = !!cfg.rerunDone;
    if ($('p-show-raw')) $('p-show-raw').checked = cfg.showRawLine !== false;
    if ($('p-out-bilingual')) $('p-out-bilingual').checked = cfg.bilingualOut !== false;

    toggleProviderBoxes(cfg.provider);
    syncLimitPresetChips(cfg.chapLimit || 0);
    updateBatchTargetUI();
  }

  function readConfigFromInputs() {
    return Engine.saveConfig({
      provider: $('p-provider') ? $('p-provider').value : 'gemini',
      geminiModel: $('p-model') ? $('p-model').value : '',
      oaBaseUrl: $('p-oa-url') ? $('p-oa-url').value.trim() : '',
      oaKey: $('p-oa-key') ? $('p-oa-key').value.trim() : '',
      oaModel: $('p-oa-model') ? $('p-oa-model').value.trim() : '',
      oaProxy: $('p-oa-proxy') ? $('p-oa-proxy').value.trim() : '',
      chapLimit: Math.max(0, parseInt($('p-chap-limit') && $('p-chap-limit').value, 10) || 0),
      chapFrom: $('p-chap-from') ? $('p-chap-from').value.trim() : '',
      chapTo: $('p-chap-to') ? $('p-chap-to').value.trim() : '',
      batchPages: parseInt($('p-batch-pages') && $('p-batch-pages').value, 10) || 6,
      conc: $('p-conc') ? $('p-conc').value : 'auto',
      useVision: !!($('p-use-vision') && $('p-use-vision').checked),
      useStyle: !($('p-use-style') && !$('p-use-style').checked),
      rerunDone: !!($('p-rerun-done') && $('p-rerun-done').checked),
      showRawLine: !($('p-show-raw') && !$('p-show-raw').checked),
      bilingualOut: !($('p-out-bilingual') && !$('p-out-bilingual').checked)
    });
  }

  function toggleProviderBoxes(provider) {
    const isOA = provider === 'openai';
    if ($('p-oa-box')) $('p-oa-box').hidden = !isOA;
    if ($('p-gemini-model-wrap')) $('p-gemini-model-wrap').style.opacity = isOA ? '0.45' : '1';
  }

  function syncLimitPresetChips(val) {
    const num = Math.max(0, parseInt(val, 10) || 0);
    document.querySelectorAll('#p-limit-presets .vxp-preset-chip').forEach((btn) => {
      btn.classList.toggle('on', parseInt(btn.dataset.limit, 10) === num);
    });
  }

  function updateBatchTargetUI() {
    const cfg = Engine.loadConfig();
    const info = Engine.computeBatchTargets(state.chapters, cfg);
    const btn = $('p-btn-run-batch');
    const badge = $('p-target-badge');
    if (btn) {
      btn.textContent = state.chapters.length
        ? `🚀 Pha B2: Chạy hàng loạt (${info.targets.length}/${state.chapters.length} chương)`
        : '🚀 Pha B2: Chạy hàng loạt';
    }
    if (badge) {
      if (!state.chapters.length) {
        badge.textContent = 'Chưa nạp chương';
      } else if (info.limit > 0) {
        badge.textContent = `Giới hạn đợt: ${info.targets.length} chương (trên ${info.eligibleCount} đã chọn)`;
      } else {
        badge.textContent = ` Mục tiêu: ${info.targets.length} chương`;
      }
    }
  }

  async function executeBatchFlow(targetChapters) {
    pullBibleStateFromInputs();
    const cfg = readConfigFromInputs();
    if ($('p-log')) $('p-log').hidden = false;
    setProgress(0, 'Đang khởi tạo tiến trình hiệu đính…', true);
    syncRunningUI();

    try {
      const result = await Engine.runBatch(targetChapters, {
        cfg,
        onLog: (m) => appendLog(m),
        onProgress: (pct, label) => setProgress(pct, label, true),
        onFocusChapter: (chap) => {
          // Tự động chuyển tab sang chương đang được AI xử lý để tiện quan sát trực tiếp
          state.activeChapterId = chap.id;
          renderChapterTable();
          renderChapterTabs();
          renderActiveChapterWorkspace();
        },
        onChapterUpdate: () => {
          renderChapterTable();
          renderChapterTabs();
          updateBatchTargetUI();
        },
        onPageUpdate: (chap, page) => {
          refreshSinglePageCard(chap, page);
          renderChapterTabs();
        }
      });

      if (result.stopped) {
        notify(`Đã dừng (${result.finishedChaps}/${result.totalTargets} chương hoàn tất).`, 3200);
      } else if (result.lastError && !result.finishedChaps) {
        notify(`Lỗi hiệu đính: ${result.lastError.message}`, 4200);
      } else {
        notify(`✔ Đã hiệu đính xong ${result.finishedChaps} chương (${result.grandChanged} dòng được tinh chỉnh)!`, 4000);
      }
    } catch (err) {
      appendLog(`✘ ${err.message}`, 'bad');
      notify(err.message, 4000);
    } finally {
      refreshAllViews();
    }
  }

  /* ========================== LIGHTBOX & KÉO GIÃN CỘT ẢNH RAW ========================== */
  function openZoomModal(url, title) {
    const m = $('p-zoom-modal');
    if (!m || !url) return;
    if ($('p-zoom-img')) $('p-zoom-img').src = url;
    if ($('p-zoom-title')) $('p-zoom-title').textContent = title || 'Ảnh Raw';
    m.classList.add('on');
  }

  function closeZoomModal() {
    const m = $('p-zoom-modal');
    if (m) m.classList.remove('on');
  }

  function bindResizeAndCardDelegation() {
    const results = $('p-results');
    if (!results) return;

    // Kéo thanh chia cột ảnh Raw (160px – 680px) giống hệt Dịch manga
    results.addEventListener('pointerdown', (e) => {
      const handle = e.target.closest('.image-resize-handle');
      if (!handle) return;
      e.preventDefault();
      const startX = e.clientX;
      const startW = previewWidth;
      handle.setPointerCapture(e.pointerId);
      const onMove = (ev) => applyPreviewWidth(startW + (ev.clientX - startX), false);
      const onUp = () => {
        handle.removeEventListener('pointermove', onMove);
        handle.removeEventListener('pointerup', onUp);
        handle.removeEventListener('pointercancel', onUp);
        applyPreviewWidth(previewWidth, true);
      };
      handle.addEventListener('pointermove', onMove);
      handle.addEventListener('pointerup', onUp);
      handle.addEventListener('pointercancel', onUp);
    });

    // Thanh trượt kích thước ảnh trong menu ⤢
    results.addEventListener('input', (e) => {
      if (e.target.classList.contains('image-size-slider')) {
        applyPreviewWidth(e.target.value, true);
      }
    });

    // Nhấp đúp vào dòng bên cột phải để bật sửa nhanh ngay tại chỗ
    results.addEventListener('dblclick', (e) => {
      const span = e.target.closest('.vxp-line-main[data-pidx]');
      if (!span) return;
      span.setAttribute('contenteditable', 'true');
      span.setAttribute('spellcheck', 'false');
      span.focus();
    });

    // Lưu nội dung khi người dùng sửa tay dòng hiệu đính
    results.addEventListener('focusout', (e) => {
      const span = e.target.closest('.vxp-line-main[data-pidx]');
      if (!span || span.getAttribute('contenteditable') !== 'true') return;
      const chap = getActiveChapter();
      if (!chap) return;
      const pIdx = parseInt(span.dataset.pidx, 10);
      const lIdx = parseInt(span.dataset.lidx, 10);
      const page = chap.pages[pIdx];
      const line = page && page.lines[lIdx];
      if (!line) return;
      const nextText = Parser.oneLine(span.textContent) || line.origVi;
      span.textContent = nextText;
      const editKey = `${chap.id}::${pIdx}`;
      if (!editModePages.has(editKey)) span.removeAttribute('contenteditable');

      const curShown = line.keepOrig ? line.origVi : (line.revisedVi || line.origVi);
      if (nextText !== curShown) {
        line.revisedVi = nextText;
        line.keepOrig = false;
        line.changed = nextText !== Parser.oneLine(line.origVi);
        line.reason = line.changed ? 'Sửa thủ công' : '';
        refreshSinglePageCard(chap, page);
        renderChapterTabs();
        renderChapterTable();
      }
    });

    // Xử lý toàn bộ nút thao tác trên thẻ 3 cột
    results.addEventListener('click', async (e) => {
      const actEl = e.target.closest('[data-act]');
      if (!actEl) return;
      const act = actEl.dataset.act;
      const chap = getActiveChapter();
      if (!chap) return;

      if (act === 'zoom-img') {
        openZoomModal(actEl.dataset.url, actEl.dataset.title);
        return;
      }
      if (act === 'pick-raw') {
        if ($('p-in-raw-dir')) $('p-in-raw-dir').click();
        return;
      }
      if (act === 'size-menu') {
        e.stopPropagation();
        const menu = actEl.parentElement.querySelector('.image-size-menu');
        const wasOpen = menu && menu.classList.contains('open');
        document.querySelectorAll('.image-size-menu.open').forEach((m) => m.classList.remove('open'));
        if (menu && !wasOpen) menu.classList.add('open');
        return;
      }
      if (act === 'size-reset') {
        applyPreviewWidth(DEF_IMG_W, true);
        return;
      }

      const pIdx = parseInt(actEl.dataset.pidx, 10);
      const page = chap.pages[pIdx];
      if (!page) return;

      if (act === 'toggle-edit') {
        const key = `${chap.id}::${pIdx}`;
        if (editModePages.has(key)) editModePages.delete(key);
        else editModePages.add(key);
        refreshSinglePageCard(chap, page);
        return;
      }

      if (act === 'toggle-line') {
        const lIdx = parseInt(actEl.dataset.lidx, 10);
        const line = page.lines[lIdx];
        if (!line) return;
        line.keepOrig = !line.keepOrig;
        refreshSinglePageCard(chap, page);
        renderChapterTabs();
        renderChapterTable();
        return;
      }

      if (act === 'revert-page') {
        const hasActiveAI = page.lines.some((l) => l.changed && !l.keepOrig);
        page.lines.forEach((l) => { if (l.changed) l.keepOrig = hasActiveAI; });
        refreshSinglePageCard(chap, page);
        renderChapterTabs();
        renderChapterTable();
        return;
      }

      if (act === 'copy-col') {
        const side = actEl.dataset.side;
        const bi = $('p-out-bilingual') ? $('p-out-bilingual').checked : true;
        const txt = page.lines.map((l) => {
          const v = side === 'orig' ? l.origVi : (l.keepOrig ? l.origVi : (l.revisedVi || l.origVi));
          return (bi && l.origRaw) ? `${v}\n*${l.origRaw}` : v;
        }).join('\n\n');
        await VB.file.copy(txt || '(không có chữ)');
        return;
      }

      if (act === 'proof-page') {
        if (state.running) return;
        pullBibleStateFromInputs();
        const cfg = readConfigFromInputs();
        try {
          notify(`Đang hiệu đính Trang ${page.pageNum}…`, 1800);
          const r = await Engine.proofreadSinglePage(chap, pIdx, {
            cfg,
            onLog: (m) => appendLog(m),
            onPageUpdate: (c, p) => refreshSinglePageCard(c, p)
          });
          renderChapterTabs();
          renderChapterTable();
          notify(`✔ Trang ${page.pageNum}: đã sửa ${r.changed} dòng.`);
        } catch (err) {
          refreshSinglePageCard(chap, page);
          notify(`Lỗi Trang ${page.pageNum}: ${err.message}`, 3800);
        } finally {
          syncRunningUI();
        }
      }
    });

    document.addEventListener('click', (e) => {
      if (!e.target.closest('.image-size-dropdown')) {
        document.querySelectorAll('.image-size-menu.open').forEach((m) => m.classList.remove('open'));
      }
      if (!e.target.closest('#p-fab')) {
        if ($('p-fab-menu')) $('p-fab-menu').classList.remove('open');
      }
    });
  }

  /* ========================== XUẤT FILE (.TXT / .DOCX / .ZIP) ========================== */
  async function exportAllChaptersZip() {
    if (!state.chapters.length) return notify('Chưa có chương nào để xuất.');
    const bi = $('p-out-bilingual') ? $('p-out-bilingual').checked : true;
    const zip = new JSZip();
    for (const ch of state.chapters) {
      const base = VB.file.safeName(Parser.stripExt(ch.name || ch.fileName)) + '_proofread.txt';
      zip.file(base, Parser.serializeChapter(ch, { bilingual: bi, marker: '*' }));
    }
    if (state.chapters.length > 1) {
      zip.file('_TAT-CA_proofread.txt', Parser.serializeAllChapters(state.chapters, { bilingual: bi, marker: '*' }));
    }
    const b = state.bible;
    if (b.summary || b.characters || b.glossary) {
      zip.file('series_bible.json', JSON.stringify(b, null, 2));
    }
    const blob = await zip.generateAsync({ type: 'blob' });
    const zipName = VB.file.safeName(b.seriesName || 'VisionBox_Proofread') + '_proofread.zip';
    VB.file.download(blob, zipName);
    notify(`Đã xuất ${state.chapters.length} chương vào ${zipName}`);
  }

  /* ========================== KHỞI TẠO SỰ KIỆN ========================== */
  function init() {
    // Khôi phục độ rộng ảnh & cỡ chữ
    try {
      const w = parseInt(localStorage.getItem(LS_IMG_W), 10);
      if (w >= MIN_IMG_W && w <= MAX_IMG_W) applyPreviewWidth(w, false);
      const fs = parseInt(localStorage.getItem(LS_FONT_SZ), 10);
      if (fs >= 12 && fs <= 22) applyFontSize(fs);
    } catch (_) {}

    syncBibleInputsFromState();
    refreshContextPresetDropdown(true);
    syncConfigToInputs();
    bindResizeAndCardDelegation();
    refreshAllViews();

    window.addEventListener('vbs:ctx', () => refreshContextPresetDropdown(false));

    // ---- Bước 1: Upload & Kéo-thả ----
    $('p-in-trans').onchange = async (e) => {
      await ingestTranslationFiles(e.target.files);
      e.target.value = '';
    };
    $('p-in-raw-dir').onchange = (e) => {
      const files = Array.from(e.target.files || []);
      ingestRawImageEntries(files.map((f) => ({ file: f, path: f.webkitRelativePath || f.name })), 'Raw_Folder');
      e.target.value = '';
    };
    $('p-in-raw-zip').onchange = async (e) => {
      await ingestRawZipFiles(e.target.files);
      e.target.value = '';
    };
    $('p-in-raw-imgs').onchange = (e) => {
      const files = Array.from(e.target.files || []);
      const active = getActiveChapter();
      const folder = (active && active.matchedRawFolder) || (active ? `Raw_${active.name}` : 'Raw_Loose');
      ingestRawImageEntries(files.map((f) => ({ file: f, path: `${folder}/${f.name}` })), folder);
      if (active && !active.matchedRawFolder) active.matchedRawFolder = folder;
      refreshAllViews();
      e.target.value = '';
    };

    const drop = $('p-drop');
    ['dragenter', 'dragover'].forEach((ev) => drop.addEventListener(ev, (e) => {
      e.preventDefault();
      drop.classList.add('over');
    }));
    ['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, (e) => {
      e.preventDefault();
      drop.classList.remove('over');
    }));
    drop.addEventListener('drop', async (e) => {
      const items = e.dataTransfer && e.dataTransfer.items;
      const collected = [];
      if (items && items.length && items[0].webkitGetAsEntry) {
        const entries = Array.from(items).map((it) => it.webkitGetAsEntry()).filter(Boolean);
        for (const en of entries) await Parser.readDroppedEntry(en, '', collected);
      } else {
        Array.from((e.dataTransfer && e.dataTransfer.files) || []).forEach((f) => {
          collected.push({ file: f, path: f.webkitRelativePath || f.name });
        });
      }
      const transFiles = collected.filter((x) => /\.(txt|docx)$/i.test(x.file.name)).map((x) => x.file);
      const zipFiles = collected.filter((x) => /\.(zip|cbz)$/i.test(x.file.name)).map((x) => x.file);
      const imgEntries = collected.filter((x) => Parser.IMG_RE.test(x.file.name));
      if (transFiles.length) await ingestTranslationFiles(transFiles);
      if (zipFiles.length) await ingestRawZipFiles(zipFiles);
      if (imgEntries.length) ingestRawImageEntries(imgEntries, 'Dropped_Raw');
    });

    $('p-btn-demo').onclick = loadDemoDataset;
    $('p-btn-clear-all').onclick = () => {
      if (state.running) return notify('Hãy dừng tiến trình đang chạy trước.');
      if (!confirm('Xoá toàn bộ danh sách chương và thư mục ảnh Raw đã nạp?')) return;
      state.chapters = [];
      state.rawFolders.clear();
      state.activeChapterId = '';
      editModePages.clear();
      clearUrlCache();
      refreshAllViews();
      notify('Đã xoá danh sách chương & ảnh Raw.');
    };

    // Thao tác trên bảng chương
    $('p-sel-all').onclick = () => { state.chapters.forEach((c) => { c.selected = true; }); renderChapterTable(); updateBatchTargetUI(); };
    $('p-sel-none').onclick = () => { state.chapters.forEach((c) => { c.selected = false; }); renderChapterTable(); updateBatchTargetUI(); };
    $('p-sel-pending').onclick = () => { state.chapters.forEach((c) => { c.selected = c.status !== 'done'; }); renderChapterTable(); updateBatchTargetUI(); };

    $('p-chap-tbody').addEventListener('change', (e) => {
      if (e.target.classList.contains('p-chap-chk')) {
        const ch = state.chapters.find((c) => c.id === e.target.dataset.cid);
        if (ch) { ch.selected = e.target.checked; updateBatchTargetUI(); }
      } else if (e.target.classList.contains('vxp-raw-select')) {
        const ch = state.chapters.find((c) => c.id === e.target.dataset.rawCid);
        if (ch) {
          ch.matchedRawFolder = e.target.value || null;
          if (ch.id === state.activeChapterId) renderActiveChapterWorkspace();
        }
      }
    });
    $('p-chap-tbody').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-open-cid]');
      if (btn) selectActiveChapter(btn.dataset.openCid, true);
    });

    // ---- Bước 2: Nạp trước Ngữ cảnh & Series Bible ----
    ['p-series', 'p-notes', 'p-bible-summary', 'p-bible-chars', 'p-bible-glossary'].forEach((id) => {
      const el = $(id);
      if (el) el.addEventListener('input', pullBibleStateFromInputs);
    });

    $('p-btn-load-preset').onclick = () => {
      const key = $('p-ctx-preset').value;
      const list = Engine.listVisionBoxContexts();
      const hit = list.find((x) => x.key === key) || list[0];
      if (!hit) return notify('Kho Context hiện chưa có hồ sơ nào. Hãy nạp file .txt/.docx/.json bên cạnh.');
      try {
        const parsed = Engine.parseContextTextToBible(hit.text, hit.rawName);
        Engine.saveBibleState(parsed);
        syncBibleInputsFromState();
        notify(`Đã nạp trước ngữ cảnh: ${hit.rawName}`);
        appendLog(`📚 Đã nạp ngữ cảnh "${hit.rawName}" vào Series Bible.`);
      } catch (err) {
        notify('Lỗi nạp ngữ cảnh: ' + err.message, 3500);
      }
    };

    $('p-in-ctx-file').onchange = async (e) => {
      const f = e.target.files && e.target.files[0];
      if (!f) return;
      try {
        const text = await VB.file.read(f);
        const parsed = Engine.parseContextTextToBible(text, f.name);
        Engine.saveBibleState(parsed);
        syncBibleInputsFromState();
        // Đồng bộ luôn vào thư viện Context của VisionBox để chọn lại nhanh ở các tab khác
        if (VB.ctx && VB.ctx.libSave && !/\.json$/i.test(f.name)) {
          VB.ctx.libSave(Parser.stripExt(f.name), text, 'proofread');
        }
        notify(`Đã nạp ngữ cảnh từ file ${f.name}`);
        appendLog(`📄 Đã nạp file ngữ cảnh "${f.name}".`);
      } catch (err) {
        notify('Không đọc được file ngữ cảnh: ' + err.message, 3500);
      }
      e.target.value = '';
    };

    $('p-btn-save-lib').onclick = () => {
      pullBibleStateFromInputs();
      const txt = Engine.composeBibleTextForLibrary(state.bible);
      if (!txt) return notify('Series Bible đang trống, chưa có nội dung để lưu.');
      const name = (state.bible.seriesName || 'Series Bible') + ' (Hiệu đính)';
      VB.ctx.libSave(name, txt, 'proofread');
      VB.ctx.set(txt);
      refreshContextPresetDropdown(false);
      notify(`Đã lưu "${name}" vào Kho Context dùng chung!`);
    };

    $('p-btn-export-bible').onclick = () => {
      pullBibleStateFromInputs();
      const blob = new Blob([JSON.stringify(state.bible, null, 2)], { type: 'application/json;charset=utf-8' });
      VB.file.download(blob, VB.file.safeName(state.bible.seriesName || 'series_bible') + '_bible.json');
    };

    $('p-btn-clear-bible').onclick = () => {
      if (!confirm('Xoá trắng các ô Series Bible hiện tại?')) return;
      Engine.saveBibleState({ summary: '', characters: '', glossary: '', userNotes: '', sourceLabel: '' });
      syncBibleInputsFromState();
    };

    // Tra cứu chính chủ AniList / Jikan
    $('p-btn-lookup').onclick = async () => {
      const q = $('p-series').value.trim();
      if (!q) return notify('Hãy nhập tên bộ truyện vào ô Tên bộ truyện trước.');
      const sug = $('p-suggest');
      sug.innerHTML = '<span class="vbs-hint">⏳ Đang tra cứu dữ liệu nhân vật chính chủ…</span>';
      try {
        const items = await Engine.searchOfficialSeries(q);
        if (!items.length) {
          sug.innerHTML = '<span class="vbs-hint">Không tìm thấy kết quả khớp.</span>';
          return;
        }
        sug.innerHTML = items.map((it) => {
          const t = (it.title && (it.title.romaji || it.title.english || it.title.native)) || it.name || '';
          return `<button type="button" class="vx-chip" data-sid="${esc(it.id)}">${esc(t)}</button>`;
        }).join('');
      } catch (err) {
        sug.innerHTML = `<span class="vbs-hint" style="color:var(--bad)">Lỗi tra cứu: ${esc(err.message)}</span>`;
      }
    };

    $('p-suggest').addEventListener('click', async (e) => {
      const chip = e.target.closest('[data-sid]');
      if (!chip) return;
      try {
        notify('Đang tải hồ sơ nhân vật chính chủ…', 1500);
        const detail = await Engine.fetchOfficialSeries(chip.dataset.sid);
        const title = (detail.title && (detail.title.romaji || detail.title.english || detail.title.native)) || '';
        if (title) $('p-series').value = title;
        renderOfficialMetaBox();

        // Nếu cột nhân vật đang trống, điền sẵn danh sách tên chuẩn + giới tính
        if (!$('p-bible-chars').value.trim() && Array.isArray(detail.characters) && detail.characters.length) {
          $('p-bible-chars').value = detail.characters.slice(0, 30).map((c) =>
            `• ${c.name}${c.native ? ' (' + c.native + ')' : ''} | Giới tính: ${c.gender || 'Chưa rõ'} | Vai trò: ${c.role || 'Nhân vật'}`
          ).join('\n');
        }
        pullBibleStateFromInputs();
        notify('Đã nạp dữ liệu nhân vật chính chủ!');
      } catch (err) {
        notify('Lỗi tải chi tiết truyện: ' + err.message, 3500);
      }
    });

    $('p-meta-clear').onclick = () => {
      state.officialMeta = null;
      renderOfficialMetaBox();
    };

    // Pha A độc lập: AI Phân tích & Dựng Series Bible
    $('p-btn-build-bible').onclick = async () => {
      if (state.running) return;
      pullBibleStateFromInputs();
      const cfg = readConfigFromInputs();
      if ($('p-log')) $('p-log').hidden = false;
      setProgress(15, 'Đang phân tích mẫu thoại & xây dựng Series Bible…', true);
      syncRunningUI();
      try {
        await Engine.buildBibleFromChapters({
          cfg,
          seriesName: state.bible.seriesName,
          userNotes: state.bible.userNotes,
          chapters: state.chapters,
          onLog: (m) => appendLog(m)
        });
        syncBibleInputsFromState();
        setProgress(100, '✔ Đã tạo xong Series Bible! Bạn có thể kiểm tra/chỉnh sửa trước khi chạy Pha B.', true);
        notify('✔ Đã tạo/bổ sung Series Bible thành công!', 3500);
      } catch (err) {
        setProgress(0, '✘ ' + err.message, true);
        appendLog('✘ Lỗi tạo Series Bible: ' + err.message, 'bad');
        notify('Lỗi tạo Series Bible: ' + err.message, 4000);
      } finally {
        syncRunningUI();
      }
    };

    // ---- Bước 3: Cấu hình & Chạy Hiệu đính ----
    $('p-provider').onchange = () => {
      const cfg = readConfigFromInputs();
      toggleProviderBoxes(cfg.provider);
    };
    $('p-btn-keys').onclick = () => { if (VB.keyModal) VB.keyModal(); };

    ['p-model', 'p-oa-url', 'p-oa-key', 'p-oa-model', 'p-oa-proxy',
     'p-chap-from', 'p-chap-to', 'p-batch-pages', 'p-conc',
     'p-use-vision', 'p-use-style', 'p-rerun-done'].forEach((id) => {
      const el = $(id);
      if (el) el.addEventListener('change', () => { readConfigFromInputs(); updateBatchTargetUI(); });
    });

    $('p-chap-limit').addEventListener('input', () => {
      const cfg = readConfigFromInputs();
      syncLimitPresetChips(cfg.chapLimit);
      updateBatchTargetUI();
    });

    $('p-limit-presets').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-limit]');
      if (!btn) return;
      $('p-chap-limit').value = btn.dataset.limit;
      const cfg = readConfigFromInputs();
      syncLimitPresetChips(cfg.chapLimit);
      updateBatchTargetUI();
    });

    $('p-btn-oa-test').onclick = async () => {
      const btn = $('p-btn-oa-test');
      const old = btn.textContent;
      btn.disabled = true;
      btn.textContent = '⏳…';
      try {
        const cfg = readConfigFromInputs();
        const r = await Engine.testOpenAIConnection(cfg);
        notify(`✔ Kết nối thành công (${r.model}): "${r.text.slice(0, 30)}"`, 3500);
        appendLog(`🔌 Test OpenAI-Compatible OK (${r.model}).`, 'ok');
      } catch (err) {
        notify('✘ Kết nối thất bại: ' + err.message, 4200);
        appendLog('✘ Test OpenAI-Compatible lỗi: ' + err.message, 'bad');
      } finally {
        btn.disabled = false;
        btn.textContent = old;
      }
    };

    $('p-btn-run-current').onclick = () => {
      const chap = getActiveChapter();
      if (!chap) return notify('Hãy nạp ít nhất 1 chương trước.');
      executeBatchFlow([chap]);
    };

    $('p-btn-run-batch').onclick = () => {
      if (!state.chapters.length) return notify('Hãy nạp file bản dịch ở Bước 1 trước.');
      const cfg = readConfigFromInputs();
      const info = Engine.computeBatchTargets(state.chapters, cfg);
      if (!info.targets.length) {
        return notify('Không có chương nào khớp điều kiện chạy (kiểm tra ô tích chọn chương hoặc khoảng Từ chap → Đến chap).', 3800);
      }
      executeBatchFlow(info.targets);
    };

    $('p-btn-stop').onclick = () => {
      Engine.stopRunning();
      notify('Đang gửi tín hiệu dừng…');
    };

    $('p-btn-toggle-log').onclick = () => {
      const lg = $('p-log');
      if (lg) lg.hidden = !lg.hidden;
    };

    // ---- Thanh công cụ xem trước & xuất kết quả ----
    $('p-filter-seg').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-filter]');
      if (!btn) return;
      viewFilter = btn.dataset.filter;
      document.querySelectorAll('#p-filter-seg button').forEach((b) => b.classList.toggle('on', b === btn));
      renderActiveChapterWorkspace();
    });

    $('p-show-raw').onchange = () => {
      const cfg = readConfigFromInputs();
      if ($('p-results')) $('p-results').classList.toggle('vxp-hide-raw', !cfg.showRawLine);
    };

    $('p-out-bilingual').onchange = () => {
      readConfigFromInputs();
      updateSummaryBoxes();
    };

    $('p-font-dec').onclick = () => applyFontSize(contentFontSize - 1);
    $('p-font-inc').onclick = () => applyFontSize(contentFontSize + 1);

    $('p-btn-accept-all').onclick = () => {
      const chap = getActiveChapter();
      if (!chap) return;
      chap.pages.forEach((p) => p.lines.forEach((l) => { if (l.changed) l.keepOrig = false; }));
      renderChapterTabs();
      renderChapterTable();
      renderActiveChapterWorkspace();
      notify('Đã áp dụng toàn bộ câu AI hiệu đính cho chương này.');
    };

    $('p-btn-revert-all').onclick = () => {
      const chap = getActiveChapter();
      if (!chap) return;
      chap.pages.forEach((p) => p.lines.forEach((l) => { if (l.changed) l.keepOrig = true; }));
      renderChapterTabs();
      renderChapterTable();
      renderActiveChapterWorkspace();
      notify('Đã chuyển toàn bộ chương về bản dịch gốc nạp vào.');
    };

    $('p-btn-copy-chap').onclick = async () => {
      const chap = getActiveChapter();
      if (!chap) return;
      const bi = $('p-out-bilingual').checked;
      await VB.file.copy(Parser.serializeChapter(chap, { bilingual: bi, marker: '*' }));
    };

    $('p-btn-dl-txt').onclick = () => {
      const chap = getActiveChapter();
      if (!chap) return;
      const bi = $('p-out-bilingual').checked;
      const name = Parser.stripExt(chap.name || chap.fileName) + '_proofread';
      VB.file.saveAs(Parser.serializeChapter(chap, { bilingual: bi, marker: '*' }), 'txt', name);
    };

    $('p-btn-dl-docx').onclick = () => {
      const chap = getActiveChapter();
      if (!chap) return;
      const bi = $('p-out-bilingual').checked;
      const name = Parser.stripExt(chap.name || chap.fileName) + '_proofread';
      VB.file.saveAs(Parser.serializeChapter(chap, { bilingual: bi, marker: '*' }), 'docx', name);
    };

    $('p-btn-dl-zip').onclick = exportAllChaptersZip;

    $('p-copy-orig-all').onclick = () => VB.file.copy($('p-sum-orig').textContent || '');
    $('p-copy-rev-all').onclick = () => VB.file.copy($('p-sum-rev').textContent || '');

    // FAB nhảy trang & Lightbox
    $('p-fab-btn').onclick = (e) => {
      e.stopPropagation();
      $('p-fab-menu').classList.toggle('open');
    };
    $('p-fab-menu').addEventListener('click', (e) => {
      const item = e.target.closest('[data-jump-idx]');
      if (!item) return;
      const idx = item.dataset.jumpIdx;
      const card = document.getElementById(`p-page-card-${idx}`);
      if (card) card.scrollIntoView({ behavior: 'smooth', block: 'start' });
      $('p-fab-menu').classList.remove('open');
    });

    $('p-zoom-close').onclick = closeZoomModal;
    $('p-zoom-modal').addEventListener('click', (e) => {
      if (e.target === $('p-zoom-modal') || e.target === $('p-zoom-body')) closeZoomModal();
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') closeZoomModal();
    });
  }

  Proof.ui = {
    init,
    refreshAllViews,
    selectActiveChapter,
    loadDemoDataset
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
