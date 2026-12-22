// Media that used to sit inside a skill folder now lives once in assets/shared. CapCut projects and orders made
// before the move still point at the old paths, so the files they use are linked back there (git-ignored).
import fs from 'node:fs';
import path from 'node:path';

const FILES = {
  'bltk-01/assets/tpl.json': 'capcut/tpl.json',
  'bltk-01/assets/el/hook_shade.png': 'overlays/hook_shade.png',
  'bltk-01/assets/el/logo_badge.png': 'logos/bltk_badge.png',
  'bltk-01/assets/el/logo_cover.png': 'logos/bltk_cover.png',
  'namkhanh-01/assets/tpl.json': 'capcut/tpl.json',
  'namkhanh-01/assets/el/logo.png': 'logos/namkhanh.png',
  'namkhanh-01/assets/music/bgm.mp3': 'music/namkhanh/bgm.mp3',
};
for (const f of ['magnifier.webp', 'money_bag.webp', 'red_line.png']) FILES[`namkhanh-01/assets/el/${f}`] = `stickers/${f}`;
for (const f of ['camera.png', 'check.png', 'fire.png', 'gift.png', 'phone.png', 'sparkles.png']) FILES[`namkhanh-01/assets/stickers/${f}`] = `stickers/${f}`;
for (const f of ['ball.mp3', 'bell.mp3', 'cash.mp3', 'pencil.mp3', 'pop1.mp3', 'pop2.mp3', 'pop3.mp3', 'pop4.mp3', 'remember.mp3', 'scan.wav', 'tada.mp3', 'type.mp3', 'whoosh_long.wav', 'woosh.mp3', 'wrong.mp3', 'zoom.aac']) {
  FILES[`namkhanh-01/assets/sfx/${f}`] = `sfx/namkhanh/${f}`;
}

const list = (dir) => (dir && fs.existsSync(dir) ? fs.readdirSync(dir) : []);

/** Links back every moved file that a CapCut project or an order on this machine still uses. Returns their old paths. */
export function restoreMovedAssets({ skillsDir, sharedDir, capcutDrafts, dataDir }) {
  const missing = Object.keys(FILES).filter((old) => !fs.existsSync(path.join(skillsDir, old)) && fs.existsSync(path.join(sharedDir, FILES[old])));
  if (!missing.length) return [];
  const users = [
    ...list(capcutDrafts).flatMap((p) => ['draft_content.json', 'draft_info.json'].map((f) => path.join(capcutDrafts, p, f))),
    ...list(path.join(dataDir, 'orders')).map((id) => path.join(dataDir, 'orders', id, 'capcut', 'plan.json')),
  ];
  const used = new Set();
  for (const file of users) {
    let text;
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch {
      continue; // not a project, or locked by CapCut
    }
    if (!/skills[\\/]+(bltk-01|namkhanh-01)[\\/]/.test(text)) continue;
    text = text.replace(/[\\/]+/g, '/');
    for (const old of missing) if (text.includes(`skills/${old}`)) used.add(old);
  }
  for (const old of used) {
    const from = path.join(sharedDir, FILES[old]);
    const to = path.join(skillsDir, old);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    try {
      fs.linkSync(from, to);
    } catch {
      fs.copyFileSync(from, to); // file system without hard links
    }
  }
  return [...used];
}
