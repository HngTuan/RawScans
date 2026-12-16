// Stamps content hash into public/sw.js so every Cloudflare Pages build auto-updates client caches.
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const PUB = new URL('../public', import.meta.url).pathname;

// Sinh bản client của lib/jp.js (dịch nhãn chương Nhật → Việt) để server & client dùng chung 1 nguồn.
{
  const src = readFileSync(new URL('../lib/jp.js', import.meta.url), 'utf8')
    .replace(/export function/g, 'function').replace(/export const/g, 'const');
  writeFileSync(join(PUB, 'assets/rn-lang.js'),
    '/* SINH TỰ ĐỘNG từ lib/jp.js bởi scripts/build.mjs — đừng sửa tay */\n(function(){\n' + src +
    '\nwindow.RN_jpToVi=jpToVi;window.RN_hasJp=hasJapanese;window.RN_viChap=viChapterLabel;\n})();\n');
}
const hash = createHash('sha256');

function walk(dir) {
  for (const name of readdirSync(dir).sort()) {
    if (name === 'sw.js') continue;
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) walk(p);
    else if (/\.(html|js|css|webmanifest)$/i.test(name)) {
      hash.update(name);
      hash.update(readFileSync(p));
    }
  }
}

walk(PUB);
const digest = hash.digest('hex').slice(0, 10);
const swPath = join(PUB, 'sw.js');
const sw = readFileSync(swPath, 'utf8').replace(
  /const BUILD_VER = '[^']+';/,
  `const BUILD_VER = 'vx-${digest}';`
);
writeFileSync(swPath, sw);
console.log(`[build] Stamped Service Worker version: vx-${digest}`);
