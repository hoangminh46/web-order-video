const families = new Map<string, string>();
// em size per unit of line height (ascent + descent), per font URL.
const emPerLine = new Map<string, number>();

export const familyOf = (url: string) => families.get(url) ?? 'sans-serif';
export const emOf = (url: string) => emPerLine.get(url) ?? 1;

// CapCut sizes text so ascent+descent equals 0.922 of the plan size (measured against CapCut exports).
export const CAPCUT_LINE = 0.922;

// Read vertical metrics from the font binary so Windows (DirectWrite: OS/2 winAscent/Descent)
// and macOS (CoreText: hhea) produce identical em sizes instead of diverging up to 27%.
export function parseEmPerLine(buf: ArrayBuffer): number | null {
  if (buf.byteLength < 12) return null;
  const v = new DataView(buf);
  const sfnt = v.getUint32(0);
  if (sfnt !== 0x00010000 && sfnt !== 0x4f54544f && sfnt !== 0x74727565) return null;
  const n = v.getUint16(4);
  if (12 + n * 16 > buf.byteLength) return null;
  let head = 0;
  let hhea = 0;
  let os2 = 0;
  for (let i = 0; i < n; i++) {
    const o = 12 + i * 16;
    const tag = v.getUint32(o);
    const off = v.getUint32(o + 8);
    const len = v.getUint32(o + 12);
    if (off + len > buf.byteLength) continue;
    if (tag === 0x68656164 && len >= 20) head = off; // 'head'
    else if (tag === 0x68686561 && len >= 10) hhea = off; // 'hhea'
    else if (tag === 0x4f532f32 && len >= 78) os2 = off; // 'OS/2'
  }
  if (!head) return null;
  const upm = v.getUint16(head + 18);
  if (!upm) return null;
  let span = 0;
  if (os2) {
    const useTypo = (v.getUint16(os2 + 62) & 0x80) !== 0;
    span = useTypo
      ? v.getInt16(os2 + 68) - v.getInt16(os2 + 70)
      : v.getUint16(os2 + 74) + v.getUint16(os2 + 76);
  }
  if (span <= 0 && hhea) span = v.getInt16(hhea + 4) - v.getInt16(hhea + 6);
  return span > 0 ? upm / span : null;
}

// One load per font URL, so a font picked later in the editor still loads; a font that fails falls back.
const loading = new Map<string, Promise<void>>();

export const loadFonts = (urls: string[]) =>
  Promise.all(
    [...new Set(urls)].map((url) => {
      if (!loading.has(url)) {
        const family = `planfont${loading.size}`;
        loading.set(url, (async () => {
          const res = await fetch(url);
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const buf = await res.arrayBuffer();
          const parsed = parseEmPerLine(buf);
          const face = new FontFace(family, buf);
          await face.load();
          document.fonts.add(face);
          families.set(url, family);
          if (parsed) {
            emPerLine.set(url, parsed);
          } else {
            const ctx = document.createElement('canvas').getContext('2d')!;
            ctx.font = `1000px "${family}"`;
            const m = ctx.measureText('Hg');
            emPerLine.set(url, 1000 / (m.fontBoundingBoxAscent + m.fontBoundingBoxDescent));
          }
        })().catch((err) => console.warn(`Font ${url}: ${err}`)));
      }
      return loading.get(url);
    }),
  );
