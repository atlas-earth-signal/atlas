import {describe, test} from 'node:test';

import {expect} from 'expect';
import {renderEventCardSvg} from './image.ts';
import {
  hasIntensityDistribution,
  intensityCounts,
  intensityPointsOf,
  japanMunicipalityShapes,
  matchMunicipalities,
  maxIntensityByPrefecture,
  municipalityRegions,
  prefectureAtPoint,
  prefectureBorderSegments,
  prefectureWithinBounds,
  regionRepresentativePoint,
  regionScalesOf,
  renderQuakeDistributionSvg,
  tsunamiStatusOf,
} from './quake-map.ts';
import {JP_INTENSITY_REGIONS} from './region-data.ts';
import {JP_MUNICIPALITIES} from './municipality-data.ts';
import {decodeRings} from '@atlas/core';

const points = [
  {pref: '群馬県', addr: '前橋市', scale: 50, isArea: false},
  {pref: '群馬県', addr: '高崎市', scale: 45, isArea: false},
  {pref: '栃木県', addr: '足利市', scale: 40, isArea: false},
  {pref: '埼玉県', addr: 'さいたま市', scale: 40, isArea: false},
  {pref: '東京都', addr: '千代田区', scale: 20, isArea: false},
  {pref: '群馬県', addr: '群馬県南部', scale: 50, isArea: true},
  {pref: '群馬県', addr: '前橋市', scale: 99, isArea: false},
];

const quake = {
  kind: 'quake' as const,
  title: '地震情報 群馬県南部 M5.4',
  region: '群馬県南部',
  severity: 'high' as const,
  magnitude: 5.4,
  depthKm: 40,
  latitude: 36.42,
  longitude: 139.06,
  occurredAt: '2099-01-01T10:00:00+09:00',
  firstSeenAt: '2099-01-01T10:03:00+09:00',
  metadata: {
    maxScale: 50,
    tsunamiStatus: 'none',
    intensityPoints: points,
    sourceUpdatedAt: '2099-01-01T10:03:00+09:00',
  },
};

describe('quake intensity distribution map', () => {
  test('points are validated and matched to municipalities', () => {
    const parsed = intensityPointsOf(quake);
    expect(parsed.length).toBe(6);
    const matched = matchMunicipalities(parsed);
    // ------------------
    // 政令指定都市名のみの観測は全行政区へ対応付く。
    // ------------------
    expect(
      [...matched.keys()].filter(m => m.name === 'さいたま市').length,
    ).toBeGreaterThan(1);
    expect([...matched.values()]).not.toContain('7');
  });

  test('real addr forms match by longest prefix', () => {
    const matched = matchMunicipalities(
      intensityPointsOf({
        metadata: {
          intensityPoints: [
            {pref: '群馬県', addr: '前橋市大手町', scale: 50, isArea: false},
            {pref: '熊本県', addr: '熊本中央区大江', scale: 40, isArea: false},
            {pref: '北海道', addr: '函館市泊町', scale: 40, isArea: false},
          ],
        },
      }),
    );
    expect([...matched.keys()].map(m => `${m.name}${m.ward}`).sort()).toEqual([
      '函館市',
      '前橋市',
      '熊本市中央区',
    ]);
  });

  test('region scales come from area reports and station maxima', () => {
    const scales = regionScalesOf(intensityPointsOf(quake));
    // ------------------
    // 地域発表（群馬県南部5強）と観測点最大の両方から求める。
    // ------------------
    expect(scales.get('群馬県南部')).toBe('5+');
    expect(scales.get('栃木県南部')).toBe('4');
    expect(scales.get('埼玉県南部')).toBe('4');
    expect(scales.get('東京都２３区')).toBe('2');
    // ------------------
    // 観測の無い区域は含めない（補間しない）。
    // ------------------
    expect(scales.has('群馬県北部')).toBe(false);
  });

  test('counts include zero classes up to the maximum', () => {
    expect(intensityCounts(intensityPointsOf(quake))).toEqual([
      {scale: '1', count: 0},
      {scale: '2', count: 1},
      {scale: '3', count: 0},
      {scale: '4', count: 2},
      {scale: '5-', count: 1},
      {scale: '5+', count: 2},
    ]);
    expect(maxIntensityByPrefecture(intensityPointsOf(quake))[0]).toEqual({
      pref: '群馬県',
      scale: '5+',
    });
  });

  test('renders the distribution layout with attribution', () => {
    expect(hasIntensityDistribution(quake)).toBe(true);
    const svg = renderQuakeDistributionSvg(quake, {
      attribution: '出典: 気象庁（再配信: P2P地震情報）',
      valueNote: '速報値：後続報で変わることがあります。',
    })!;
    expect(svg).toContain('各地域の震度情報');
    expect(svg).toContain('Seismic Intensity Area Report');
    expect(svg).toContain('最大震度');
    expect(svg).toContain('5+');
    expect(svg).toContain('心配なし');
    expect(svg).toContain('震度別 観測地点数');
    expect(svg).toContain('国土数値情報');
    expect(svg).toContain('気象庁GISデータ');
    expect(svg).toContain('区域の色は各地域の最大震度です');
    expect(svg).toContain('CC BY 4.0');
    expect(svg).not.toContain('NaN');
    // ------------------
    // 通常カード入口からも分布図になる。
    // ------------------
    expect(renderEventCardSvg(quake)).toContain('各地域の震度情報');
  });

  test('region assignment has no gaps or cross-prefecture errors', () => {
    const assignments = municipalityRegions();
    // ------------------
    // 未割り当て断片があると塗りの中で白抜けになる。
    // ------------------
    expect(assignments.filter(a => a.region === null)).toEqual([]);
    // ------------------
    // 細分区域は都道府県内の発表単位のため、区域名が自都道府県で
    // 始まらない割り当ては誤り（東京都の島嶼区域と北海道を除く）。
    // 重心1点判定では神川町・笠松町が隣県区域へ誤割り当てされていた。
    // ------------------
    const cross = assignments.filter(a => {
      if (a.pref === '北海道' || a.pref === '東京都') return false;
      const base = a.pref.replace(/[都道府県]$/, '');
      return !a.region!.startsWith(base);
    });
    expect(cross).toEqual([]);
    const regionOf = (name: string) =>
      assignments.filter(a => a.name === name).map(a => a.region);
    expect(regionOf('神川町')).toEqual(['埼玉県北部']);
    expect(regionOf('笠松町')).toEqual(['岐阜県美濃中西部']);
    expect(regionOf('中札内村')).toEqual(['十勝地方南部']);
    // ------------------
    // 小島断片も近傍区域へ寄せて白抜けを防ぐ。
    // ------------------
    expect(regionOf('四日市市')).toEqual([
      '三重県北部',
      '三重県北部',
      '三重県北部',
    ]);
    expect(regionOf('境港市')).toEqual(['鳥取県西部', '鳥取県西部']);
  });

  test('every one of the 188 regions has fill shapes in one prefecture', () => {
    // ------------------
    // 全域確認（scripts/quake-map-qa.ts のシート）の自動側。
    // 空の区域があると発表されても塗れず、複数都道府県にまたがる
    // 区域は割り当て誤りの兆候になる。
    // ------------------
    const assignments = municipalityRegions();
    expect(JP_INTENSITY_REGIONS.length).toBe(188);
    for (const region of JP_INTENSITY_REGIONS) {
      const shapes = assignments.filter(a => a.region === region);
      expect(shapes.length).toBeGreaterThan(0);
      expect(new Set(shapes.map(a => a.pref)).size).toBe(1);
    }
  });

  test('badge representative point exists for every region', () => {
    // ------------------
    // 全188区域で代表点が取れること。区域外（海・隣区域）への
    // 配置は regionRepresentativePoint が構成市区町村の重心へ
    // 寄せることで防ぐ（単純平均では30区域が区域外だった）。
    // ------------------
    const assignments = municipalityRegions();
    const inRings = (
      lon: number,
      lat: number,
      rings: [number, number][][],
    ): boolean => {
      let inside = false;
      for (const ring of rings) {
        let j = ring.length - 1;
        for (let i = 0; i < ring.length; i++) {
          const [xi, yi] = ring[i]!;
          const [xj, yj] = ring[j]!;
          if (
            yi > lat !== yj > lat &&
            lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi
          ) {
            inside = !inside;
          }
          j = i;
        }
      }
      return inside;
    };
    for (const region of JP_INTENSITY_REGIONS) {
      const point = regionRepresentativePoint(region);
      expect(point).not.toBeNull();
      // ------------------
      // 代表点はその区域の市区町村ポリゴン内にあること。
      // ------------------
      const insideOwn = JP_MUNICIPALITIES.some(
        (muni, index) =>
          assignments[index]!.region === region &&
          inRings(
            point![0],
            point![1],
            decodeRings(muni.rings) as [number, number][][],
          ),
      );
      expect(insideOwn).toBe(true);
    }
  });

  test('prefecture borders derive from municipality polygons', () => {
    // ------------------
    // 県境・海岸線は塗りと同じ市区町村ポリゴンから導出する。
    // 別出典（Natural Earth）の県境を重ねると輪郭が数pxずれて
    // 二重線になるため、辺の両端が市区町村ポリゴンの頂点と
    // 一致すること、県境が片側だけ描かれることを固定する。
    // ------------------
    const segments = prefectureBorderSegments();
    expect(segments.length).toBeGreaterThan(5000);
    const vertices = new Set<string>();
    for (const muni of JP_MUNICIPALITIES) {
      for (const ring of decodeRings(muni.rings)) {
        for (const [lon, lat] of ring) {
          vertices.add(`${lon},${lat}`);
        }
      }
    }
    for (const segment of segments) {
      expect(vertices.has(`${segment.from[0]},${segment.from[1]}`)).toBe(true);
      expect(vertices.has(`${segment.to[0]},${segment.to[1]}`)).toBe(true);
      if (segment.otherPref !== null) {
        expect(segment.pref < segment.otherPref).toBe(true);
      }
    }
    // ------------------
    // 海岸線と県境の両方が含まれること。
    // ------------------
    expect(segments.some(s => s.otherPref === null)).toBe(true);
    expect(segments.some(s => s.otherPref !== null)).toBe(true);
  });

  test('falls back without points, overseas, or tsunami data', () => {
    const noPoints = {...quake, metadata: {maxScale: 50}};
    expect(hasIntensityDistribution(noPoints)).toBe(false);
    expect(renderQuakeDistributionSvg(noPoints)).toBeNull();
    expect(renderEventCardSvg(noPoints)).not.toContain('各地域の震度情報');
    const overseas = {...quake, latitude: 5.5, longitude: 125.5};
    expect(renderQuakeDistributionSvg(overseas)).toBeNull();
    // ------------------
    // 北海道東方沖（東経147度）のように震源が陸域の東でも、
    // 国内の震度観測があれば分布図で描く。国内地図の範囲で
    // 切ると千島海溝側の大地震ほど通常カードへ落ちていた。
    // ------------------
    const offshoreHokkaido = {
      ...quake,
      title: '震源・震度に関する情報',
      region: '北海道東方沖',
      magnitude: 7.2,
      latitude: 43.7,
      longitude: 147.0,
      metadata: {
        maxScale: 50,
        tsunamiStatus: 'non-effective',
        intensityPoints: [
          {pref: '北海道', addr: '別海町常盤', scale: 50, isArea: false},
          {pref: '北海道', addr: '根室市厚床', scale: 45, isArea: false},
          {pref: '北海道', addr: '釧路市幸町', scale: 40, isArea: false},
          {pref: '青森県', addr: '八戸市内丸', scale: 40, isArea: false},
        ],
      },
    };
    expect(hasIntensityDistribution(offshoreHokkaido)).toBe(true);
    expect(renderEventCardSvg(offshoreHokkaido)).toContain('各地域の震度情報');
    const noTsunami = {
      ...quake,
      metadata: {...quake.metadata, tsunamiStatus: undefined},
    };
    const svg = renderQuakeDistributionSvg(noTsunami)!;
    expect(svg).not.toContain('心配なし');
    expect(tsunamiStatusOf(noTsunami)).toBeNull();
  });

  test('municipality base covers all 47 prefectures for generic cards', () => {
    const prefs = new Set(japanMunicipalityShapes().map(s => s.pref));
    expect(prefs.size).toBe(47);
    // ------------------
    // 座標→都道府県判定も描画基盤と同じポリゴンで行う。
    // ------------------
    expect(prefectureAtPoint(139.69, 35.68)).toBe('東京都');
    expect(prefectureAtPoint(135.5, 34.69)).toBe('大阪府');
    expect(prefectureAtPoint(127.68, 26.21)).toBe('沖縄県');
    // ------------------
    // 海上はnull（強調を捏造しない）。
    // ------------------
    expect(prefectureAtPoint(142.0, 38.5)).toBeNull();
  });

  test('prefecture within bounds uses land area inside the bounds', () => {
    // ------------------
    // zoom 8タイル8/219/106（奄美諸島西部を含む範囲）。
    // ------------------
    expect(
      prefectureWithinBounds(
        127.96875,
        28.304380682962773,
        129.375,
        29.535229562948455,
      ),
    ).toBe('鹿児島県');
    // ------------------
    // その西隣8/218/106は範囲内に陸地が無くnull。
    // ------------------
    expect(
      prefectureWithinBounds(
        126.5625,
        28.304380682962773,
        127.96875,
        29.535229562948455,
      ),
    ).toBeNull();
    // ------------------
    // 8/219/107は沖縄県の島嶼も少し含むが、範囲内の陸地は
    // 鹿児島県（奄美諸島）が広いため鹿児島県を採る。
    // ------------------
    expect(
      prefectureWithinBounds(
        127.96875,
        27.05912578437406,
        129.375,
        28.304380682962773,
      ),
    ).toBe('鹿児島県');
    // ------------------
    // 不正な範囲は都道府県を捏造せずnull。
    // ------------------
    expect(prefectureWithinBounds(129.375, 28.3, 127.96875, 29.5)).toBeNull();
    expect(prefectureWithinBounds(Number.NaN, 28.3, 129.375, 29.5)).toBeNull();
  });
});
