import {describe, test} from 'node:test';

import {expect} from 'expect';
import {
  escapeXml,
  eventCardFilename,
  fitSupplement,
  formatJst,
  headlineOf,
  highlightedPrefectures,
  INTENSITY_COLORS,
  kindLabel,
  maxIntensityOf,
  normalizeIntensity,
  primaryMetricOf,
  renderEventCardSvg,
  guidanceSentences,
  shouldAttachFlashImage,
  statusLabel,
  summarizeRegion,
  changeNoteOf,
  supplementSentences,
  timeLabelOf,
  wrapText,
  type EventCardInput,
} from './image.ts';

const quake: EventCardInput = {
  kind: 'quake',
  title: '石川県能登地方で震度5強の地震',
  body: '震源は石川県能登地方、震源の深さは約10km、地震の規模はM5.9と推定されます。津波の心配はありません。',
  region: '石川県能登地方',
  severity: 'high',
  magnitude: 5.9,
  depthKm: 10,
  latitude: 37.5,
  longitude: 137.3,
  occurredAt: '2026-12-12T05:05:00.000Z',
  metadata: {maxScale: 50, reviewStatus: 'preliminary'},
};

describe('flash image svg', () => {
  test('renders a 3-second card: place headline, panel, map, no duplication', () => {
    const svg = renderEventCardSvg(quake, {
      transition: 'new',
      sourceName: '気象庁',
      attribution: '出典: 気象庁',
    });
    expect(svg.startsWith('<svg ')).toBe(true);
    expect(svg).toContain('width="1200" height="675"');
    expect(svg).toContain('地震');
    expect(svg).toContain('速報');
    // ------------------
    // 内部用語は消え、重要度は色のみで示す。
    // ------------------
    expect(svg).not.toContain('重要度');
    expect(svg).not.toContain('新規');
    // ------------------
    // 見出しは場所。パネルが主要指標を担う。
    // ------------------
    expect(svg).toContain('石川県能登地方');
    expect(svg).toContain('12月12日 14:05');
    expect(svg).toContain('M5.9');
    expect(svg).toContain('最大震度');
    expect(svg).toContain('5強');
    expect(svg).toContain(INTENSITY_COLORS['5+']!);
    expect(svg).toContain('震源周辺');
    expect(svg).toContain('全国');
    expect(svg).toContain('赤枠＝表示範囲');
    expect(svg).toContain('対象地域');
    expect(svg).toContain('200km');
    // ------------------
    // 事実が3回繰り返されず、文が途中で途切れない。
    // ------------------
    expect(svg).not.toContain('震源は石川県能登地方');
    expect(svg).not.toContain('…');
    // ------------------
    // 最小フォントサイズによりサムネイル文字を可能な限り大きく保つ。
    // ------------------
    const sizes = [...svg.matchAll(/font-size="(\d+)"/g)].map(m =>
      Number(m[1]),
    );
    expect(Math.min(...sizes)).toBeGreaterThanOrEqual(16);
    expect(svg).toContain('<path');
    expect(svg).toContain('出典: 気象庁');
    expect(svg).toContain('速報値');
    expect(svg.endsWith('</svg>')).toBe(true);
  });

  test('review status drives the footer note and magnitude scale shows', () => {
    const reviewed = renderEventCardSvg({
      ...quake,
      title: 'M4.9 フィリピン',
      region: 'フィリピン',
      magnitude: 4.9,
      latitude: 5.5,
      longitude: 125.5,
      metadata: {reviewStatus: 'reviewed', magType: 'mb'},
    });
    expect(reviewed).toContain('精査値：提供元で精査済みの値です。');
    expect(reviewed).not.toContain('速報値');
    expect(reviewed).toContain('M4.9（mb）');
    const unknown = renderEventCardSvg({
      ...quake,
      metadata: {maxScale: 50},
    });
    // ------------------
    // 出典が示す状態なし：中立的な注意書きとし、速報値とは表示しない。
    // ------------------
    expect(unknown).toContain('後続報で変わることがあります');
    expect(unknown).not.toContain('速報値');
    expect(unknown).not.toContain('精査値');
  });

  test('escapes markup and strips control characters', () => {
    const svg = renderEventCardSvg({
      ...quake,
      title: '<script>alert("x")</script> & 地震\u0001',
      region: '<script>A&B</script>',
    });
    expect(svg).not.toContain('<script>');
    expect(svg).toContain('&lt;script&gt;');
    expect(svg).toContain('&amp;');
    expect(svg).not.toContain('\u0001');
    expect(escapeXml('a&<>"\'')).toBe('a&amp;&lt;&gt;&quot;&apos;');
  });

  test('no coordinates: no map, still a complete card', () => {
    const svg = renderEventCardSvg({
      kind: 'warning',
      title: '大雨警報',
      region: '東京都',
      severity: 'medium',
      occurredAt: null,
    });
    expect(svg).not.toContain('震源周辺');
    expect(svg).toContain('警報・注意報');
    expect(svg).toContain('東京都');
  });

  test('overseas epicentre gets a local map window and MMI, unconverted', () => {
    const svg = renderEventCardSvg({
      kind: 'quake',
      title: 'スマトラ島南部でM6.5',
      region: 'スマトラ島南部',
      severity: 'high',
      magnitude: 6.5,
      latitude: -2.52,
      longitude: 102.31,
      occurredAt: '2026-12-12T00:00:00.000Z',
      metadata: {mmi: 6.1},
    });
    expect(svg).toContain('発生地点周辺');
    expect(svg).toContain('世界');
    expect(svg).toContain('地震の規模');
    expect(svg).toContain('M6.5');
    expect(svg).toContain('MMI');
    expect(svg).toContain('6.1');
    expect(svg).not.toContain('最大震度');
  });

  test('eew card carries the estimate disclaimer and forecast labels', () => {
    const svg = renderEventCardSvg({
      kind: 'eew',
      title: '緊急地震速報（警報）',
      region: '宮城県沖',
      severity: 'critical',
      magnitude: 7.1,
      latitude: 38.2,
      longitude: 142.7,
      metadata: {maxIntensity: '6弱'},
    });
    expect(svg).toContain('予想最大震度');
    expect(svg).toContain('6弱');
    expect(svg).toContain(
      '推定値です。公式発表を確認してください（本情報は非公式です）',
    );
  });

  test('long title/body never dangle with an ellipsis', () => {
    const long = '非常に長いタイトルです。'.repeat(20);
    const svg = renderEventCardSvg({
      kind: 'evacuation',
      title: long,
      body: long,
      severity: 'critical',
      region: '某市',
      metadata: {level: 4},
    });
    expect(svg).not.toContain('…');
    expect(svg).toContain('警戒レベル');
    expect(svg).not.toContain(long);
  });

  test('status words are reader-facing', () => {
    expect(statusLabel('new')).toBe('速報');
    expect(statusLabel('updated')).toBe('続報');
    expect(statusLabel('recovered')).toBe('解除');
    expect(statusLabel('expired')).toBe('終了');
    expect(statusLabel(undefined)).toBeNull();
  });

  test('resolved power outage card shows recovery, not ongoing outage', () => {
    const svg = renderEventCardSvg({
      kind: 'power-outage',
      title: '停電情報 関西電力 和歌山県橋本市 約10軒',
      body: '和歌山県橋本市で約10軒が停電しています。復旧見込みは電力会社の発表を確認してください。',
      region: '和歌山県橋本市',
      severity: 'low',
      status: 'resolved',
      occurredAt: '2026-12-13T18:37:00.000Z',
      metadata: {households: 10, restorationEstimate: '未定'},
    });
    expect(svg).toContain('停電復旧');
    expect(svg).toContain('復旧');
    expect(svg).toContain('0戸');
    expect(svg).toContain('停電は復旧しました');
    expect(svg).not.toContain('10戸');
    expect(svg).not.toContain('停電しています');
    expect(svg).not.toContain('復旧見込み');
  });

  test('closed kinds never claim ongoing state', () => {
    const cases: EventCardInput[] = [
      {
        kind: 'evacuation',
        title: '避難指示（警戒レベル4）某市全域',
        body: '危険な場所から全員避難してください。',
        region: '某市',
        severity: 'critical',
        status: 'resolved',
        metadata: {level: 4},
      },
      {
        kind: 'warning',
        title: '大雨警報 東京都多摩西部',
        body: '大雨警報が発表されています。',
        region: '東京都多摩西部',
        severity: 'medium',
        status: 'resolved',
        metadata: {phenomena: ['大雨警報']},
      },
      {
        kind: 'road-closure',
        title: '国道1号 通行止',
        body: '全面通行止です。',
        region: '某県',
        severity: 'medium',
        status: 'resolved',
      },
      {
        kind: 'telecom-outage',
        title: '通信障害 ドコモ',
        body: '通信障害が発生しています。',
        region: '全国',
        severity: 'medium',
        status: 'resolved',
      },
    ];
    for (const event of cases) {
      const svg = renderEventCardSvg(event);
      expect(svg).toMatch(/解除|復旧/);
      expect(svg).not.toContain('発表中');
      expect(svg).not.toContain('全員避難してください');
      expect(svg).not.toContain('全面通行止です');
      expect(svg).not.toContain('発生しています');
    }
  });

  test('headline derivation per kind', () => {
    expect(headlineOf(quake)).toBe('石川県能登地方');
    expect(
      headlineOf({
        kind: 'eew',
        title: '緊急地震速報（警報）宮城県沖で強い揺れ',
        region: '宮城県沖',
        severity: 'critical',
      }),
    ).toBe('宮城県沖');
    expect(
      headlineOf({
        kind: 'tsunami',
        title: '津波警報 岩手県・宮城県の沿岸部',
        region: '岩手県・宮城県',
        severity: 'critical',
      }),
    ).toBe('津波警報');
    expect(
      headlineOf({
        kind: 'evacuation',
        title: '避難指示（警戒レベル4）某市全域に発令',
        region: '某市',
        severity: 'critical',
      }),
    ).toBe('避難指示');
    expect(
      headlineOf({
        kind: 'warning',
        title: '大雨警報（土砂災害）東京都多摩西部',
        region: '東京都多摩西部',
        severity: 'medium',
      }),
    ).toBe('大雨警報（土砂災害）');
    // ------------------
    // 地域名で切った後に開き括弧が残らない。
    // ------------------
    expect(
      headlineOf({
        kind: 'quake-advisory',
        title: '地震解説情報（石川県能登地方）',
        region: '石川県能登地方',
        severity: 'medium',
      }),
    ).toBe('地震解説情報');
  });

  test('earthquake facts do not leak onto non-earthquake cards', () => {
    const svg = renderEventCardSvg({
      kind: 'typhoon',
      title: '台風第21号',
      region: '沖縄県宮古島地方',
      severity: 'high',
      magnitude: 9.9,
      depthKm: 999,
      metadata: {maxScale: 70},
    });
    expect(svg).not.toContain('最大震度');
    expect(svg).not.toContain('M9.9');
    expect(svg).not.toContain('深さ');
    expect(svg).not.toContain('震度7：');
  });

  test('primary metric per kind, only from present data', () => {
    expect(primaryMetricOf(quake)?.value).toBe('5強');
    expect(
      primaryMetricOf({
        kind: 'tsunami',
        title: '津波警報',
        severity: 'critical',
        body: '予想される津波の高さは3mです。',
      }),
    ).toEqual({
      label: '予想される津波の高さ',
      value: '3m',
      color: '#e74c3c',
    });
    expect(
      primaryMetricOf({
        kind: 'evacuation',
        title: '避難指示',
        severity: 'critical',
        metadata: {level: 4},
      })?.value,
    ).toBe('4');
    expect(
      primaryMetricOf({
        kind: 'quake',
        title: '海外',
        severity: 'high',
        magnitude: 6.5,
      })?.value,
    ).toBe('M6.5');
    expect(
      primaryMetricOf({
        kind: 'warning',
        title: '大雨警報',
        severity: 'medium',
      }),
    ).toBeNull();
  });

  test('supplement keeps action/outlook, drops restatements', () => {
    expect(supplementSentences(quake)).toEqual(['津波の心配はありません。']);
    const eew = supplementSentences({
      kind: 'eew',
      title: 'x',
      severity: 'critical',
      body: '宮城県で強い揺れが予想されます。落ち着いて身の安全を確保してください。',
    });
    // ------------------
    // 表示順は出典に従い、両文とも残る。
    // ------------------
    expect(eew.join('')).toContain('身の安全');
    const lines = fitSupplement(
      [
        '対象地区の方は直ちに指定避難所へ避難してください。',
        '夜間の移動は危険なため、周囲の状況を確認しながら行動してください。',
      ],
      20,
      2,
    );
    expect(lines.length).toBeLessThanOrEqual(2);
    expect(lines.join('')).not.toContain('…');
  });

  test('highlighted prefectures from region text and epicentre', () => {
    expect(highlightedPrefectures(quake)).toContain('石川県');
    expect(
      highlightedPrefectures({
        kind: 'tsunami',
        title: '津波警報',
        severity: 'critical',
        region: '岩手県・宮城県・福島県',
        latitude: 38.5,
        longitude: 142.0,
      }),
    ).toEqual(expect.arrayContaining(['岩手県', '宮城県', '福島県']));
    expect(
      highlightedPrefectures({
        kind: 'quake',
        title: '海外',
        severity: 'high',
        region: 'スマトラ島南部',
        latitude: -2.52,
        longitude: 102.31,
      }),
    ).toEqual([]);
  });

  test('intensity normalization covers aliases and p2p scale codes', () => {
    expect(normalizeIntensity('5弱')).toBe('5-');
    expect(normalizeIntensity('5+')).toBe('5+');
    expect(normalizeIntensity(50)).toBe('5+');
    expect(normalizeIntensity(70)).toBe('7');
    expect(normalizeIntensity('不明')).toBeNull();
    expect(normalizeIntensity(null)).toBeNull();
    expect(maxIntensityOf({metadata: {max_int: '6-'}})).toBe('6-');
    expect(maxIntensityOf({metadata: {}})).toBeNull();
    // ------------------
    // 気象庁公式パレットを固定する。
    // ------------------
    expect(INTENSITY_COLORS).toEqual({
      '1': '#F2F2FF',
      '2': '#00AAFF',
      '3': '#0041FF',
      '4': '#FAE696',
      '5-': '#FFE600',
      '5+': '#FF9900',
      '6-': '#FF2800',
      '6+': '#A50021',
      '7': '#B40068',
    });
  });

  test('wrapText and formatJst edge cases', () => {
    expect(wrapText('', 10, 2)).toEqual([]);
    expect(wrapText('短い', 10, 2)).toEqual(['短い']);
    const lines = wrapText('あ'.repeat(30), 10, 2);
    expect(lines.length).toBe(2);
    expect(lines[1]!.endsWith('…')).toBe(true);
    expect(formatJst(null)).toBeNull();
    expect(formatJst('not-a-date')).toBeNull();
    expect(formatJst('2026-12-09T11:34:00+00:00')).toBe(
      '2026年12月9日 20時34分ごろ (JST)',
    );
  });

  test('wrapText avoids breaking inside katakana words', () => {
    const lines = wrapText('アムチトカ（アラスカ）の東約72km', 9, 2, true);
    expect(lines.join('')).toContain('アラスカ');
    expect(lines.some(l => l.endsWith('アラス'))).toBe(false);
    const lines2 = wrapText('トベロ（インドネシア）の北西178km', 9, 2, true);
    expect(lines2.some(l => l.endsWith('インドネシ'))).toBe(false);
  });

  test('no occurredAt falls back to detection time; internal body filtered', () => {
    const svg = renderEventCardSvg({
      kind: 'evacuation',
      title: '避難情報 和歌山市 レベル4',
      body: 'badges=避難指示 source=crisis.yahoo.co.jp',
      region: '和歌山市',
      severity: 'high',
      occurredAt: null,
      firstSeenAt: '2026-12-12T06:00:00.000Z',
      metadata: {level: 4},
    });
    expect(svg).toContain('検知 12月12日 15:00');
    expect(svg).not.toContain('badges=');
    expect(
      supplementSentences({
        kind: 'evacuation',
        title: 'x',
        severity: 'high',
        body: 'badges=避難指示 source=crisis.yahoo.co.jp',
      }),
    ).toEqual([]);
  });

  test('tsunami no-danger note suppresses evacuation guidance', () => {
    const event = {
      kind: 'tsunami' as const,
      title: '津波情報 アムチトカの東約72km',
      severity: 'high' as const,
      body:
        '区分: 津波情報\n発表時刻: 2026-12-11 22:24 JST\n' +
        '注記: この地震による津波の危険はありません。',
    };
    expect(guidanceSentences(event)).toEqual(['津波の心配はありません。']);
    expect(supplementSentences(event)).toContain(
      'この地震による津波の危険はありません。',
    );
    const svg = renderEventCardSvg(event);
    expect(svg).not.toContain('高い場所へ避難');
  });

  test('antimeridian overview draws footprint on both edges', () => {
    const svg = renderEventCardSvg({
      kind: 'tsunami',
      title: '津波情報 アムチトカ（アラスカ）の東約72km',
      region: 'アムチトカ（アラスカ）の東約72km',
      severity: 'high',
      latitude: 51.5,
      longitude: 179.5,
      occurredAt: '2026-12-11T13:24:00.000Z',
    });
    const frames = svg.match(/stroke="#c0392b" stroke-width="2"\/>/g) ?? [];
    expect(frames.length).toBeGreaterThanOrEqual(2);
  });

  test('guidance, time-kind label, and headline dedup', () => {
    expect(
      guidanceSentences({
        kind: 'evacuation',
        title: 'x',
        severity: 'high',
        metadata: {level: 4},
      })[0],
    ).toContain('全員避難');
    expect(
      guidanceSentences({kind: 'power-outage', title: 'x', severity: 'low'})[0],
    ).toContain('復旧の見込みは、電力会社');
    const svg = renderEventCardSvg({
      kind: 'power-outage',
      title: '停電情報 中部電力 岐阜県高山市 約20軒',
      region: '岐阜県高山市',
      severity: 'low',
      occurredAt: '2026-12-12T06:00:00.000Z',
      metadata: {households: 20},
    });
    expect(svg).toContain('発生 12月12日 15:00');
    expect(svg).not.toContain('約20軒');
    expect(svg).toContain('20戸');
    const road = renderEventCardSvg({
      kind: 'road-closure',
      title: '国道169号 熊野市七色ダム～三重・和歌山県境 通行止（舗装工事）',
      region: '三重県',
      severity: 'low',
      occurredAt: '2026-12-12T06:40:00.000Z',
      metadata: {cause: '舗装工事'},
    });
    expect(road).toContain('規制内容');
    expect(road).toContain('発表 12月12日 15:40');
    expect(road).not.toContain('対象地域');
    expect(road).toContain('規制期間と迂回路');
  });

  test('flash kinds match the old attachment set', () => {
    for (const k of ['quake', 'eew', 'tsunami', 'volcano', 'evacuation']) {
      expect(shouldAttachFlashImage(k)).toBe(true);
    }
    expect(shouldAttachFlashImage('forecast')).toBe(false);
    expect(eventCardFilename({kind: 'quake'})).toBe('atlas-quake.svg');
    expect(eventCardFilename({kind: 'quake'}, 'png')).toBe('atlas-quake.png');
    expect(kindLabel('quake')).toBe('地震');
    expect(kindLabel('unknown-kind')).toBe('unknown-kind');
  });

  test('intensityAreas colour prefectures only when provided', () => {
    const withAreas = renderEventCardSvg({
      ...quake,
      metadata: {
        maxScale: 50,
        intensityAreas: [
          {name: '石川県', scale: 50},
          {prefecture: '富山県', intensity: '4'},
          {name: '存在しない県', scale: 70},
          {name: '新潟県', scale: '不明'},
        ],
      },
    });
    // ------------------
    // 石川県の塗りは公式の5+色をパス塗りとして使う。
    // ------------------
    expect(withAreas).toContain(`fill="${INTENSITY_COLORS['5+']}"`);
    expect(withAreas).toContain(`fill="${INTENSITY_COLORS['4']}"`);
    const without = renderEventCardSvg(quake);
    // ------------------
    // 凡例チップは同じ色を使う。都道府県の塗りにより凡例のみのカードより
    // 出現が1回多くなる。
    // ------------------
    const count = (svg: string, color: string) =>
      svg.split(`fill="${color}"`).length - 1;
    expect(count(withAreas, INTENSITY_COLORS['4']!)).toBe(
      count(without, INTENSITY_COLORS['4']!) + 1,
    );
  });

  test('geo data covers all 47 prefectures with decodable rings', async () => {
    const {JP_PREFECTURES, japanPrefectures, worldRings, decodeRings} =
      await import('./geo-data.ts');
    expect(JP_PREFECTURES.length).toBe(47);
    expect(JP_PREFECTURES.map(p => p.name)).toContain('静岡県');
    for (const pref of japanPrefectures()) {
      expect(pref.rings.length).toBeGreaterThan(0);
      for (const ring of pref.rings) {
        expect(ring.length).toBeGreaterThanOrEqual(4);
        for (const [lon, lat] of ring) {
          expect(lon).toBeGreaterThan(122);
          expect(lon).toBeLessThan(154);
          expect(lat).toBeGreaterThan(20);
          expect(lat).toBeLessThan(46);
        }
      }
    }
    expect(worldRings().length).toBeGreaterThan(100);
    expect(decodeRings('')).toEqual([]);
    expect(decodeRings('139000,35000,1000,500,-1000,-500')).toEqual([
      [
        [139, 35],
        [140, 35.5],
        [139, 35],
      ],
    ]);
  });
});

describe('flash image completeness (no truncated meaning)', () => {
  test('multi-area regions are summarized, never cut mid-name', () => {
    expect(
      summarizeRegion('東京都多摩西部・埼玉県秩父地方・神奈川県西部'),
    ).toBe('東京都多摩西部ほか2地域');
    expect(summarizeRegion('岩手県・宮城県')).toBe('岩手県・宮城県');
  });

  test('tsunami without height states advisory status, not magnitude', () => {
    const svg = renderEventCardSvg({
      kind: 'tsunami',
      title: '津波情報 アムチトカ（アラスカ）の東約72km',
      body: '津波の心配はありません。',
      region: 'アムチトカ（アラスカ）の東約72km',
      severity: 'medium',
      magnitude: 5.2,
      latitude: 51.5,
      longitude: 179.5,
    });
    expect(svg).toContain('心配なし');
    expect(svg).not.toContain('海岸や河口付近から離れ');
    expect(svg).not.toContain('…');
  });

  test('long headline shrinks instead of truncating', () => {
    const svg = renderEventCardSvg({
      kind: 'warning',
      title: '大雨警報（土砂災害）東京都多摩西部・埼玉県秩父地方・神奈川県西部',
      body: '土砂災害の危険度が高まっています。避難してください。',
      region: '東京都多摩西部・埼玉県秩父地方・神奈川県西部',
      severity: 'high',
      latitude: 35.7,
      longitude: 139.3,
    });
    expect(svg).not.toContain('…');
    expect(svg).toContain('ほか2地域');
  });

  test('factual body sentences are shown, not replaced by generic guidance', () => {
    const sentences = supplementSentences({
      kind: 'volcano',
      title: '噴火警報 桜島',
      body: '桜島で爆発的噴火が発生し、噴煙が火口縁上3000mまで上がりました。',
      severity: 'high',
    });
    expect(sentences.join('')).toContain('3000m');
  });
  test('fact sentences outrank guidance in supplement selection', () => {
    const sentences = supplementSentences({
      kind: 'dam',
      title: '放流通知 高知県早明浦ダム',
      body:
        '川に近づかないでください。安全な場所へ移動してください。' +
        '注意してください。放流により下流の水位が上昇します。',
      severity: 'medium',
    });
    expect(sentences.join('')).toContain('放流により下流の水位が上昇します');
  });

  test('primary panels for warning/forecast/river/eew/volcano', () => {
    expect(
      primaryMetricOf({
        kind: 'warning',
        title: '石川県気象警報・注意報',
        severity: 'medium',
        metadata: {phenomena: ['雷注意報', '波浪警報']},
      })?.value,
    ).toBe('波浪警報');
    expect(
      primaryMetricOf({
        kind: 'forecast',
        title: '静岡県府県天気予報',
        severity: 'info',
        metadata: {weather: ['晴れ', 'くもり']},
      })?.value,
    ).toBe('晴れ → くもり');
    expect(
      primaryMetricOf({
        kind: 'river',
        title: '河川水位 東京都 水防団待機水位超過',
        severity: 'low',
        metadata: {state: '水防団待機水位超過', levelM: 2.16},
      }),
    ).toEqual({
      label: '水位 2.16m',
      value: '水防団待機水位',
      color: expect.any(String),
    });
    expect(
      primaryMetricOf({
        kind: 'eew',
        title: '緊急地震速報 福島県沖',
        severity: 'high',
        metadata: {},
      })?.value,
    ).toBe('発表中');
    expect(
      primaryMetricOf({
        kind: 'volcano',
        title: '降灰予報（定時） 桜島',
        severity: 'medium',
        metadata: {level: 3},
      })?.label,
    ).toBe('噴火警戒レベル');
    expect(
      headlineOf({
        kind: 'volcano',
        title: '火山名 桜島 降灰予報（定時）',
        region: '桜島',
        severity: 'medium',
      }),
    ).toBe('桜島');
  });

  test('highlight matching covers suffix-less names without false positives', () => {
    const hl = (region: string, latitude?: number, longitude?: number) =>
      highlightedPrefectures({
        kind: 'warning',
        title: '警報',
        severity: 'medium',
        region,
        latitude,
        longitude,
      });
    // ------------------
    // 接尾辞なし表記（大阪市・京都市・東京23区）を拾う。
    // ------------------
    expect(hl('大阪市')).toEqual(['大阪府']);
    expect(hl('京都市')).toEqual(['京都府']);
    expect(hl('東京23区')).toEqual(['東京都']);
    // ------------------
    // 「東京都」を京都府と誤判定しない。
    // ------------------
    expect(hl('東京都多摩西部')).toEqual(['東京都']);
    // ------------------
    // 「全国」は代表点の都道府県だけを塗らない。
    // ------------------
    expect(hl('全国', 35.68, 139.69)).toEqual([]);
    // ------------------
    // 沖縄も国内地図の対象で、強調が付く。
    // ------------------
    expect(hl('沖縄県宮古島地方', 24.8, 125.3)).toContain('沖縄県');
  });

  test('generic map uses the municipality base and bold labels', () => {
    const tsunami = renderEventCardSvg(
      {
        kind: 'tsunami',
        title: '津波警報 岩手県・宮城県の沿岸部',
        body: '予想される津波の高さは3mです。高台へ避難してください。',
        region: '岩手県・宮城県',
        severity: 'critical',
        latitude: 38.5,
        longitude: 142.0,
        metadata: {tsunamiHeightM: 3},
      },
      {attribution: '出典: 気象庁'},
    );
    // ------------------
    // 強調は斜線＋導出辺の太い橙輪郭で、凡例・フッターは太字。
    // ------------------
    expect(tsunami).toContain('fill="url(#atlas-target-hatch)"');
    expect(tsunami).toContain('stroke="#c75b12"');
    expect(tsunami).toContain(
      'font-weight="bold" fill="#d7e3f2">対象地域</text>',
    );
    expect(tsunami).toContain('letter-spacing="1"');
    expect(tsunami).not.toContain('textLength');
    // ------------------
    // 沖縄の台風も海外地図ではなく国内地図で描く。
    // ------------------
    const typhoon = renderEventCardSvg({
      kind: 'typhoon',
      title: '台風第21号 沖縄県宮古島地方に接近',
      body: '暴風に警戒してください。',
      region: '沖縄県宮古島地方',
      severity: 'high',
      latitude: 24.8,
      longitude: 125.3,
    });
    expect(typhoon).toContain('対象地域周辺');
    expect(typhoon).toContain('fill="url(#atlas-target-hatch)"');
    // ------------------
    // 海外は世界地図で、国内強調の斜線は出ない。
    // ------------------
    const overseas = renderEventCardSvg({
      kind: 'global-alert',
      title: '海外警報 スマトラ島南部でM6.5',
      body: '現地の情報に注意してください。',
      region: 'スマトラ島南部',
      severity: 'high',
      latitude: -2.52,
      longitude: 102.31,
    });
    expect(overseas).toContain('発生地点周辺');
    expect(overseas).not.toContain('fill="url(#atlas-target-hatch)"');
  });

  test('card audit: partial lift and downgrade are surfaced', () => {
    const partial = {
      kind: 'warning' as const,
      title: '大雨警報 京都府',
      body: '京都府北部では警報が解除されました。一部の地域で解除されていますが、南部では大雨警報が継続中です。',
      region: '京都府',
      severity: 'high' as const,
      occurredAt: '2026-12-14T00:00:00.000Z',
    };
    expect(changeNoteOf(partial)?.label).toBe('一部解除');
    expect(supplementSentences(partial)[0]).toContain('解除');
    expect(renderEventCardSvg(partial)).toContain('一部解除');
    const downgrade = {
      ...partial,
      body: '大雨警報から注意報に切り替えられました。引き続き注意してください。',
    };
    expect(changeNoteOf(downgrade)?.label).toBe('格下げ');
    // --------------------------------------------------------------
    // 格上げと、水位など警戒段階以外の引き下げは格下げではない。
    // --------------------------------------------------------------
    expect(
      changeNoteOf({
        ...partial,
        body: '大雨注意報から警報に切り替えられました。',
      }),
    ).toBeNull();
    expect(
      changeNoteOf({
        ...partial,
        body: '警戒レベル3から警戒レベル4に切り替えられました。',
      }),
    ).toBeNull();
    expect(
      changeNoteOf({
        kind: 'dam',
        title: 'ダム放流情報',
        body: 'ダムの水位が引き下げられました。',
        severity: 'low',
      }),
    ).toBeNull();
  });

  test('card audit: time labels by kind', () => {
    const base = {title: 'x', severity: 'low' as const};
    expect(timeLabelOf({...base, kind: 'tide'})).toBe('観測');
    expect(timeLabelOf({...base, kind: 'river'})).toBe('観測');
    expect(timeLabelOf({...base, kind: 'quake'})).toBe('発生');
    expect(timeLabelOf({...base, kind: 'warning'})).toBe('発表');
    expect(
      timeLabelOf({
        ...base,
        kind: 'forecast',
        metadata: {targetDate: '2026-12-15T00:00:00+09:00'},
      }),
    ).toBe('対象');
    expect(timeLabelOf({...base, kind: 'forecast'})).toBe('発表');
  });

  test('card audit: long supplement is not silently dropped', () => {
    const lines = fitSupplement(
      [
        '対象地区の方は直ちに指定避難所へ避難してください。',
        '夜間の移動は危険なため周囲を確認してください。',
        '河川の水位は上昇を続けています。',
      ],
      20,
      2,
    );
    expect(lines.join('')).toContain('公式発表で確認');
    const long = supplementSentences({
      kind: 'warning',
      title: '大雨警報',
      severity: 'high',
      body:
        '前線の影響で大雨となり、土砂災害の危険度が非常に高まっている地域があります。' +
        '河川の増水や氾濫にも厳重に警戒し、危険な場所には近づかないでください。' +
        '自治体からの避難情報にも注意してください。'.repeat(4),
    });
    expect(long.length).toBeGreaterThan(0);
    expect(long.every(x => x.length <= 200)).toBe(true);
  });

  test('card audit: headline wrap avoids word-internal breaks', () => {
    const lines = wrapText(
      '気象警報注意報発表京都府北部丹後舞鶴綾部福知山',
      10,
      3,
      true,
    );
    expect(lines.join('')).toContain('京都府');
    expect(lines.some(l => l.endsWith('京都'))).toBe(false);
  });
});
