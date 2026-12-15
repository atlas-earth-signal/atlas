import {describe, test} from 'node:test';

import {expect} from 'expect';
import {renderEventCardSvg} from './image.ts';
import {
  discoverCjkFonts,
  PngUnavailableError,
  renderSvgPng,
  tryRenderSvgPng,
} from './png.ts';

const svg = renderEventCardSvg({
  kind: 'quake',
  title: '石川県能登地方で震度5強の地震',
  region: '石川県能登地方',
  severity: 'high',
  magnitude: 5.9,
  latitude: 37.5,
  longitude: 137.3,
  metadata: {maxScale: 50},
});

const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function pngDimensions(png: Uint8Array): [number, number] {
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  // ------------------
  // IHDRの幅/高さはオフセット16/20のビッグエンディアンuint32。
  // ------------------
  return [view.getUint32(16), view.getUint32(20)];
}

describe('flash image png', () => {
  test('explicit single-weight font path also loads its pair weight', async () => {
    // ------------------
    // 1ウェイトだけ渡すとresvgは太字を合成できず、見出しや
    // 数値まで細字になる。対のウェイトが隣にあれば一緒に渡す。
    // ------------------
    const {mkdtempSync, writeFileSync} = await import('node:fs');
    const {tmpdir} = await import('node:os');
    const {join} = await import('node:path');
    const dir = mkdtempSync(join(tmpdir(), 'atlas-font-'));
    writeFileSync(join(dir, 'NotoSansCJK-Regular.ttc'), '');
    writeFileSync(join(dir, 'NotoSansCJK-Bold.ttc'), '');
    expect(discoverCjkFonts(join(dir, 'NotoSansCJK-Regular.ttc'))).toEqual([
      join(dir, 'NotoSansCJK-Regular.ttc'),
      join(dir, 'NotoSansCJK-Bold.ttc'),
    ]);
    // ------------------
    // ディレクトリ指定でもRegular+Boldの組に絞る。
    // ------------------
    expect(discoverCjkFonts(dir).sort()).toEqual([
      join(dir, 'NotoSansCJK-Bold.ttc'),
      join(dir, 'NotoSansCJK-Regular.ttc'),
    ]);
  });

  test('rasterizes with an injected rasterizer and font list', async () => {
    let seenFonts: string[] = [];
    const png = await renderSvgPng(svg, {
      fontFiles: ['/fonts/NotoSansCJK-Regular.ttc'],
      rasterize: async (_svg, fonts, width) => {
        seenFonts = fonts;
        expect(width).toBe(1200);
        // ------------------
        // 最小のPNGヘッダー + IHDR寸法。
        // ------------------
        const bytes = new Uint8Array(24);
        bytes.set(PNG_MAGIC, 0);
        const view = new DataView(bytes.buffer);
        view.setUint32(16, 1200);
        view.setUint32(20, 675);
        return bytes;
      },
    });
    expect(seenFonts).toEqual(['/fonts/NotoSansCJK-Regular.ttc']);
    expect([...png.subarray(0, 8)]).toEqual(PNG_MAGIC);
    expect(pngDimensions(png)).toEqual([1200, 675]);
  });

  test('no CJK font: refuses instead of emitting tofu, try* returns null', async () => {
    await expect(renderSvgPng(svg, {fontFiles: []})).rejects.toBeInstanceOf(
      PngUnavailableError,
    );
    expect(await tryRenderSvgPng(svg, {fontFiles: []})).toBeNull();
    expect(discoverCjkFonts('/nonexistent/font/path.ttf')).toEqual([]);
  });

  test('rasterizer failure falls back to null via try*', async () => {
    const png = await tryRenderSvgPng(svg, {
      fontFiles: ['/fonts/x.ttf'],
      rasterize: async () => {
        throw new Error('boom');
      },
    });
    expect(png).toBeNull();
  });

  test('real resvg render when optional dep + CJK font are present', async () => {
    const fonts = discoverCjkFonts();
    const png = await tryRenderSvgPng(svg);
    if (!fonts.length || !png) {
      // ------------------
      // 任意のラスタライザ/フォントがない環境：契約は
      // きれいなnullフォールバックであり、上で既に扱っている。
      // ------------------
      expect(png).toBeNull();
      return;
    }
    expect([...png.subarray(0, 8)]).toEqual(PNG_MAGIC);
    expect(pngDimensions(png)).toEqual([1200, 675]);
    expect(png.length).toBeGreaterThan(10_000);
  });
});
