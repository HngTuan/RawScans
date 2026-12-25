/* =============================================================================
 * vx-proof-parser.js — Module 1: Phân tích, Ghép Chương/Ảnh Raw & Xuất File
 *  - Hỗ trợ đọc .txt, .docx (đơn chương hoặc file gộp _TAT-CA.txt nhiều chương)
 *  - Tương thích mọi định dạng xuất của Dịch manga, Dịch hàng loạt & MangaProof
 *  - Tự động ghép thư mục/ZIP ảnh Raw theo số chương + khớp ảnh 4 tầng thông minh
 * ========================================================================== */
(function () {
  'use strict';
  const VB = (window.VBS = window.VBS || {});
  const Proof = (VB.proof = VB.proof || {});

  const IMG_RE = /\.(jpe?g|png|webp|bmp|gif|avif)$/i;
  const PAGE_EQ_RE = /^===\s*(?:Image|Img|Ảnh|Hình|Trang|Page)\s*(\d+)\s*[:\-–—]\s*(.+?)\s*===$/i;
  const CHAP_EQ_RE = /^===\s*(.+?)\s*===$/;
  const PAGE_BR_RE = /^\[\s*(?:Trang|Page|Ảnh|Image)\s*([^\—\-\–:\]]+?)(?:\s*[—\-–:]\s*([^\]]*))?\]$/i;
  const EMPTY_RE = /^\(\s*(?:không có chữ|no text|trống|blank)\s*\)$/i;
  const CJK_JOIN_RE = /([\u3000-\u303f\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff\uff01-\uff60])\s+([\u3000-\u303f\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff\uff01-\uff60])/g;

  const pad2 = (n) => String(n).padStart(2, '0');
  const oneLine = (s) => String(s || '').replace(/[\r\n\t]+/g, ' ').replace(/ {2,}/g, ' ').trim();
  const stripExt = (s) => String(s || '').replace(/\.[a-z0-9]{2,5}$/i, '');
  const uid = () => 'ch_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7);

  function extractChapterNumber(str) {
    if (!str) return null;
    const s = String(str);
    const m = s.match(/(?:chap(?:ter)?|chương|chuong|ep(?:isode)?|tập|tap|ch\.?)\s*[-_.:#]*\s*0*(\d+(?:\.\d+)?)/i);
    if (m) return m[1];
    const fb = stripExt(s).match(/(?:^|[\s_\-/])0*(\d+(?:\.\d+)?)\s*$/);
    return fb ? fb[1] : null;
  }

  function guessSeriesName(headerTitle, fileName) {
    const raw = String(headerTitle || stripExt(fileName) || '').replace(/^===\s*|\s*===$/g, '').trim();
    if (!raw) return '';
    const cleaned = raw
      .split(/\s*(?:[-–—/|:]\s*)?(?:chap(?:ter)?|chương|chuong|ep(?:isode)?|ch\.?)\s*[-_.:#]*\s*\d+/i)[0]
      .replace(/_proofread$|_TAT-CA$/i, '')
      .trim();
    return cleaned || raw;
  }

  function numStem(fileName) {
    const st = stripExt(String(fileName || '').split('/').pop());
    const m = st.match(/(\d+)(?!.*\d)/);
    return m ? String(parseInt(m[1], 10)) : null;
  }

  /**
   * Phân tích 1 văn bản (.txt / .docx) thành mảng 1 hoặc NHIỀU chương
   * (hỗ trợ cả file gộp _TAT-CA.txt có nhiều dòng === Chapter XX ===).
   */
  function parseTransDocument(text, fileName, marker) {
    const mk = marker || '*';
    const rawLines = String(text || '').replace(/\r\n?/g, '\n').split('\n');
    const rawChaps = [];
    let curChap = null;

    for (let i = 0; i < rawLines.length; i++) {
      const t = rawLines[i].trim();
      if (!t) {
        if (curChap) curChap.lines.push('');
        continue;
      }
      if (PAGE_EQ_RE.test(t)) {
        if (!curChap) curChap = { title: stripExt(fileName || 'Chapter'), lines: [] };
        curChap.lines.push(t);
        continue;
      }
      const cm = CHAP_EQ_RE.exec(t);
      if (cm) {
        if (curChap && curChap.lines.some((x) => x.trim())) rawChaps.push(curChap);
        curChap = { title: cm[1].trim(), lines: [] };
        continue;
      }
      if (!curChap) curChap = { title: stripExt(fileName || 'Chapter'), lines: [] };
      curChap.lines.push(t);
    }
    if (curChap && curChap.lines.some((x) => x.trim())) rawChaps.push(curChap);
    if (!rawChaps.length) return [];

    const multi = rawChaps.length > 1;
    return rawChaps.map((rc, idx) => buildParsedChapter(rc.title, rc.lines, multi ? `${rc.title}.txt` : (fileName || `${rc.title}.txt`), mk, idx));
  }

  function buildParsedChapter(title, lines, fileName, mk, orderIdx) {
    const pages = [];
    let currentPage = null;
    let lineCounter = 0;

    const ensurePage = () => {
      if (!currentPage) {
        const no = pad2(pages.length + 1);
        currentPage = {
          no: pages.length + 1,
          pageNum: no,
          imgName: `${no}.png`,
          marker: `[Trang ${no} — ${no}.png]`,
          isEmpty: false,
          status: 'idle',
          error: '',
          lines: []
        };
        pages.push(currentPage);
      }
    };

    for (let i = 0; i < lines.length; i++) {
      const trimmed = String(lines[i] || '').trim();
      if (!trimmed) continue;

      let pm = PAGE_BR_RE.exec(trimmed);
      let eqm = !pm ? PAGE_EQ_RE.exec(trimmed) : null;
      if (pm || eqm) {
        const pNumRaw = (pm ? pm[1] : eqm[1]).trim();
        const pNo = parseInt(pNumRaw, 10) || (pages.length + 1);
        const pNum = pad2(pNo);
        const img = ((pm ? pm[2] : eqm[2]) || '').trim() || `${pNum}.png`;
        currentPage = {
          no: pNo,
          pageNum: pNum,
          imgName: img,
          marker: `[Trang ${pNum} — ${img}]`,
          isEmpty: false,
          status: 'idle',
          error: '',
          lines: []
        };
        pages.push(currentPage);
        continue;
      }

      ensurePage();

      if (EMPTY_RE.test(trimmed)) {
        currentPage.isEmpty = true;
        continue;
      }

      // Dòng raw bắt đầu bằng *
      if (mk && trimmed.startsWith(mk) && trimmed.length > mk.length) {
        let rawBody = oneLine(trimmed.slice(mk.length));
        // Gom các dòng raw bị rớt xuống hàng ngay liền sau (trước dòng trống)
        while (i + 1 < lines.length && lines[i + 1].trim() && !PAGE_BR_RE.test(lines[i + 1].trim()) && !PAGE_EQ_RE.test(lines[i + 1].trim())) {
          const nxt = lines[i + 1].trim();
          if (nxt.startsWith(mk)) break;
          rawBody = (rawBody + ' ' + oneLine(nxt)).replace(CJK_JOIN_RE, '$1$2');
          i++;
        }
        const prev = currentPage.lines[currentPage.lines.length - 1];
        if (prev && !prev.origRaw) {
          prev.origRaw = rawBody;
        } else {
          lineCounter++;
          currentPage.lines.push({
            id: `L${lineCounter}`,
            origVi: '',
            origRaw: rawBody,
            revisedVi: '',
            reason: '',
            changed: false,
            keepOrig: false
          });
        }
        continue;
      }

      // Dòng bản dịch nạp vào; nhìn trước dòng kế tiếp xem có *raw đi kèm không
      const cleanVi = oneLine(trimmed.replace(/^\s*\d+\s*[.)\]:]\s+/, '') || trimmed);
      let rawText = '';
      let j = i + 1;
      while (j < lines.length && !lines[j].trim()) j++;
      if (j < lines.length) {
        const peek = lines[j].trim();
        if (mk && peek.startsWith(mk) && peek.length > mk.length) {
          rawText = oneLine(peek.slice(mk.length));
          i = j;
          // Nếu bản cũ bị rớt dòng raw ngay sát dưới không có dòng trống
          while (i + 1 < lines.length && lines[i + 1].trim() && !PAGE_BR_RE.test(lines[i + 1].trim()) && !PAGE_EQ_RE.test(lines[i + 1].trim())) {
            const cont = lines[i + 1].trim();
            if (cont.startsWith(mk)) break;
            rawText = (rawText + ' ' + oneLine(cont)).replace(CJK_JOIN_RE, '$1$2');
            i++;
          }
        }
      }

      lineCounter++;
      currentPage.lines.push({
        id: `L${lineCounter}`,
        origVi: trimmed,
        origRaw: rawText,
        revisedVi: trimmed,
        reason: '',
        changed: false,
        keepOrig: false
      });
      currentPage.isEmpty = false;
    }

    pages.forEach((p) => { if (!p.lines.length) p.isEmpty = true; });

    const cleanTitle = String(title || stripExt(fileName) || `Chapter ${orderIdx + 1}`).replace(/^===\s*|\s*===$/g, '').trim();
    const chapNum = extractChapterNumber(cleanTitle) || extractChapterNumber(fileName);
    return {
      id: uid(),
      name: cleanTitle,
      fileName: /\.txt$/i.test(fileName) ? fileName : `${cleanTitle}.txt`,
      chapNum,
      headerTitle: `=== ${cleanTitle} ===`,
      seriesGuess: guessSeriesName(cleanTitle, fileName),
      pages,
      totalLines: lineCounter,
      matchedRawFolder: null,
      selected: true,
      status: 'idle', // idle | processing | done | error
      error: ''
    };
  }

  /** Xuất 1 chương về chuẩn văn bản VisionBox */
  function serializeChapter(chap, opts) {
    const o = Object.assign({ bilingual: true, marker: '*' }, opts || {});
    const mk = o.marker || '*';
    const out = [`=== ${chap.name || stripExt(chap.fileName)} ===`, ''];
    for (const page of chap.pages) {
      out.push(page.marker || `[Trang ${page.pageNum} — ${page.imgName}]`);
      if (!page.lines.length) {
        out.push('(không có chữ)');
        out.push('');
        continue;
      }
      for (const line of page.lines) {
        const finalVi = oneLine(line.keepOrig ? line.origVi : (line.revisedVi || line.origVi)) || '⟨trống⟩';
        out.push(finalVi);
        if (o.bilingual && line.origRaw) {
          out.push(mk + oneLine(line.origRaw));
        }
        if (o.bilingual) out.push('');
      }
      out.push('');
    }
    return out.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n';
  }

  function serializeAllChapters(chapters, opts) {
    return (chapters || []).map((c) => serializeChapter(c, opts)).join('\n').trim() + '\n';
  }

  /* ========================== QUẢN LÝ & GHÉP ẢNH RAW ========================== */
  function createRawFolderRecord(folderName) {
    return {
      folderName,
      chapNum: extractChapterNumber(folderName),
      byLower: new Map(),
      byStem: new Map(),
      byNum: new Map(),
      sorted: []
    };
  }

  function registerRawImage(rawFoldersMap, folderName, fileName, blob) {
    if (!IMG_RE.test(fileName) || fileName.startsWith('.')) return false;
    if (!rawFoldersMap.has(folderName)) {
      rawFoldersMap.set(folderName, createRawFolderRecord(folderName));
    }
    const rec = rawFoldersMap.get(folderName);
    const lower = fileName.toLowerCase();
    const entry = { name: fileName, blob };
    rec.byLower.set(lower, entry);
    rec.byStem.set(stripExt(lower), entry);
    const ns = numStem(fileName);
    if (ns && !rec.byNum.has(ns)) rec.byNum.set(ns, entry);
    return true;
  }

  function finalizeRawFolders(rawFoldersMap) {
    const coll = VB.coll || new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
    for (const rec of rawFoldersMap.values()) {
      rec.sorted = Array.from(rec.byLower.values()).sort((a, b) => coll.compare(a.name, b.name));
    }
  }

  /** Ghép tự động chương dịch với thư mục ảnh Raw tương ứng */
  function autoMatchChaptersToRaw(chapters, rawFoldersMap) {
    const folders = Array.from(rawFoldersMap.values());
    if (!folders.length || !chapters.length) return;

    // Trường hợp đặc biệt: 1 chương + 1 thư mục Raw duy nhất -> ghép thẳng
    if (chapters.length === 1 && folders.length === 1 && !chapters[0].matchedRawFolder) {
      chapters[0].matchedRawFolder = folders[0].folderName;
      return;
    }

    const norm = (s) => stripExt(String(s || '')).toLowerCase().replace(/[\s_\-/]+/g, ' ').trim();
    for (const chap of chapters) {
      if (chap.matchedRawFolder && rawFoldersMap.has(chap.matchedRawFolder)) continue;
      const cNorm = norm(chap.name);
      const cNum = chap.chapNum != null ? parseFloat(chap.chapNum) : NaN;

      // 1. Khớp tên thư mục gần giống
      let hit = folders.find((f) => {
        const fNorm = norm(f.folderName);
        return fNorm === cNorm || (fNorm.length > 3 && cNorm.includes(fNorm)) || (cNorm.length > 3 && fNorm.includes(cNorm));
      });
      // 2. Khớp số chương chính xác (011 == 11, 11.5 == 11.5)
      if (!hit && !Number.isNaN(cNum)) {
        hit = folders.find((f) => f.chapNum != null && parseFloat(f.chapNum) === cNum);
      }
      if (hit) chap.matchedRawFolder = hit.folderName;
    }
  }

  /** Khớp ảnh Raw 4 tầng cho từng trang (chấp nhận lệch đuôi .jpg/.png/.webp hoặc 1.png vs 001.png) */
  function resolvePageImageEntry(folderRec, page, pageIndex) {
    if (!folderRec) return null;
    const rawName = String(page.imgName || '').split('/').pop().trim();
    const lower = rawName.toLowerCase();
    if (lower && folderRec.byLower.has(lower)) return folderRec.byLower.get(lower);
    const stem = stripExt(lower);
    if (stem && folderRec.byStem.has(stem)) return folderRec.byStem.get(stem);
    const ns = numStem(rawName) || (page.pageNum ? String(parseInt(page.pageNum, 10)) : null);
    if (ns && folderRec.byNum.has(ns)) return folderRec.byNum.get(ns);
    if (pageIndex >= 0 && pageIndex < folderRec.sorted.length) return folderRec.sorted[pageIndex];
    return null;
  }

  /** Đọc đệ quy thư mục kéo-thả */
  function readDroppedEntry(entry, prefix, out) {
    return new Promise((res) => {
      if (entry.isFile) {
        entry.file((f) => { out.push({ file: f, path: prefix + f.name }); res(); }, () => res());
      } else if (entry.isDirectory) {
        const rd = entry.createReader(), all = [];
        const next = () => rd.readEntries(async (ents) => {
          if (!ents.length) {
            for (const ch of all) await readDroppedEntry(ch, prefix + entry.name + '/', out);
            res();
          } else {
            all.push(...ents);
            next();
          }
        }, () => res());
        next();
      } else res();
    });
  }

  const DEMO_CHAP_11 = `=== EIYUU SHOUJO TO NOROWARE NO GIN HIME - Chapter 11 ===

[Trang 01 — 01.jpg]
Thiếu nữ anh hùng và Nàng công chúa bạc bị nguyền rủa
*英雄少女と呪われの銀姫

Tập 11: “Thiên tai” ập đến
*Episode.11 “天災”襲来

Ta đang định ăn trái tim của con rồng đó đây.
*ドラゴンの心臓を喰ってやろうと思ってんだ

[Trang 03 — 03.jpg]
Có mệnh lệnh truyền xuống rằng: Hãy đoạt lấy "Cổ vật" được cho là sẽ truyền đến tay Đô đốc.
*アドミラルに伝わると言われている“古代遺物”を手に入れよ との指令が下っています

[Trang 06 — 06.jpg]
(không có chữ)

[Trang 15 — 15.jpg]
Em nghe chị Anastasia nói là nếu cứ mặc kệ Nafuka-san thì chị ấy sẽ làm việc suốt 2 ngày liền mà không ăn uống gì cả.
*ナフカさんを放っておいたら丸2日ぐらい何も食べないで作業するってアナスタシアさんから聞いたんです

...Vậy chị nhận nhé.
*…ありがたくもらうよ

Chị phải nghỉ ngơi đi chứ! Chị sẽ đổ bệnh mất đấy.
*ちゃんと休んでください！身体壊しますよ

[Trang 17 — 17.jpg]
...Anh thực sự rất yêu thích việc làm ma đạo cụ nhỉ.
*…本当に好きなのね 魔導具に携わることが

[Trang 29 — 29.jpg]
…Naphka không đến đây vì muốn được anh công nhận đâu.
*…ナフカは別にあなたに認めてもらいたくてここまで来たんじゃない`;

  Proof.parser = {
    IMG_RE,
    oneLine,
    stripExt,
    extractChapterNumber,
    guessSeriesName,
    parseTransDocument,
    serializeChapter,
    serializeAllChapters,
    registerRawImage,
    finalizeRawFolders,
    autoMatchChaptersToRaw,
    resolvePageImageEntry,
    readDroppedEntry,
    DEMO_CHAP_11
  };
})();
