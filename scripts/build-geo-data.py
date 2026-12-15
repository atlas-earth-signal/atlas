#!/usr/bin/env python3
# ------------------------------------------------------------------
# ------------------
# Natural Earthから packages/delivery/src/geo-data.ts を再生成する。
# Natural Earthはパブリックドメイン。入力2ファイルは大きく
# コミットしないため、先に取得してそのディレクトリで実行する。
# 出力先は $GEO_DATA_OUT、入力は $NE_ADMIN1 / $NE_ADMIN0 で上書き可。
# ------------------
# ------------------------------------------------------------------
import os
import sys
import json, math

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from geo_build_common import atomic_write, read_capped

def dp(points, tol):
    # ------------------------------------------------------------------
    # 閉じたリングは同じ点で始まり終わるため距離判定が退化する。
    # 最遠点で分割し、両方の鎖を単純化する。
    # ------------------------------------------------------------------
    if len(points) > 3 and points[0] == points[-1]:
        ax, ay = points[0]
        far = max(range(1, len(points) - 1),
                  key=lambda i: (points[i][0]-ax)**2 + (points[i][1]-ay)**2)
        return dp(points[:far+1], tol)[:-1] + dp(points[far:], tol)
    if len(points) <= 2: return points
    keep=[False]*len(points); keep[0]=keep[-1]=True
    stack=[(0,len(points)-1)]
    while stack:
        a,b=stack.pop()
        if b<=a+1: continue
        ax,ay=points[a]; bx,by=points[b]
        dx,dy=bx-ax,by-ay; norm=math.hypot(dx,dy) or 1e-9
        best=-1; bestd=tol
        for i in range(a+1,b):
            px,py=points[i]
            d=abs(dy*px-dx*py+bx*ay-by*ax)/norm
            if d>bestd: bestd=d; best=i
        if best>0:
            keep[best]=True; stack.append((a,best)); stack.append((best,b))
    return [p for p,k in zip(points,keep) if k]

def rings_of(geom):
    if geom['type']=='Polygon': return geom['coordinates']
    if geom['type']=='MultiPolygon': return [r for poly in geom['coordinates'] for r in poly]
    return []

def ring_area(r):
    s=0
    for i in range(len(r)-1):
        s+=r[i][0]*r[i+1][1]-r[i+1][0]*r[i][1]
    return abs(s)/2

def centroid(r):
    a=cx=cy=0
    for i in range(len(r)-1):
        x1,y1=r[i]; x2,y2=r[i+1]; f=x1*y2-x2*y1
        a+=f; cx+=(x1+x2)*f; cy+=(y1+y2)*f
    if abs(a)<1e-9:
        return [sum(p[0] for p in r)/len(r), sum(p[1] for p in r)/len(r)]
    return [cx/(3*a), cy/(3*a)]

def process(geom, tol, min_diag, min_area):
    out=[]
    for r in rings_of(geom):
        xs=[p[0] for p in r]; ys=[p[1] for p in r]
        diag=math.hypot(max(xs)-min(xs), max(ys)-min(ys))
        if diag<min_diag and ring_area(r)<min_area: continue
        s=dp([(round(x,4),round(y,4)) for x,y in r], tol)
        if len(s)>=4: out.append(s)
    return out

def encode(rings):
    # ------------------
    # リングごとに量子化（x1000）座標をデルタ符号化し、リングを';'でつなぐ
    # ------------------
    parts=[]
    for r in rings:
        q=[(round(x*1000),round(y*1000)) for x,y in r]
        vals=[str(q[0][0]),str(q[0][1])]
        for i in range(1,len(q)):
            vals.append(str(q[i][0]-q[i-1][0])); vals.append(str(q[i][1]-q[i-1][1]))
        parts.append(",".join(vals))
    return ";".join(parts)

# ------------------
# 日本の都道府県
# ------------------
d=json.loads(read_capped(os.environ.get('NE_ADMIN1','ne_10m_admin_1_states_provinces.geojson')))
jp=[f for f in d['features'] if f['properties'].get('iso_a2')=='JP']
jp.sort(key=lambda f:f['properties']['iso_3166_2'])
prefs=[]; total=0
for f in jp:
    p=f['properties']
    # ------------------
    # name_local欠落は静岡（JP-22）だけ補完し、他は誤寄せせず失敗させる
    # ------------------
    name=p.get('name_local')
    if not name:
        if p.get('iso_3166_2')=='JP-22':
            name='静岡県'
        else:
            raise ValueError(f"name_local がありません: {p.get('iso_3166_2')}")
    rings=process(f['geometry'], tol=0.006, min_diag=0.04, min_area=0.0008)
    total+=sum(len(r) for r in rings)
    largest=max(rings_of(f['geometry']), key=ring_area)
    c=centroid(largest)
    prefs.append((name, round(c[0],3), round(c[1],3), encode(rings)))
print(f'日本の海岸線ポイント: {total}件')

# ------------------
# 世界の国々（概観のみ）
# ------------------
w=json.loads(read_capped(os.environ.get('NE_ADMIN0','ne_50m_admin_0_countries.geojson')))
world=[]; wtotal=0
for f in w['features']:
    if not f['geometry']: continue
    if f['properties'].get('CONTINENT')=='Antarctica': continue
    rings=process(f['geometry'], tol=0.16, min_diag=0.55, min_area=0.12)
    if not rings: continue
    wtotal+=sum(len(r) for r in rings)
    world.append(encode(rings))
print(f'世界の海岸線ポイント: {wtotal}件、国・地域: {len(world)}件')

out_path = os.environ.get('GEO_DATA_OUT') or os.path.join(
    os.path.dirname(os.path.abspath(__file__)), '..',
    'packages', 'delivery', 'src', 'geo-data.ts')
chunks=[]
chunks.append('''/**
 * ------------------------------------------------------------------
 * 速報画像地図用の海岸線・都道府県境界データ。
 *
 * 出典: Natural Earth（https://www.naturalearthdata.com、
 * パブリックドメイン）。日本の都道府県は
 * ne_10m_admin_1_states_provinces（47都道府県）、世界概観は
 * ne_50m_admin_0_countries（南極を除く）。Douglas-Peucker簡略化、
 * 小島嶼除去、0.001度量子化と差分符号化を行った派生物。
 * 再生成は scripts/build-geo-data.py。
 *
 * 模式的な参照地理情報であり、測量データではなく、
 * 航行や避難判断には使わない。
 * ------------------------------------------------------------------
 */

export interface PrefectureShape {
  name: string;
  /**
   * ------------------
   * ラベル位置 [lon, lat]（最大ポリゴンの重心）。
   * ------------------
   */
  label: [number, number];
  /**
   * ------------------
   * 差分符号化リング。decodeRings()で復号する。
   * ------------------
   */
  rings: string;
}

export const JP_PREFECTURES: PrefectureShape[] = [
''')
for name,lon,lat,enc in prefs:
        chunks.append(f'  {{ name: "{name}", label: [{lon}, {lat}], rings: "{enc}" }},\n')
chunks.append('''];

/**
 * ------------------
 * 世界各国の輪郭（概観用）、差分符号化リング。
 * ------------------
 */
export const WORLD_RINGS: string[] = [
''')
for enc in world:
        chunks.append(f'  "{enc}",\n')
chunks.append('''];

/**
 * ------------------
 * 差分符号化リングを [lon, lat] 点配列へ復号する。
 * ------------------
 */
export function decodeRings(encoded: string): [number, number][][] {
  if (!encoded) return [];
  return encoded.split(";").map((ring) => {
    const vals = ring.split(",").map(Number);
    const points: [number, number][] = [];
    let x = 0;
    let y = 0;
    for (let i = 0; i + 1 < vals.length; i += 2) {
      x += vals[i]!;
      y += vals[i + 1]!;
      points.push([x / 1000, y / 1000]);
    }
    return points;
  });
}

let jpCache: { name: string; label: [number, number]; rings: [number, number][][] }[] | null = null;
let worldCache: [number, number][][] | null = null;

export function japanPrefectures() {
  jpCache ??= JP_PREFECTURES.map((p) => ({
    name: p.name, label: p.label, rings: decodeRings(p.rings),
  }));
  return jpCache;
}

export function worldRings(): [number, number][][] {
  worldCache ??= WORLD_RINGS.flatMap((enc) => decodeRings(enc));
  return worldCache;
}

/**
 * ------------------
 * 概観ラベル用の主要都市（公知の地理的事実）。
 * ------------------
 */
export const JP_CITIES: { name: string; lon: number; lat: number }[] = [
  { name: "札幌", lon: 141.35, lat: 43.06 }, { name: "旭川", lon: 142.36, lat: 43.77 },
  { name: "函館", lon: 140.73, lat: 41.77 }, { name: "青森", lon: 140.74, lat: 40.82 },
  { name: "盛岡", lon: 141.15, lat: 39.70 }, { name: "秋田", lon: 140.10, lat: 39.72 },
  { name: "仙台", lon: 140.87, lat: 38.27 }, { name: "山形", lon: 140.36, lat: 38.24 },
  { name: "福島", lon: 140.47, lat: 37.76 }, { name: "水戸", lon: 140.45, lat: 36.34 },
  { name: "宇都宮", lon: 139.88, lat: 36.56 }, { name: "前橋", lon: 139.06, lat: 36.39 },
  { name: "さいたま", lon: 139.65, lat: 35.86 }, { name: "千葉", lon: 140.12, lat: 35.61 },
  { name: "東京", lon: 139.77, lat: 35.68 }, { name: "横浜", lon: 139.64, lat: 35.44 },
  { name: "新潟", lon: 139.06, lat: 37.92 }, { name: "長野", lon: 138.18, lat: 36.65 },
  { name: "甲府", lon: 138.57, lat: 35.66 }, { name: "富山", lon: 137.21, lat: 36.70 },
  { name: "金沢", lon: 136.63, lat: 36.56 }, { name: "福井", lon: 136.22, lat: 36.07 },
  { name: "静岡", lon: 138.38, lat: 34.98 }, { name: "名古屋", lon: 136.91, lat: 35.18 },
  { name: "岐阜", lon: 136.72, lat: 35.42 }, { name: "津", lon: 136.51, lat: 34.73 },
  { name: "大津", lon: 135.87, lat: 35.00 }, { name: "京都", lon: 135.77, lat: 35.01 },
  { name: "大阪", lon: 135.50, lat: 34.69 }, { name: "神戸", lon: 135.20, lat: 34.69 },
  { name: "奈良", lon: 135.83, lat: 34.68 }, { name: "和歌山", lon: 135.17, lat: 34.23 },
  { name: "鳥取", lon: 134.24, lat: 35.50 }, { name: "松江", lon: 133.05, lat: 35.47 },
  { name: "岡山", lon: 133.92, lat: 34.66 }, { name: "広島", lon: 132.46, lat: 34.39 },
  { name: "山口", lon: 131.47, lat: 34.19 }, { name: "徳島", lon: 134.55, lat: 34.07 },
  { name: "高松", lon: 134.04, lat: 34.34 }, { name: "松山", lon: 132.77, lat: 33.84 },
  { name: "高知", lon: 133.53, lat: 33.56 }, { name: "福岡", lon: 130.42, lat: 33.61 },
  { name: "佐賀", lon: 130.30, lat: 33.25 }, { name: "長崎", lon: 129.87, lat: 32.75 },
  { name: "熊本", lon: 130.71, lat: 32.79 }, { name: "大分", lon: 131.61, lat: 33.24 },
  { name: "宮崎", lon: 131.42, lat: 31.91 }, { name: "鹿児島", lon: 130.56, lat: 31.56 },
  { name: "那覇", lon: 127.68, lat: 26.21 },
];
''')
atomic_write(out_path, ''.join(chunks))
print('書き出し完了')
