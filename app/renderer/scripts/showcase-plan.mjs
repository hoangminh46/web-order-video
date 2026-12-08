// Build a plan.json that shows every transition and text animation once, labelled, from an order's clips.
//
//   node scripts/showcase-plan.mjs <order>/capcut/plan.json <out-plan.json>
// then render it with render.mjs.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { TEXT_ANIMS, TEXT_LOOPS, TRANSITIONS } from '../src/registry.ts';

const [src, out] = process.argv.slice(2);
if (!src || !out) {
  console.error('Usage: node scripts/showcase-plan.mjs <plan.json> <out-plan.json>');
  process.exit(2);
}
const plan = JSON.parse(fs.readFileSync(src, 'utf8'));
const FONTS = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'assets', 'shared', 'fonts');
const M = path.join(FONTS, 'Montserrat-Bold.otf').replaceAll('\\', '/');
const NX = path.join(FONTS, 'SVN-Nexa Rush Sans Black.ttf').replaceAll('\\', '/');
const JL = path.join(FONTS, 'SVN-Justice League.otf').replaceAll('\\', '/');

const clips = plan.tracks.filter((t) => t.type === 'video').flatMap((t) => t.items).filter((it) => it.dur >= 1);
if (clips.length < 2) throw new Error('Cần ít nhất 2 đoạn video dài từ 1 giây');
const SHOT = 1.6;
const video = [];
const text = [];
const label = (at, dur, line1, line2) =>
  text.push({
    at, dur, x: 540, y: 1600, size: 46, font: NX, color: '#FFFFFF',
    runs: [{ text: `${line1}\n`, color: '#FFF089' }, { text: line2, color: '#FFFFFF' }],
    bg: { color: '#000000', alpha: 0.6, radius: 0.2 },
  });

// Part 1: one cut per transition.
let t = 0;
const ids = Object.keys(TRANSITIONS);
ids.forEach((id, i) => {
  const c = clips[i % clips.length];
  video.push({ file: c.file, at: t, dur: SHOT, from: c.from ?? 0, beauty: c.beauty, keyframes: { scale: [[0, 1.06], [SHOT, 1]] }, transition: id });
  label(t + 0.35, SHOT - 0.5, `Chuyển cảnh ${i + 1}/${ids.length}`, `${id} · ${TRANSITIONS[id].label}`);
  t += SHOT;
});
const last = clips[ids.length % clips.length];
video.push({ file: last.file, at: t, dur: SHOT, from: last.from ?? 0, beauty: last.beauty });
t += SHOT;

// Part 2: every text animation over one long clip.
const bg = clips.reduce((a, b) => (b.dur > a.dur ? b : a));
const anims = [
  ...Object.entries(TEXT_ANIMS).map(([id, info]) => ({ id, info, key: 'in' })),
  ...Object.entries(TEXT_LOOPS).map(([id, info]) => ({ id, info, key: 'loop' })),
];
const start = t;
anims.forEach(({ id, info, key }, i) => {
  const at = start + i * 2.2;
  const styles = [
    { size: 96, font: M, italic: true, color: '#FFFFFF', shadow: 0.9 },
    { size: 150, font: JL, italic: true, color: '#FF3000', stroke: { color: '#FFFFFF', width: 0.03 } },
    { size: 84, font: M, italic: true, color: '#FFFFFF', bg: { color: '#FF3000', alpha: 1, radius: 0.2 } },
  ];
  text.push({ at, dur: 2.0, x: 540, y: 520, text: 'GẠCH TRƯỚC', [key]: id, ...styles[i % styles.length] });
  label(at, 2.0, `Chữ ${i + 1}/${anims.length} (${key === 'in' ? 'vào' : 'lặp'})`, `${id} · ${info.label}`);
});
t = start + anims.length * 2.2;
// The background clip plays slowly and loops over itself so it lasts the whole section.
for (let at = start; at < t; at += bg.dur) {
  const dur = Math.min(bg.dur, t - at);
  video.push({ file: bg.file, at, dur, from: bg.from ?? 0, beauty: bg.beauty });
}

const showcase = {
  canvas: [1080, 1920],
  template: plan.template,
  grade: plan.grade,
  font: M,
  tracks: [
    { type: 'video', name: 'Video', items: video },
    { type: 'text', name: 'Chữ', items: text.filter((x) => x.y !== 1600) },
    { type: 'text', name: 'Nhãn', items: text.filter((x) => x.y === 1600) },
  ],
};
fs.writeFileSync(out, JSON.stringify(showcase, null, 1));
console.log(`Showcase plan: ${path.resolve(out)} (${t.toFixed(1)}s)`);
