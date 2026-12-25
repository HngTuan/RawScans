/* =============================================================================
 * vx-proof-engine.js — Module 2: Ngữ cảnh nạp trước, Series Bible & Engine AI Hiệu đính
 *  - Hỗ trợ song song 2 nguồn AI: Gemini Multi-Key Pool (VisionBox) & OpenAI-Compatible API
 *  - Nạp trước ngữ cảnh từ Kho Context 8 phần của VisionBox hoặc file .txt/.md/.docx/.json
 *  - Tách rời 2 pha độc lập: (A) Phân tích/Bổ sung Series Bible · (B) Hiệu đính (1 trang / 1 tab / N chương)
 *  - Tích hợp timeout chống treo, worker đa luồng và giới hạn số chap thực hiện (chapLimit)
 * ========================================================================== */
(function () {
  'use strict';
  const VB = (window.VBS = window.VBS || {});
  const Proof = (VB.proof = VB.proof || {});
  const Parser = Proof.parser;

  const LS_CFG = 'vx_proof_cfg_v1';
  const LS_BIBLE = 'vx_proof_bible_v1';
  const LEGACY_CFG = 'mangaproof_api_config_v1';

  const DEFAULT_CFG = {
    provider: 'gemini', // 'gemini' | 'openai'
    geminiModel: '',
    oaBaseUrl: 'https://api-a6api.asia/v1',
    oaKey: '',
    oaModel: 'gpt-5.2-sol',
    oaProxy: '',
    batchPages: 6,
    conc: 'auto',
    chapLimit: 0, // 0 = tất cả chương đủ điều kiện; >0 = giới hạn số chương chạy mỗi đợt
    chapFrom: '',
    chapTo: '',
    rerunDone: false,
    useVision: false,
    useStyle: true,
    bilingualOut: true,
    showRawLine: true
  };

  /* ========================== STATE DÙNG CHUNG ========================== */
  const state = (Proof.state = Proof.state || {
    running: false,
    stage: '',
    abortCtrl: null,
    chapters: [],
    rawFolders: new Map(),
    activeChapterId: '',
    officialMeta: null,
    bible: {
      seriesName: '',
      userNotes: '',
      summary: '',
      characters: '',
      glossary: '',
      sourceLabel: ''
    }
  });

  /* ========================== CẤU HÌNH & LƯU TRỮ ========================== */
  function loadConfig() {
    let saved = null;
    try { saved = JSON.parse(localStorage.getItem(LS_CFG) || 'null'); } catch (_) {}
    if (!saved) {
      // Tự động kế thừa cấu hình cũ từ bản MangaProof nếu có
      try {
        const leg = JSON.parse(localStorage.getItem(LEGACY_CFG) || 'null');
        if (leg && (leg.apiKey || leg.baseUrl)) {
          saved = {
            provider: (VB.keys && VB.keys.load().length) ? 'gemini' : 'openai',
            oaBaseUrl: leg.baseUrl || DEFAULT_CFG.oaBaseUrl,
            oaKey: leg.apiKey || '',
            oaModel: leg.model || DEFAULT_CFG.oaModel,
            oaProxy: leg.corsProxy || '',
            useVision: !!leg.useVision
          };
        }
      } catch (_) {}
    }
    return Object.assign({}, DEFAULT_CFG, saved || {});
  }

  function saveConfig(patch) {
    const next = Object.assign(loadConfig(), patch || {});
    try { localStorage.setItem(LS_CFG, JSON.stringify(next)); } catch (_) {}
    return next;
  }

  function loadSavedBible() {
    try {
      const b = JSON.parse(localStorage.getItem(LS_BIBLE) || 'null');
      if (b && typeof b === 'object') {
        Object.assign(state.bible, {
          seriesName: String(b.seriesName || ''),
          userNotes: String(b.userNotes || ''),
          summary: String(b.summary || ''),
          characters: String(b.characters || ''),
          glossary: String(b.glossary || ''),
          sourceLabel: String(b.sourceLabel || '')
        });
      }
    } catch (_) {}
    return state.bible;
  }

  function saveBibleState(patch) {
    if (patch && typeof patch === 'object') Object.assign(state.bible, patch);
    try { localStorage.setItem(LS_BIBLE, JSON.stringify(state.bible)); } catch (_) {}
    return state.bible;
  }

  /* ========================== NẠP TRƯỚC NGỮ CẢNH & SERIES BIBLE ========================== */
  function strVal(v) {
    if (v == null) return '';
    if (typeof v === 'string') return v.trim();
    if (Array.isArray(v)) return v.map(strVal).filter(Boolean).join('\n');
    return JSON.stringify(v, null, 2);
  }

  /**
   * Chuyển đổi hồ sơ ngữ cảnh (JSON Series Bible, Hồ sơ Context 8 phần của VisionBox,
   * hoặc file .txt/.md/.docx tự do) sang cấu trúc 3 trụ cột Series Bible mà không làm rơi chi tiết.
   */
  function parseContextTextToBible(rawText, label) {
    const text = String(rawText || '').trim();
    if (!text) throw new Error('Nội dung ngữ cảnh trống.');

    // 1. Trường hợp file JSON Series Bible
    if (text.startsWith('{') && text.endsWith('}')) {
      try {
        const j = JSON.parse(text);
        if (j && (j.summary !== undefined || j.characters !== undefined || j.glossary !== undefined)) {
          return {
            seriesName: strVal(j.seriesName) || state.bible.seriesName,
            userNotes: strVal(j.userNotes) || state.bible.userNotes,
            summary: strVal(j.summary),
            characters: strVal(j.characters),
            glossary: strVal(j.glossary),
            sourceLabel: label || 'JSON Series Bible'
          };
        }
      } catch (_) {}
    }

    // 2. Trường hợp Hồ sơ Context 8 phần của VisionBox (=== PHẦN 1... === hoặc ## 1. / ## PHẦN 1)
    const secRe = /^(?:={2,}\s*PHẦN\s*(\d+)\s*[:\-–—]\s*([^=\n]+?)\s*={2,}|#{1,3}\s*(?:PHẦN\s*)?(\d+)[.:)\-–—]\s*(.+))$/gim;
    const matches = [];
    let m;
    while ((m = secRe.exec(text)) !== null) {
      matches.push({
        num: parseInt(m[1] || m[3], 10),
        title: (m[2] || m[4] || '').trim(),
        start: m.index,
        bodyStart: m.index + m[0].length
      });
    }

    if (matches.length >= 2) {
      const sumParts = [], charParts = [], glosParts = [];
      let detectedSeries = '';
      const preamble = text.slice(0, matches[0].start).trim();
      if (preamble) {
        const sm = preamble.match(/(?:Tác phẩm|Tên truyện|Series|Title)\s*[:\-–—]\s*(.+)/i);
        if (sm) detectedSeries = sm[1].replace(/[*#`]/g, '').trim();
      }

      for (let i = 0; i < matches.length; i++) {
        const cur = matches[i];
        const end = i + 1 < matches.length ? matches[i + 1].start : text.length;
        const body = text.slice(cur.bodyStart, end).trim();
        if (!body) continue;
        const block = `[${cur.num}. ${cur.title}]\n${body}`;

        if (!detectedSeries && cur.num === 1) {
          const sm = body.match(/(?:Tên(?:\s+tác\s+phẩm|\s+truyện)?|Tựa\s+đề|Series)\s*[:\-–—]\s*([^\n]+)/i);
          if (sm) detectedSeries = sm[1].replace(/^[\s*\-•]+|[*`]+$/g, '').trim();
        }

        if ([1, 2, 6].includes(cur.num) || /tổng quan|bối cảnh|tóm tắt|cốt truyện|văn phong|giọng điệu/i.test(cur.title)) {
          sumParts.push(block);
        } else if ([3, 4, 7].includes(cur.num) || /nhân vật|xưng hô|quan hệ|giọng nói/i.test(cur.title)) {
          charParts.push(block);
        } else {
          glosParts.push(block);
        }
      }

      return {
        seriesName: detectedSeries || state.bible.seriesName,
        userNotes: state.bible.userNotes,
        summary: sumParts.join('\n\n'),
        characters: charParts.join('\n\n'),
        glossary: glosParts.join('\n\n'),
        sourceLabel: label || 'Hồ sơ Context VisionBox'
      };
    }

    // 3. Văn bản ngữ cảnh tự do: tách thông minh nếu có tiêu đề con, ngược lại giữ nguyên toàn bộ
    return {
      seriesName: state.bible.seriesName || Parser.stripExt(label || ''),
      userNotes: state.bible.userNotes,
      summary: text,
      characters: state.bible.characters || '',
      glossary: state.bible.glossary || '',
      sourceLabel: label || 'Ngữ cảnh văn bản'
    };
  }

  function listVisionBoxContexts() {
    const out = [];
    const active = VB.ctx && VB.ctx.get ? String(VB.ctx.get() || '').trim() : '';
    if (active) {
      out.push({
        key: '__active__',
        name: `⚡ Ngữ cảnh hiện hành (${active.length.toLocaleString('vi-VN')} ký tự)`,
        rawName: 'Ngữ cảnh hiện hành',
        text: active
      });
    }
    const lib = (VB.ctx && VB.ctx.libList ? VB.ctx.libList() : []) || [];
    lib.forEach((it, idx) => {
      out.push({
        key: `lib_${idx}`,
        name: `📚 ${it.name} (${it.text.length.toLocaleString('vi-VN')} ký tự)`,
        rawName: it.name,
        text: it.text
      });
    });
    return out;
  }

  function composeBibleTextForLibrary(bible) {
    const b = bible || state.bible;
    const chunks = [];
    if (b.seriesName) chunks.push(`# Hồ sơ Hiệu đính & Ngữ cảnh: ${b.seriesName}`);
    if (b.userNotes) chunks.push(`Ghi chú biên tập: ${b.userNotes}`);
    if (b.summary) chunks.push(`=== PHẦN 1: BỐI CẢNH & ĐỊNH HƯỚNG VĂN PHONG ===\n${b.summary.trim()}`);
    if (b.characters) chunks.push(`=== PHẦN 3: NHÂN VẬT & MA TRẬN XƯNG HÔ ===\n${b.characters.trim()}`);
    if (b.glossary) chunks.push(`=== PHẦN 5: TÊN RIÊNG & THUẬT NGỮ CHUẨN ===\n${b.glossary.trim()}`);
    return chunks.join('\n\n').trim();
  }

  function composeBiblePromptBlock(bible) {
    const b = bible || state.bible;
    const hasAny = b.seriesName || b.userNotes || b.summary || b.characters || b.glossary;
    if (!hasAny) return '(Chưa có Series Bible nạp trước — hãy tự suy luận xưng hô và thuật ngữ nhất quán dựa trên văn cảnh và câu gốc *RAW).';
    const lines = ['=== NGỮ CẢNH & SERIES BIBLE (BẮT BUỘC TUÂN THỦ TUYỆT ĐỐI) ==='];
    if (b.seriesName) lines.push(`• Tác phẩm: ${b.seriesName}`);
    if (b.userNotes) lines.push(`• Yêu cầu biên tập ưu tiên cao nhất: ${b.userNotes}`);
    if (b.summary) lines.push(`\n[BỐI CẢNH & VĂN PHONG]\n${b.summary.trim()}`);
    if (b.characters) lines.push(`\n[NHÂN VẬT & QUY TẮC XƯNG HÔ 2 CHIỀU]\n${b.characters.trim()}`);
    if (b.glossary) lines.push(`\n[TÊN RIÊNG & THUẬT NGỮ CHUẨN HÓA]\n${b.glossary.trim()}`);
    return lines.join('\n');
  }

  /* ========================== TRA CỨU DỮ LIỆU CHÍNH CHỦ (/api/search, /api/series) ========================== */
  async function searchOfficialSeries(query) {
    const q = String(query || '').trim();
    if (!q) return [];
    const r = await fetch(`/api/search?q=${encodeURIComponent(q)}&limit=6`);
    if (!r.ok) throw new Error(`Tra cứu HTTP ${r.status}`);
    const d = await r.json();
    return Array.isArray(d.items) ? d.items : [];
  }

  async function fetchOfficialSeries(id) {
    const r = await fetch(`/api/series?id=${encodeURIComponent(id)}`);
    if (!r.ok) throw new Error(`Tải thông tin truyện HTTP ${r.status}`);
    const d = await r.json();
    state.officialMeta = d;
    return d;
  }

  function formatOfficialMetaHint(meta) {
    if (!meta) return '';
    const lines = [];
    const title = (meta.title && (meta.title.romaji || meta.title.english || meta.title.native)) || meta.name || '';
    if (title) lines.push(`Tựa chính thức: ${title}${meta.title && meta.title.native ? ' (' + meta.title.native + ')' : ''}`);
    if (Array.isArray(meta.genres) && meta.genres.length) lines.push(`Thể loại: ${meta.genres.join(', ')}`);
    const chars = Array.isArray(meta.characters) ? meta.characters.slice(0, 35) : [];
    if (chars.length) {
      lines.push('Bảng nhân vật chính chủ (Tên chuẩn | Tên gốc | Giới tính | Vai trò):');
      chars.forEach((c) => {
        lines.push(`- ${c.name || ''}${c.native ? ' (' + c.native + ')' : ''} | Giới tính: ${c.gender || 'Chưa rõ'} | Vai trò: ${c.role || ''}`);
      });
    }
    return lines.join('\n');
  }

  /* ========================== AI CLIENT HỢP NHẤT (GEMINI POOL + OPENAI-COMPATIBLE) ========================== */
  function extractJsonSafe(text) {
    if (!text) throw new Error('AI trả về nội dung rỗng.');
    const fence = String(text).match(/```(?:json)?\s*([\s\S]*?)```/i);
    const cand = (fence ? fence[1] : String(text)).trim();
    try {
      return JSON.parse(cand);
    } catch (_) {
      const sObj = cand.indexOf('{'), eObj = cand.lastIndexOf('}');
      if (sObj !== -1 && eObj > sObj) {
        return JSON.parse(cand.slice(sObj, eObj + 1));
      }
      throw new Error('Không thể đọc JSON từ phản hồi AI: ' + cand.slice(0, 140));
    }
  }

  function buildOpenAIEndpoint(cfg) {
    const base = String(cfg.oaBaseUrl || DEFAULT_CFG.oaBaseUrl).trim().replace(/\/+$/, '');
    const full = /\/chat\/completions$/i.test(base) ? base : `${base}/chat/completions`;
    const proxy = String(cfg.oaProxy || '').trim();
    return proxy ? proxy + full : full;
  }

  async function fetchOpenAIWithTimeout(cfg, messages, signal, timeoutMs) {
    const key = String(cfg.oaKey || '').trim();
    if (!key) throw new Error('Chưa nhập API Key cho OpenAI-Compatible API.');
    const ctrl = new AbortController();
    let timedOut = false;
    const onAbort = () => ctrl.abort();
    if (signal) {
      if (signal.aborted) ctrl.abort();
      else signal.addEventListener('abort', onAbort, { once: true });
    }
    const tm = setTimeout(() => { timedOut = true; ctrl.abort(); }, timeoutMs || 75000);
    try {
      const res = await fetch(buildOpenAIEndpoint(cfg), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${key}`
        },
        body: JSON.stringify({
          model: String(cfg.oaModel || DEFAULT_CFG.oaModel).trim() || 'gpt-5.2-sol',
          messages,
          temperature: 0.2
        }),
        signal: ctrl.signal
      });
      const raw = await res.text();
      if (!res.ok) throw new Error(`HTTP ${res.status}: ${raw.slice(0, 220) || res.statusText}`);
      let data = null;
      try { data = JSON.parse(raw); } catch (_) { throw new Error('Phản hồi API không phải JSON hợp lệ.'); }
      const content = data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
      if (!content) throw new Error('API không trả về choices[0].message.content.');
      return {
        text: Array.isArray(content) ? content.map((p) => p.text || '').join('') : String(content),
        model: data.model || cfg.oaModel
      };
    } catch (e) {
      if (signal && signal.aborted) throw new Error('Đã dừng');
      if (timedOut) throw new Error(`Quá thời gian phản hồi API (${Math.round((timeoutMs || 75000) / 1000)}s)`);
      if (e.name === 'AbortError') throw new Error('Đã dừng');
      throw e;
    } finally {
      clearTimeout(tm);
      if (signal) signal.removeEventListener('abort', onAbort);
    }
  }

  async function encodeVisionBlobs(blobs) {
    if (!blobs || !blobs.length || !VB.img || !VB.img.parts) return [];
    const out = [];
    for (const item of blobs) {
      try {
        const parts = await VB.img.parts(item.blob, 840, false, false);
        if (parts && parts[0]) {
          out.push({ label: item.label || '', mime: parts.mime || 'image/webp', b64: parts[0] });
        }
      } catch (_) {}
    }
    return out;
  }

  /**
   * Gọi AI thống nhất cho cả Gemini Pool và OpenAI-Compatible API
   */
  async function callAI(opts) {
    const cfg = opts.cfg || loadConfig();
    const imgs = opts.visionBlobs && opts.visionBlobs.length ? await encodeVisionBlobs(opts.visionBlobs) : [];

    if (cfg.provider === 'openai') {
      let userContent = opts.userPrompt;
      if (imgs.length) {
        userContent = [{ type: 'text', text: opts.userPrompt }];
        for (const im of imgs) {
          userContent.push({
            type: 'image_url',
            image_url: { url: `data:${im.mime};base64,${im.b64}` }
          });
        }
      }
      const r = await fetchOpenAIWithTimeout(
        cfg,
        [
          { role: 'system', content: opts.systemPrompt },
          { role: 'user', content: userContent }
        ],
        opts.signal,
        opts.timeoutMs || 75000
      );
      return { data: extractJsonSafe(r.text), model: r.model };
    }

    // Mặc định: Gemini Multi-Key Pool của VisionBox
    if (!VB.keys || !VB.keys.load().length) {
      throw new Error('Chưa có Gemini API Key. Hãy bấm nút "🔑 Thêm API key" ở thanh trên (hoặc đổi Nguồn AI sang OpenAI-Compatible).');
    }
    const parts = [{ text: `${opts.systemPrompt}\n\n${opts.userPrompt}` }];
    for (const im of imgs) {
      if (im.label) parts.push({ text: `[Ảnh Raw đối chiếu: ${im.label}]` });
      parts.push({ inline_data: { mime_type: im.mime, data: im.b64 } });
    }
    const r = await VB.gemini.call(
      cfg.geminiModel || (VB.models && VB.models.preferred && VB.models.preferred[0]) || 'gemini-2.5-flash',
      parts,
      {
        json: true,
        schema: opts.schema || null,
        temperature: 0.2,
        maxTokens: opts.maxTokens || 12288,
        fast: !!opts.fast,
        signal: opts.signal,
        timeoutMs: opts.timeoutMs || 75000,
        onNote: opts.onLog
      }
    );
    return { data: extractJsonSafe(r.text), model: r.model };
  }

  async function testOpenAIConnection(customCfg) {
    const cfg = Object.assign(loadConfig(), customCfg || {});
    const r = await fetchOpenAIWithTimeout(
      cfg,
      [{ role: 'user', content: 'Trả lời đúng từ: OK' }],
      null,
      20000
    );
    return r;
  }

  /* ========================== PHA A (ĐỘC LẬP): AI PHÂN TÍCH & DỰNG SERIES BIBLE ========================== */
  const BIBLE_SCHEMA = {
    type: 'OBJECT',
    properties: {
      summary: { type: 'STRING' },
      characters: { type: 'STRING' },
      glossary: { type: 'STRING' }
    },
    required: ['summary', 'characters', 'glossary']
  };

  function sampleDialogueAcrossChapters(chapters, maxLines) {
    if (!chapters || !chapters.length) return '';
    const cap = maxLines || 160;
    const perChap = Math.max(25, Math.ceil(cap / Math.min(chapters.length, 6)));
    // Chọn tối đa 6 chương trải đều từ đầu đến cuối để bắt đủ nhân vật mới
    const picked = [];
    if (chapters.length <= 6) {
      picked.push(...chapters);
    } else {
      for (let i = 0; i < 6; i++) {
        const idx = Math.min(chapters.length - 1, Math.round((i * (chapters.length - 1)) / 5));
        if (!picked.includes(chapters[idx])) picked.push(chapters[idx]);
      }
    }

    const out = [];
    let total = 0;
    for (const ch of picked) {
      out.push(`--- ${ch.headerTitle || ch.name} ---`);
      let c = 0;
      for (const p of ch.pages) {
        for (const l of p.lines) {
          if (!l.origVi && !l.origRaw) continue;
          out.push(`${l.origVi || '(chưa dịch)'}${l.origRaw ? ' | *' + l.origRaw : ''}`);
          c++; total++;
          if (c >= perChap || total >= cap) break;
        }
        if (c >= perChap || total >= cap) break;
      }
      if (total >= cap) break;
    }
    return out.join('\n');
  }

  async function buildBibleFromChapters(opts) {
    opts = opts || {};
    const cfg = opts.cfg || loadConfig();
    const seriesName = String(opts.seriesName != null ? opts.seriesName : state.bible.seriesName).trim();
    const userNotes = String(opts.userNotes != null ? opts.userNotes : state.bible.userNotes).trim();
    const chapters = opts.chapters || state.chapters;
    const log = opts.onLog || function () {};

    if (!seriesName && (!chapters || !chapters.length) && !state.officialMeta) {
      throw new Error('Hãy nhập Tên bộ truyện, tra cứu chính chủ hoặc nạp ít nhất 1 chương bản dịch trước.');
    }

    state.running = true;
    state.stage = 'bible';
    const ctrl = new AbortController();
    state.abortCtrl = ctrl;

    try {
      const sampleText = sampleDialogueAcrossChapters(chapters, 160);
      const officialHint = formatOfficialMetaHint(state.officialMeta);
      const existingHint = (state.bible.summary || state.bible.characters || state.bible.glossary)
        ? `\nNgữ cảnh đã nạp trước (hãy kế thừa & bổ sung chi tiết, KHÔNG làm mất quy ước sẵn có):\n[Bối cảnh cũ]: ${state.bible.summary}\n[Nhân vật cũ]: ${state.bible.characters}\n[Thuật ngữ cũ]: ${state.bible.glossary}\n`
        : '';

      const systemPrompt =
        'Bạn là Tổng biên tập hiệu đính Manga / Manhwa / Light Novel chuyên nghiệp sang tiếng Việt.\n' +
        'Nhiệm vụ: Phân tích thông tin tác phẩm, dữ liệu chính chủ, ngữ cảnh sẵn có và mẫu câu thoại song ngữ để lập hồ sơ "Series Bible" chi tiết, chuẩn xác tuyệt đối nhằm khóa chặt xưng hô 2 chiều, giới tính, tên riêng và văn phong cho toàn bộ các chương.\n' +
        'BẮT BUỘC trả về JSON hợp lệ gồm đúng 3 trường chuỗi (string) trình bày rõ ràng, dễ đọc:\n' +
        '- "summary": Bối cảnh thế giới, thể loại, không khí truyện và quy tắc văn phong hội thoại tiếng Việt (độ dài câu, sắc thái tự nhiên, cách xử lý kính ngữ).\n' +
        '- "characters": Danh sách từng nhân vật (mỗi người 1–2 dòng): Tên chuẩn | Tên gốc | Giới tính | Vai trò/Tính cách | Ma trận xưng hô 2 chiều cụ thể với từng nhân vật khác (A gọi B là gì - tự xưng gì; B gọi A là gì - tự xưng gì; phát hiện lỗi dịch thô nhầm giới tính/vai vế nếu có).\n' +
        '- "glossary": Bảng chuẩn hóa Tên riêng, Địa danh, Tổ chức, Chiêu thức, Thuật ngữ (mỗi mục 1 dòng: Gốc -> Bản dịch chuẩn + ghi chú ngắn nếu cần).';

      const userPrompt =
        `Tên bộ truyện: ${seriesName || '(Tự nhận diện từ nội dung bên dưới)'}\n` +
        `Yêu cầu riêng của biên tập viên: ${userNotes || 'Không có'}\n` +
        (officialHint ? `\n=== DỮ LIỆU NHÂN VẬT CHÍNH CHỦ ===\n${officialHint}\n` : '') +
        existingHint +
        `\n=== TRÍCH ĐOẠN BẢN DỊCH NẠP VÀO & CÂU GỐC (*RAW) ===\n${sampleText || '(Chưa nạp chương dịch — hãy dựng từ dữ liệu chính chủ và kiến thức chuẩn về bộ truyện)'}`;

      log('🔍 Đang gửi mẫu thoại & dữ liệu truyện để AI tổng hợp Series Bible…');
      const res = await callAI({
        cfg,
        systemPrompt,
        userPrompt,
        schema: BIBLE_SCHEMA,
        maxTokens: 8192,
        signal: ctrl.signal,
        onLog: log
      });

      const d = res.data || {};
      const updated = saveBibleState({
        seriesName,
        userNotes,
        summary: strVal(d.summary),
        characters: strVal(d.characters),
        glossary: strVal(d.glossary),
        sourceLabel: `AI phân tích (${res.model})`
      });
      log(`✔ Đã dựng xong Series Bible bằng ${res.model}.`);
      return updated;
    } finally {
      state.running = false;
      state.stage = '';
      state.abortCtrl = null;
    }
  }

  /* ========================== PHA B (ĐỘC LẬP): ENGINE HIỆU ĐÍNH ========================== */
  const PROOF_SCHEMA = {
    type: 'OBJECT',
    properties: {
      revisions: {
        type: 'ARRAY',
        items: {
          type: 'OBJECT',
          properties: {
            id: { type: 'STRING' },
            vi: { type: 'STRING' },
            reason: { type: 'STRING' }
          },
          required: ['id', 'vi', 'reason']
        }
      }
    },
    required: ['revisions']
  };

  function buildProofSystemPrompt(cfg) {
    const styleNote = (cfg.useStyle && window.STYLE_GUIDE_TEXT)
      ? '\n6. Tinh thần Elements of Style: câu thoại manga gọn, đắt, giàu nhịp nói tự nhiên tiếng Việt; cắt bỏ từ thừa lủng củng kiểu dịch máy ("việc mà...", "một cách...", "của tôi/của bạn" lặp vô duyên), nhưng TUYỆT ĐỐI giữ đủ ý, cảm xúc và cá tính nhân vật.'
      : '';

    return (
      'Bạn là Biên tập viên Hiệu đính Manga/Comic tiếng Việt cao cấp.\n' +
      'Nhiệm vụ: Đối chiếu từng dòng BẢN DỊCH NẠP VÀO (`VI`) với CÂU GỐC (`RAW`)' +
      (cfg.useVision ? ', ẢNH RAW ĐÍNH KÈM' : '') +
      ' và NGỮ CẢNH / SERIES BIBLE bên dưới để hiệu đính bản dịch đạt chất lượng xuất bản.\n\n' +
      'QUY TẮC BẮT BUỘC:\n' +
      '1. Chuẩn hóa 100% đại từ nhân xưng 2 chiều, giới tính, vai vế, tên riêng và thuật ngữ theo đúng NGỮ CẢNH / SERIES BIBLE.\n' +
      '2. Đối chiếu sát nghĩa và sắc thái biểu cảm của câu gốc `RAW` (sửa lỗi dịch sai nghĩa, sót ý, nhầm chủ ngữ/vị ngữ, văn dịch máy khô cứng thành lời thoại manga tự nhiên, sống động).' +
      (cfg.useVision ? ' Quan sát ảnh Raw để xác định chính xác ai đang nói với ai, biểu cảm và bối cảnh khung tranh.' : '') + '\n' +
      '3. BẢO TOÀN CẤU TRÚC 1-ĐỐI-1: Giữ nguyên mã `[id]` của từng dòng. KHÔNG gộp dòng, KHÔNG tách dòng, KHÔNG bỏ sót dòng, KHÔNG chèn ký tự xuống dòng `\\n` bên trong chuỗi `vi`.\n' +
      '4. Nếu câu `VI` nạp vào đã chính xác, đúng xưng hô và tự nhiên mượt mà: giữ nguyên nguyên văn `vi` và đặt `"reason": ""`.\n' +
      '5. Nếu có chỉnh sửa: trả về câu mới trong `"vi"` và ghi `"reason"` thật ngắn gọn (3–10 từ tiếng Việt, VD: "Sửa xưng hô anh-em theo Bible", "Chuẩn hóa tên Naphka", "Dịch sát sắc thái câu gốc", "Mượt câu thoại tự nhiên").' +
      styleNote + '\n' +
      '7. Trả về DUY NHẤT JSON thuần hợp lệ theo cấu trúc: {"revisions":[{"id":"L1","vi":"...","reason":"..."}]}\n\n' +
      composeBiblePromptBlock(state.bible)
    );
  }

  function effectiveConcurrency(cfg, chunkCount) {
    if (chunkCount <= 1) return 1;
    if (cfg.conc && cfg.conc !== 'auto') {
      return Math.max(1, Math.min(chunkCount, parseInt(cfg.conc, 10) || 2));
    }
    if (cfg.provider === 'openai') return Math.min(chunkCount, 2);
    const usable = (VB.keys && VB.keys.stat ? VB.keys.stat().usable : 1) || 1;
    return Math.max(1, Math.min(chunkCount, Math.min(6, Math.max(2, usable))));
  }

  async function proofreadPageSlice(chap, pagesSlice, cfg, sysPrompt, signal, onLog) {
    const folderRec = (chap.matchedRawFolder && state.rawFolders.has(chap.matchedRawFolder))
      ? state.rawFolders.get(chap.matchedRawFolder)
      : null;

    const idMap = new Map();
    const linesBuf = [`Hiệu đính các trang thuộc chương "${chap.name}":`];
    const visionBlobs = [];

    for (const page of pagesSlice) {
      linesBuf.push(`\n${page.marker}`);
      for (const line of page.lines) {
        idMap.set(line.id, line);
        if (line.origRaw) linesBuf.push(`[${line.id}] RAW: ${line.origRaw}`);
        linesBuf.push(`[${line.id}] VI: ${line.origVi}`);
      }
      if (cfg.useVision && folderRec) {
        const pIdx = chap.pages.indexOf(page);
        const entry = Parser.resolvePageImageEntry(folderRec, page, pIdx);
        if (entry && entry.blob) {
          visionBlobs.push({ label: page.marker, blob: entry.blob });
        }
      }
    }

    pagesSlice.forEach((p) => { p.status = 'processing'; p.error = ''; });

    try {
      const res = await callAI({
        cfg,
        systemPrompt: sysPrompt,
        userPrompt: linesBuf.join('\n'),
        visionBlobs,
        schema: PROOF_SCHEMA,
        maxTokens: 12288,
        signal,
        onLog
      });

      const revs = (res.data && Array.isArray(res.data.revisions)) ? res.data.revisions : [];
      let changedInSlice = 0;

      for (const rev of revs) {
        if (!rev || !rev.id) continue;
        const cleanId = String(rev.id).replace(/^\[|\]$/g, '').trim();
        const line = idMap.get(cleanId);
        if (!line || typeof rev.vi !== 'string') continue;
        const nextVi = Parser.oneLine(rev.vi);
        if (!nextVi) continue;
        line.revisedVi = nextVi;
        line.changed = nextVi !== Parser.oneLine(line.origVi);
        line.reason = line.changed ? (Parser.oneLine(rev.reason) || 'Đã hiệu đính') : '';
        line.keepOrig = false;
        if (line.changed) changedInSlice++;
      }

      pagesSlice.forEach((p) => { p.status = 'done'; p.error = ''; });
      return { changed: changedInSlice, model: res.model };
    } catch (err) {
      pagesSlice.forEach((p) => { p.status = 'error'; p.error = err.message || 'Lỗi hiệu đính'; });
      throw err;
    }
  }

  /** Hiệu đính lẻ 1 trang ngay trên thẻ xem trước 3 cột */
  async function proofreadSinglePage(chap, pageIndex, opts) {
    opts = opts || {};
    const page = chap && chap.pages && chap.pages[pageIndex];
    if (!page) throw new Error('Không tìm thấy trang cần hiệu đính.');
    if (!page.lines.length) {
      page.status = 'done';
      return { changed: 0 };
    }
    const cfg = opts.cfg || loadConfig();
    const ownRun = !state.running;
    let ctrl = state.abortCtrl;
    if (ownRun) {
      state.running = true;
      state.stage = 'proofread';
      ctrl = new AbortController();
      state.abortCtrl = ctrl;
    }
    if (opts.onPageUpdate) opts.onPageUpdate(chap, page);
    try {
      const sysPrompt = buildProofSystemPrompt(cfg);
      const out = await proofreadPageSlice(chap, [page], cfg, sysPrompt, ctrl ? ctrl.signal : null, opts.onLog);
      if (opts.onPageUpdate) opts.onPageUpdate(chap, page);
      return out;
    } finally {
      if (ownRun) {
        state.running = false;
        state.stage = '';
        state.abortCtrl = null;
      }
    }
  }

  /** Hiệu đính toàn bộ 1 chương (chia lô trang + chạy song song đa luồng) */
  async function proofreadChapter(chap, opts) {
    opts = opts || {};
    const cfg = opts.cfg || loadConfig();
    const log = opts.onLog || function () {};
    const signal = opts.signal || (state.abortCtrl && state.abortCtrl.signal) || null;

    chap.status = 'processing';
    chap.error = '';
    if (opts.onChapterUpdate) opts.onChapterUpdate(chap);

    const nonEmpty = chap.pages.filter((p) => p.lines && p.lines.length > 0);
    chap.pages.forEach((p) => { if (!p.lines.length) p.status = 'done'; });
    if (!nonEmpty.length) {
      chap.status = 'done';
      if (opts.onChapterUpdate) opts.onChapterUpdate(chap);
      return { changed: 0, chunks: 0 };
    }

    const perBatch = cfg.useVision
      ? Math.max(1, Math.min(4, parseInt(cfg.batchPages, 10) || 4))
      : Math.max(1, Math.min(14, parseInt(cfg.batchPages, 10) || 6));

    const chunks = [];
    for (let i = 0; i < nonEmpty.length; i += perBatch) {
      chunks.push(nonEmpty.slice(i, i + perBatch));
    }

    const sysPrompt = buildProofSystemPrompt(cfg);
    const workersCount = effectiveConcurrency(cfg, chunks.length);
    let cursor = 0, doneChunks = 0, totalChanged = 0;

    if (opts.onChunkProgress) opts.onChunkProgress(0, chunks.length, `0/${chunks.length} lô`);

    const worker = async (wIdx) => {
      if (wIdx > 0) await VB.sleep(wIdx * 160, signal);
      while (true) {
        if (signal && signal.aborted) throw new Error('Đã dừng');
        const idx = cursor++;
        if (idx >= chunks.length) return;
        const slice = chunks[idx];
        const label = slice.length === 1
          ? `Tr.${slice[0].pageNum}`
          : `Tr.${slice[0].pageNum}–${slice[slice.length - 1].pageNum}`;

        if (opts.onPageUpdate) slice.forEach((p) => opts.onPageUpdate(chap, p));
        const r = await proofreadPageSlice(chap, slice, cfg, sysPrompt, signal, log);
        totalChanged += r.changed;
        doneChunks++;
        log(`  • [${chap.name}] Xong lô ${idx + 1}/${chunks.length} (${label}) → sửa ${r.changed} dòng`);
        if (opts.onPageUpdate) slice.forEach((p) => opts.onPageUpdate(chap, p));
        if (opts.onChunkProgress) opts.onChunkProgress(doneChunks, chunks.length, label);
      }
    };

    const workers = [];
    for (let w = 0; w < workersCount; w++) workers.push(worker(w));
    await Promise.all(workers);

    chap.status = 'done';
    if (opts.onChapterUpdate) opts.onChapterUpdate(chap);
    return { changed: totalChanged, chunks: chunks.length };
  }

  /**
   * Tính danh sách chương mục tiêu sẽ thực hiện khi chạy hàng loạt:
   *  - Lọc chương được tích chọn (selected !== false)
   *  - Lọc theo khoảng Từ chap -> Đến chap (nếu người dùng nhập)
   *  - Giới hạn đúng Số chap thực hiện (chapLimit > 0)
   */
  function computeBatchTargets(chapters, customCfg) {
    const cfg = Object.assign(loadConfig(), customCfg || {});
    const all = (chapters || state.chapters || []).filter((c) => c.selected !== false);
    const fromVal = String(cfg.chapFrom ?? '').trim();
    const toVal = String(cfg.chapTo ?? '').trim();
    const fromNum = fromVal !== '' ? parseFloat(fromVal) : NaN;
    const toNum = toVal !== '' ? parseFloat(toVal) : NaN;

    const inRange = all.filter((c, idx) => {
      const n = c.chapNum != null ? parseFloat(c.chapNum) : (idx + 1);
      if (!Number.isNaN(fromNum) && n < fromNum) return false;
      if (!Number.isNaN(toNum) && n > toNum) return false;
      return true;
    });

    const limit = Math.max(0, parseInt(cfg.chapLimit, 10) || 0);
    let pool = inRange;
    if (!cfg.rerunDone) {
      const pending = inRange.filter((c) => c.status !== 'done');
      if (pending.length > 0) pool = pending;
    }

    const targets = limit > 0 ? pool.slice(0, limit) : pool.slice();
    return {
      targets,
      eligibleCount: inRange.length,
      pendingCount: inRange.filter((c) => c.status !== 'done').length,
      limit
    };
  }

  /** Chạy hàng loạt N chương (đảm bảo luôn kết thúc sạch bằng try/finally, không bao giờ treo) */
  async function runBatch(chaptersList, opts) {
    opts = opts || {};
    const cfg = opts.cfg || loadConfig();
    const log = opts.onLog || function () {};
    const targets = Array.isArray(chaptersList) ? chaptersList : computeBatchTargets(state.chapters, cfg).targets;

    if (!targets.length) {
      throw new Error('Không có chương nào trong danh sách cần chạy (hãy tích chọn chương hoặc bật "Chạy lại cả chap đã xong").');
    }

    state.running = true;
    state.stage = 'proofread';
    const ctrl = new AbortController();
    state.abortCtrl = ctrl;

    let finishedChaps = 0;
    let grandChanged = 0;
    let stopped = false;
    let lastError = null;

    if (opts.onProgress) opts.onProgress(0, `Chuẩn bị hiệu đính ${targets.length} chương…`);
    log(`🚀 Bắt đầu hiệu đính ${targets.length} chương (Nguồn: ${cfg.provider === 'openai' ? ('OpenAI · ' + cfg.oaModel) : 'Gemini Pool'}, ${cfg.batchPages} trang/lô${cfg.useVision ? ', có đối chiếu ảnh Raw' : ''})…`);

    try {
      for (let i = 0; i < targets.length; i++) {
        if (ctrl.signal.aborted) { stopped = true; break; }
        const chap = targets[i];
        if (opts.onFocusChapter) opts.onFocusChapter(chap, i, targets.length);
        log(`▶ Chương ${i + 1}/${targets.length}: ${chap.name} (${chap.pages.length} trang, ${chap.totalLines} dòng)`);

        try {
          const res = await proofreadChapter(chap, {
            cfg,
            signal: ctrl.signal,
            onLog: log,
            onPageUpdate: opts.onPageUpdate,
            onChapterUpdate: opts.onChapterUpdate,
            onChunkProgress: (doneC, totalC, label) => {
              const pct = ((i + doneC / Math.max(1, totalC)) / targets.length) * 100;
              if (opts.onProgress) {
                opts.onProgress(pct, `[${i + 1}/${targets.length}] ${chap.name} · ${label} (${doneC}/${totalC} lô)`);
              }
            }
          });
          finishedChaps++;
          grandChanged += res.changed;
          log(`✔ Hoàn tất ${chap.name}: đã tinh chỉnh ${res.changed}/${chap.totalLines} dòng.`);
        } catch (chapErr) {
          if (ctrl.signal.aborted || chapErr.message === 'Đã dừng') {
            chap.status = 'idle';
            if (opts.onChapterUpdate) opts.onChapterUpdate(chap);
            stopped = true;
            break;
          }
          chap.status = 'error';
          chap.error = chapErr.message || 'Lỗi không xác định';
          lastError = chapErr;
          if (opts.onChapterUpdate) opts.onChapterUpdate(chap);
          log(`✘ Lỗi ở ${chap.name}: ${chap.error}`);
        }
      }
    } finally {
      state.running = false;
      state.stage = '';
      state.abortCtrl = null;
      const finalPct = stopped ? Math.round((finishedChaps / Math.max(1, targets.length)) * 100) : 100;
      const summaryMsg = stopped
        ? `⏹ Đã dừng (${finishedChaps}/${targets.length} chương hoàn tất · ${grandChanged} dòng đã sửa).`
        : `✔ ĐÃ HOÀN THÀNH ${finishedChaps}/${targets.length} chương (tổng cộng ${grandChanged} dòng được tinh chỉnh)!`;
      if (opts.onProgress) opts.onProgress(finalPct, summaryMsg);
      log(summaryMsg);
    }

    return { finishedChaps, totalTargets: targets.length, grandChanged, stopped, lastError };
  }

  function stopRunning() {
    if (state.abortCtrl) state.abortCtrl.abort();
  }

  function countChapterStats(chap) {
    if (!chap) return { pages: 0, lines: 0, changed: 0, activeChanged: 0 };
    let lines = 0, changed = 0, activeChanged = 0;
    for (const p of chap.pages) {
      for (const l of p.lines) {
        lines++;
        if (l.changed) {
          changed++;
          if (!l.keepOrig) activeChanged++;
        }
      }
    }
    return { pages: chap.pages.length, lines, changed, activeChanged };
  }

  loadSavedBible();

  Proof.engine = {
    DEFAULT_CFG,
    loadConfig,
    saveConfig,
    loadSavedBible,
    saveBibleState,
    parseContextTextToBible,
    listVisionBoxContexts,
    composeBibleTextForLibrary,
    composeBiblePromptBlock,
    searchOfficialSeries,
    fetchOfficialSeries,
    testOpenAIConnection,
    buildBibleFromChapters,
    proofreadSinglePage,
    proofreadChapter,
    computeBatchTargets,
    runBatch,
    stopRunning,
    countChapterStats
  };
})();
