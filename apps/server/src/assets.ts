import { createHash } from 'node:crypto';
import { get, type DB } from './db.ts';

// 開発用プレースホルダー画像（SVG）。実運用では承認済み画像を R2 等から配信する（設計書 9.3）。
// 画像は対象物を示すもの（＝実物写真なら見て分かる情報）だけを描き、比較値は含めない。

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

const GLYPHS: Record<string, string> = {
  car: `<g fill="none" stroke="currentColor" stroke-width="10" stroke-linecap="round" stroke-linejoin="round">
    <path d="M60 150 L95 95 Q110 70 150 70 L250 70 Q285 70 305 95 L345 150 Q380 155 380 185 L380 205 L20 205 L20 185 Q20 155 60 150 Z"/>
    <path d="M100 145 L125 100 L195 100 L195 145 Z M215 100 L270 100 L300 145 L215 145 Z"/></g>
    <circle cx="95" cy="210" r="32" fill="currentColor"/><circle cx="305" cy="210" r="32" fill="currentColor"/>`,
  watch: `<g fill="none" stroke="currentColor" stroke-width="10" stroke-linecap="round">
    <rect x="160" y="0" width="80" height="60" rx="8"/><rect x="160" y="200" width="80" height="60" rx="8"/>
    <circle cx="200" cy="130" r="88"/><path d="M200 130 L200 75 M200 130 L240 150"/></g>
    <circle cx="200" cy="130" r="9" fill="currentColor"/>`,
  art: `<g fill="none" stroke="currentColor" stroke-width="10" stroke-linejoin="round">
    <rect x="40" y="10" width="320" height="240" rx="4"/><rect x="70" y="40" width="260" height="180"/>
    <path d="M70 200 L150 120 L210 170 L250 140 L330 210"/></g>
    <circle cx="270" cy="85" r="18" fill="currentColor"/>`,
  architecture: `<g fill="none" stroke="currentColor" stroke-width="10" stroke-linejoin="round" stroke-linecap="round">
    <path d="M30 80 L200 10 L370 80 Z"/><path d="M40 250 L360 250 M55 225 L345 225"/>
    <path d="M80 95 L80 215 M150 95 L150 215 M250 95 L250 215 M320 95 L320 215"/></g>`,
};

function wrap(text: string, max = 13): string[] {
  const chars = [...text];
  const lines: string[] = [];
  for (let i = 0; i < chars.length && lines.length < 4; i += max) lines.push(chars.slice(i, i + max).join(''));
  return lines;
}

export function renderPlaceholder(db: DB, storageKey: string): string | null {
  const row = get(
    db,
    `SELECT e.name, e.model, c.slug, i.review_status FROM images i JOIN entities e ON e.id = i.entity_id
       JOIN categories c ON c.id = e.category_id WHERE i.storage_key = ?`,
    storageKey,
  );
  // 停止された画像は配信しない（設計書 9.4）
  if (!row || row.review_status === 'SUSPENDED') return null;
  const h = createHash('sha256').update(row.name).digest();
  const hue = h[0] * 1.4;
  const bg1 = `hsl(${hue} 32% 88%)`;
  const bg2 = `hsl(${(hue + 40) % 360} 30% 76%)`;
  const ink = `hsl(${hue} 35% 22%)`;
  const lines = wrap(row.name);
  const fontSize = lines.length > 2 ? 40 : 48;
  const startY = 430 - ((lines.length - 1) * fontSize * 1.25) / 2;
  const text = lines
    .map((l, i) => `<text x="400" y="${startY + i * fontSize * 1.25}" text-anchor="middle" font-size="${fontSize}" font-weight="700">${esc(l)}</text>`)
    .join('');
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 600" width="800" height="600" role="img">
  <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${bg1}"/><stop offset="1" stop-color="${bg2}"/></linearGradient>
  <pattern id="p" width="24" height="24" patternUnits="userSpaceOnUse"><path d="M0 24 L24 0" stroke="${ink}" stroke-opacity="0.06" stroke-width="2"/></pattern></defs>
  <rect width="800" height="600" fill="url(#g)"/><rect width="800" height="600" fill="url(#p)"/>
  <g transform="translate(200 60)" color="${ink}" opacity="0.85">${GLYPHS[row.slug] ?? GLYPHS.art}</g>
  <g fill="${ink}" font-family="'Hiragino Mincho ProN','Yu Mincho','Noto Serif JP',serif">${text}</g>
  ${row.model ? `<text x="400" y="${startY + lines.length * fontSize * 1.25 + 8}" text-anchor="middle" font-size="26" fill="${ink}" fill-opacity="0.7" font-family="sans-serif">${esc(row.model)}</text>` : ''}
  <text x="780" y="584" text-anchor="end" font-size="18" fill="${ink}" fill-opacity="0.55" font-family="sans-serif" letter-spacing="3">SAMPLE IMAGE</text>
</svg>`;
}
