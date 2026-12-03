const families = new Map<string, string>();
// em size per unit of line height (ascent + descent), per font URL.
const emPerLine = new Map<string, number>();

export const familyOf = (url: string) => families.get(url) ?? 'sans-serif';
export const emOf = (url: string) => emPerLine.get(url) ?? 1;

// CapCut sizes text so ascent+descent equals 0.922 of the plan size (measured against CapCut exports).
export const CAPCUT_LINE = 0.922;

// One load per font URL, so a font picked later in the editor still loads; a font that fails falls back.
const loading = new Map<string, Promise<void>>();

export const loadFonts = (urls: string[]) =>
  Promise.all(
    [...new Set(urls)].map((url) => {
      if (!loading.has(url)) {
        const family = `planfont${loading.size}`;
        loading.set(url, (async () => {
          const face = new FontFace(family, `url("${url}")`);
          await face.load();
          document.fonts.add(face);
          families.set(url, family);
          const ctx = document.createElement('canvas').getContext('2d')!;
          ctx.font = `1000px "${family}"`;
          const m = ctx.measureText('Hg');
          emPerLine.set(url, 1000 / (m.fontBoundingBoxAscent + m.fontBoundingBoxDescent));
        })().catch((err) => console.warn(`Font ${url}: ${err}`)));
      }
      return loading.get(url);
    }),
  );
