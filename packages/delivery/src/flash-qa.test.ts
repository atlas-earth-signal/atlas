import {describe, test} from 'node:test';

import {expect} from 'expect';
import {KINDS} from '@atlas/core';
import {
  checkFlashPng,
  checkFlashSvg,
  contrastRatio,
  flashQaCases,
  FLASH_QA_VARIANTS,
  pngInfo,
  runFlashQaCase,
} from './flash-qa.ts';
import {renderEventCardSvg, wrapText} from './image.ts';
import {discoverCjkFonts, tryRenderSvgPng} from './png.ts';

/**
 * ----------------------------------------------------------------
 * 速報画像QAハーネスのCIゲート。全34種別×7バリアントの
 * マトリクスに対するSVGチェックは1秒未満で実行される。PNG
 * ラスタライズ（システムCJKフォントで約0.75秒/枚）は
 * scripts/flash-qa.ts / png.test.ts に残し、ここでは純粋なPNG
 * チェックのみを実行する。
 * ----------------------------------------------------------------
 */
describe('flash image QA matrix', () => {
  test('covers all 34 kinds × 7 variants with unique ids', () => {
    const cases = flashQaCases();
    expect(cases.length).toBe(34 * FLASH_QA_VARIANTS.length);
    expect(new Set(cases.map(c => c.id)).size).toBe(cases.length);
    expect(new Set(cases.map(c => c.kind))).toEqual(new Set(KINDS));
    expect(new Set(cases.map(c => c.variant))).toEqual(
      new Set(FLASH_QA_VARIANTS),
    );
  });

  test('no error-level issues anywhere in the matrix', () => {
    const failures: string[] = [];
    for (const qaCase of flashQaCases()) {
      const {issues} = runFlashQaCase(qaCase);
      for (const issue of issues) {
        if (issue.level === 'error') {
          failures.push(`${qaCase.id} [${issue.code}] ${issue.message}`);
        }
      }
    }
    expect(failures).toEqual([]);
  });

  test('normal cases are completely clean; warnings are truncation only', () => {
    for (const qaCase of flashQaCases()) {
      const {issues} = runFlashQaCase(qaCase);
      if (qaCase.variant === 'normal') {
        expect({id: qaCase.id, issues}).toEqual({id: qaCase.id, issues: []});
      }
      // ------------------
      // 長大・敵対的な入力は…で切り捨てられる場合がある（設計上、警告として
      // 表面化）。それ以外で警告が出てはならない。
      // ------------------
      for (const issue of issues) {
        expect({id: qaCase.id, code: issue.code}).toEqual({
          id: qaCase.id,
          code: 'truncated',
        });
        expect(['long', 'hostile']).toContain(qaCase.variant);
      }
    }
  });

  test('generation stays well inside the time budget', () => {
    const times = flashQaCases()
      .map(c => runFlashQaCase(c).durationMs)
      .sort((a, b) => a - b);
    const median = times[Math.floor(times.length / 2)]!;
    expect(median).toBeLessThan(50);
  });
});

describe('flash QA checks detect regressions', () => {
  const card = (inner: string) =>
    '<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="675" ' +
    'viewBox="0 0 1200 675" font-family="\'Noto Sans CJK JP\',sans-serif">' +
    `<rect width="1200" height="675" fill="#16283f"/>${inner}</svg>`;
  const codes = (svg: string) =>
    checkFlashSvg(svg).map(i => `${i.level}:${i.code}`);

  test('overflow, overlap, min-font, contrast, markup, placeholder', () => {
    expect(
      codes(
        card(
          '<text x="1150" y="100" font-size="60" fill="#ffffff">はみ出し</text>',
        ),
      ),
    ).toContain('error:text-overflow');
    expect(
      codes(
        card(
          '<text x="100" y="100" font-size="40" fill="#ffffff">重なり</text>' +
            '<text x="110" y="105" font-size="40" fill="#ffffff">重なり</text>',
        ),
      ),
    ).toContain('error:text-overlap');
    expect(
      codes(
        card(
          '<text x="100" y="100" font-size="10" fill="#ffffff">小さい</text>',
        ),
      ),
    ).toContain('error:min-font');
    // ------------------
    // 重要度オレンジ上の白は約2.85:1 — 検出されなければならない。
    // ------------------
    expect(
      codes(
        card(
          '<rect x="0" y="0" width="400" height="200" fill="#e67e22"/>' +
            '<text x="100" y="100" font-size="29" font-weight="bold" ' +
            'fill="#ffffff">地震</text>',
        ),
      ),
    ).toContain('error:contrast');
    expect(
      codes(
        card(
          '<text x="100" y="100" font-size="30" fill="#ffffff">' +
            '&lt;script&gt;</text><script>alert(1)</script>',
        ),
      ),
    ).toContain('error:markup');
    expect(
      codes(
        card('<text x="100" y="100" font-size="30" fill="#ffffff">MNaN</text>'),
      ),
    ).toContain('error:placeholder-value');
    expect(
      codes(
        card(
          '<text x="100" y="100" font-size="30" fill="#ffffff">🚨地震</text>',
        ),
      ),
    ).toContain('error:pictograph');
    expect(
      codes(
        card(
          '<text x="100" y="100" font-size="30" fill="#ffffff">長い…</text>',
        ),
      ),
    ).toContain('warn:truncated');
  });

  test('contrastRatio matches WCAG reference values', () => {
    expect(contrastRatio('#ffffff', '#000000')).toBeCloseTo(21, 0);
    expect(contrastRatio('#e67e22', '#ffffff')).toBeCloseTo(2.85, 1);
    expect(contrastRatio('#e67e22', '#111111')).toBeGreaterThan(4.5);
  });

  test('PNG checks: format, dimensions, truncation, size', () => {
    const png = new Uint8Array(64);
    png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
    const view = new DataView(png.buffer);
    view.setUint32(16, 1200);
    view.setUint32(20, 675);
    png.set(new TextEncoder().encode('IEND'), 56);
    expect(pngInfo(png)).toEqual({width: 1200, height: 675, bytes: 64});
    expect(checkFlashPng(png, {expectedWidth: 1200})).toEqual([]);
    // ------------------
    // SVG/PNG整合性：400pxサムネイルは400x225でなければならない。
    // ------------------
    expect(checkFlashPng(png, {expectedWidth: 400}).map(i => i.code)).toContain(
      'png-dimensions',
    );
    const truncated = png.slice();
    truncated.set(new TextEncoder().encode('XXXX'), 56);
    expect(checkFlashPng(truncated).map(i => i.code)).toContain('png-format');
    expect(checkFlashPng(new Uint8Array([1, 2, 3])).map(i => i.code)).toContain(
      'png-format',
    );
    expect(pngInfo(new Uint8Array([1, 2, 3]))).toBeNull();
  });

  test('font fallback: no CJK font means PNG null, SVG still renders', async () => {
    expect(discoverCjkFonts('/nonexistent/font/path.ttf')).toEqual([]);
    const svg = renderEventCardSvg({
      kind: 'quake',
      title: '地震',
      region: '東京都',
      severity: 'high',
    });
    expect(svg).toContain('sans-serif');
    expect(await tryRenderSvgPng(svg, {fontFiles: []})).toBeNull();
  });
});

describe('flash QA regressions fixed in the renderer', () => {
  test('NaN/Infinity/negative numerics are omitted, never rendered', () => {
    const svg = renderEventCardSvg({
      kind: 'quake',
      title: '地震',
      region: '東京都',
      severity: 'high',
      magnitude: Number.NaN,
      depthKm: Number.POSITIVE_INFINITY,
      metadata: {households: -5, tsunamiHeightM: -3, level: 0, mmi: -1},
    });
    expect(svg).not.toContain('NaN');
    expect(svg).not.toContain('Infinity');
    expect(svg).not.toContain('-5');
    const negativeDepth = renderEventCardSvg({
      kind: 'quake',
      title: '地震',
      region: '東京都',
      severity: 'high',
      magnitude: 5.0,
      depthKm: -10,
      metadata: {maxScale: 40},
    });
    expect(negativeDepth).not.toContain('約-10km');
  });

  test('long region never shrinks labels below 16px', () => {
    const svg = renderEventCardSvg({
      kind: 'quake',
      title: '地震',
      severity: 'high',
      region: '非常に長い地域名'.repeat(10),
      latitude: 37.5,
      longitude: 137.3,
      metadata: {maxScale: 50},
    });
    const sizes = [...svg.matchAll(/font-size="([\d.]+)"/g)].map(m =>
      Number(m[1]),
    );
    expect(Math.min(...sizes)).toBeGreaterThanOrEqual(16);
  });

  test('severity chip text is dark on orange/red (contrast)', () => {
    for (const severity of ['high', 'critical', 'medium'] as const) {
      const svg = renderEventCardSvg(
        {
          kind: 'quake',
          title: '地震',
          region: '東京都',
          severity,
        },
        {transition: 'new'},
      );
      // ------------------
      // 最初のテキスト要素は種別チップである。
      // ------------------
      const chip = svg.match(/<text[^>]*fill="([^"]*)"[^>]*>地震<\/text>/);
      expect(chip?.[1]).toBe('#111111');
    }
  });

  test('emoji, bidi controls and lone surrogates are stripped', () => {
    const svg = renderEventCardSvg({
      kind: 'quake',
      title: '🚨地震🌊',
      severity: 'high',
      region: '🚨<東京都>\n多摩\t西部\u202Eevil\uD800',
      latitude: 35.7,
      longitude: 139.7,
      metadata: {maxScale: 50},
    });
    expect(svg).not.toContain('🚨');
    expect(svg).not.toContain('\u202E');
    expect(svg).not.toContain('\uD800');
    expect(svg).toContain('&lt;東京都&gt; 多摩 西部evil');
  });

  test('balanced wrap does not truncate a headline that fits two lines', () => {
    const lines = wrapText(
      '台風第21号 沖縄県宮古島地方に接近',
      572 / 60,
      2,
      true,
    );
    expect(lines.join('')).not.toContain('…');
    expect(lines.length).toBe(2);
  });
});
