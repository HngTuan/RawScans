/* SINH TỰ ĐỘNG từ lib/jp.js bởi scripts/build.mjs — đừng sửa tay */
(function(){
// Chuyển nhãn chương/tập/trạng thái tiếng Nhật (và Hàn/Trung/Anh) sang tiếng Việt.
// Dùng chung cho server (lib) và client (public/assets/rn-lang.js được sinh từ file này bởi scripts/build.mjs).
const FW = (s) => String(s).replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0));
const MAP = [
  [/最終話|最終回|最終章/g, 'Chương cuối'],
  [/特別編|特別読切/g, 'Chương đặc biệt'],
  [/番外編|外伝/g, 'Ngoại truyện'],
  [/最新話|最新回/g, 'Chương mới nhất'],
  [/新連載|新シリーズ/g, 'Mới ra mắt'],
  [/読み切り|読切/g, 'Oneshot'],
  [/連載中/g, 'Đang ra'], [/連載再開/g, 'Ra lại'],
  [/完結済み|完結/g, 'Hoàn thành'], [/休載/g, 'Tạm nghỉ'],
  [/前編/g, 'Phần đầu'], [/中編/g, 'Phần giữa'], [/後編/g, 'Phần cuối'],
  [/無料公開|無料/g, 'Miễn phí'], [/先読み/g, 'Đọc sớm'],
  [/更新/g, 'cập nhật'], [/話題/g, 'nổi bật'],
  [/本日/g, 'Hôm nay'], [/今日/g, 'Hôm nay'], [/昨日/g, 'Hôm qua'],
  [/^\s*Episode\s*(\d+(?:\.\d+)?)\s*/i, 'Chương $1 '],
  [/^\s*(?:Ch\.?|Chapter)\s*(\d+(?:\.\d+)?)/i, 'Chương $1'],
  [/巻/g, ''],
];

function jpToVi(input) {
  if (input == null) return '';
  let s = FW(input).trim();
  // [第232話] / 【第232話】 / 第 232 話 / 第232.5話 → Chương 232
  s = s.replace(/[【\[]\s*第\s*(\d+(?:[.-]\d+)?)\s*(?:話|回|章|节|節|화)\s*[】\]]/g, 'Chương $1 ');
  s = s.replace(/第\s*(\d+(?:[.-]\d+)?)\s*(?:話|回|章|节|節|화)/g, 'Chương $1');
  s = s.replace(/第\s*(\d+)\s*(?:巻|卷|권)/g, 'Tập $1');
  s = s.replace(/(\d+(?:\.\d+)?)\s*(?:話|化|화|话)/g, 'Chương $1');
  s = s.replace(/(\d+)\s*巻/g, 'Tập $1');
  for (const [re, vi] of MAP) s = s.replace(re, vi);
  return s.replace(/[【】\[\]]+/g, ' ').replace(/\s{2,}/g, ' ').trim();
}

const hasJapanese = (s) => /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/.test(String(s || ''));

/** Luôn trả về nhãn chương tiếng Việt sạch sẽ (không bao giờ để chữ Nhật ở banner). */
function viChapterLabel(rawLabel, chapterNum) {
  const converted = jpToVi(rawLabel || '');
  if (converted && !hasJapanese(converted)) {
    if (/^[\d.]+$/.test(converted)) return 'Chương ' + converted;
    if (/^Ch\.\s*/i.test(converted)) return converted.replace(/^Ch\.\s*/i, 'Chương ');
    return converted;
  }
  const numStr = String(chapterNum || '').replace(/[^\d.]/g, '');
  if (numStr) return 'Chương ' + numStr;
  return 'Chương mới';
}

window.RN_jpToVi=jpToVi;window.RN_hasJp=hasJapanese;window.RN_viChap=viChapterLabel;
})();
