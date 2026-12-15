#!/usr/bin/env python3
# ------------------------------------------------------------------
# packages/delivery/src/region-data.ts を生成する。
#
# 震度分布図を気象庁の細分区域（各地域の震度情報の発表単位）
# 単位で塗るため、市区町村（municipality-data.ts の並び順）から
# 細分区域への割り当て表を作る。割り当ては市区町村ポリゴンの
# 内部を格子状に標本化し、標本点が入る区域の面積多数決で
# 決める。重心1点の判定は、凹んだ形状や県境沿いの市区町村で
# 重心が隣の区域へ出て誤割り当てになるため使わない
# （神川町・笠松町・中札内村で実際に起きていた）。
# 細分区域は市区町村の集合として定義されるため、面積多数決は
# 構成市区町村と一致する。区域ポリゴンに標本が入らない
# 島嶼部・北方領土等は最も近い区域へ割り当て、件数を
# 標準出力に報告する。
#
# 出典: 気象庁「予報区等GISデータ」細分区域
# （20240520_AreaForecastLocalE_GIS.zip、188件）
# https://www.data.jma.go.jp/developer/gis.html
# 使用許諾条件: 公共データ利用規約（第1.0版）。同梱するのは
# 区域名と割り当て表のみで、ポリゴン自体は同梱しない。
# 帰属表示は region-data.ts のヘッダーと
# THIRD_PARTY_LICENSES.md、速報画像フッターに置く。
#
# 使い方: python3 scripts/build-region-data.py [キャッシュ置き場]
# municipality-data.ts を再生成した場合は本スクリプトも再実行する
# （割り当て表は市区町村データの並び順に依存するため）。
# 出力先は $REGION_DATA_OUT で上書きできる。
# ------------------------------------------------------------------
import json
import math
import os
import re
import sys
import urllib.request

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from geo_build_common import atomic_write, download_capped, read_capped

ZIP_URL = ("https://www.data.jma.go.jp/developer/gis/"
           "20240520_AreaForecastLocalE_GIS.zip")
REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def fetch(url, cache_path):
    if os.path.exists(cache_path):
        return read_capped(cache_path)
    # ------------------
    # 連続取得で403になる場合があるため間隔と再試行を入れる。
    # ------------------
    import time
    import urllib.error
    data = None
    for attempt in range(5):
        req = urllib.request.Request(url, headers={
            "User-Agent": "Mozilla/5.0 (compatible; atlas-build-region-data)"})
        try:
            with urllib.request.urlopen(req, timeout=60) as res:
                data = res.read(256 * 1024 * 1024 + 1)
                if len(data) > 256 * 1024 * 1024:
                    raise ValueError("ダウンロードサイズが上限を超えました")
            break
        except urllib.error.HTTPError as err:
            if err.code not in (403, 429, 503) or attempt == 4:
                raise
            time.sleep(2 * (attempt + 1))
    time.sleep(0.3)
    atomic_write(cache_path, data, mode="wb")
    return data


def decode_rings(encoded):
    rings = []
    for ring in encoded.split(";"):
        vals = [int(v) for v in ring.split(",") if v]
        points = []
        x = y = 0
        for i in range(0, len(vals) - 1, 2):
            x += vals[i]
            y += vals[i + 1]
            points.append((x / 1000, y / 1000))
        if points:
            rings.append(points)
    return rings


def point_in_ring(lon, lat, ring):
    # ------------------
    # 偶奇規則でリング内外を判定する。
    # ------------------
    inside = False
    j = len(ring) - 1
    for i in range(len(ring)):
        xi, yi = ring[i]
        xj, yj = ring[j]
        if (yi > lat) != (yj > lat) and \
                lon < (xj - xi) * (lat - yi) / (yj - yi) + xi:
            inside = not inside
        j = i
    return inside


def parse_shapefile(shp, dbf):
    # ------------------------------------------------------------------
    # シェープファイル（Polygon）とDBF（code/name）を標準ライブラリ
    # だけで読む。コードの無いレコード（北方領土等）は除く。
    # ------------------------------------------------------------------
    import struct
    nrec, = struct.unpack("<I", dbf[4:8])
    hlen, = struct.unpack("<H", dbf[8:10])
    rlen, = struct.unpack("<H", dbf[10:12])
    rows = []
    for r in range(nrec):
        rec = dbf[hlen + r * rlen:hlen + (r + 1) * rlen]
        rows.append((rec[1:4].decode("utf-8", "ignore").strip(),
                     rec[4:55].decode("utf-8", "ignore").strip()))
    regions = []
    offset = 100
    index = 0
    while offset + 8 <= len(shp):
        _rec_no, content_words = struct.unpack(">ii", shp[offset:offset + 8])
        content = shp[offset + 8:offset + 8 + content_words * 2]
        offset += 8 + content_words * 2
        code, name = rows[index]
        index += 1
        if not code:
            continue
        shape_type, = struct.unpack("<i", content[0:4])
        if shape_type != 5:
            continue
        num_parts, num_points = struct.unpack("<ii", content[36:44])
        parts = struct.unpack(f"<{num_parts}i", content[44:44 + 4 * num_parts])
        points_offset = 44 + 4 * num_parts
        points = [
            struct.unpack("<dd", content[points_offset + 16 * i:
                                          points_offset + 16 * i + 16])
            for i in range(num_points)
        ]
        rings = []
        for i, start in enumerate(parts):
            end = parts[i + 1] if i + 1 < len(parts) else num_points
            ring = points[start:end]
            # --------------------------------------------------------
            # 割り当て判定には概略形状で足りるため、頂点を間引く
            # （原典は高精度で、そのままでは判定が重すぎる）。
            # --------------------------------------------------------
            step = max(1, len(ring) // 1500)
            rings.append(ring[::step])
        # ------------------
        # 外周と穴は向きで区別せず、偶奇規則で判定する。
        # ------------------
        xs = [p[0] for ring in rings for p in ring]
        ys = [p[1] for ring in rings for p in ring]
        # ------------------------------------------------------------
        # 点判定を高速化するため、辺を緯度0.05度刻みのバケットへ
        # 入れておく。判定時は該当バケットの辺だけを見る。
        # ------------------------------------------------------------
        buckets = {}
        for ring in rings:
            for i in range(len(ring)):
                x1, y1 = ring[i]
                x2, y2 = ring[i - 1]
                if y1 == y2:
                    continue
                for b in range(int(math.floor(min(y1, y2) / 0.05)),
                               int(math.floor(max(y1, y2) / 0.05)) + 1):
                    buckets.setdefault(b, []).append((x1, y1, x2, y2))
        regions.append({
            "code": code, "name": name,
            "rings": rings, "buckets": buckets,
            "bbox": (min(xs), min(ys), max(xs), max(ys)),
            "center": (sum(xs) / len(xs), sum(ys) / len(ys)),
        })
    return regions


def point_in_region(lon, lat, region):
    # ------------------
    # バケット化した辺で偶奇規則の内外判定を行う。
    # ------------------
    inside = False
    for x1, y1, x2, y2 in region["buckets"].get(
            int(math.floor(lat / 0.05)), []):
        if (y1 > lat) != (y2 > lat) and \
                lon < (x2 - x1) * (lat - y1) / (y2 - y1) + x1:
            inside = not inside
    return inside


def interior_samples(rings, grid=28):
    # ------------------------------------------------------------
    # 市区町村ポリゴン内部の格子標本点を返す。緯度ごとの走査線で
    # 内部区間を求めるため、点ごとの内外判定より速い。
    # ------------------------------------------------------------
    vertices = [point for ring in rings for point in ring]
    min_lon = min(v[0] for v in vertices)
    max_lon = max(v[0] for v in vertices)
    min_lat = min(v[1] for v in vertices)
    max_lat = max(v[1] for v in vertices)
    samples = []
    for iy in range(grid):
        lat = min_lat + (iy + 0.5) / grid * (max_lat - min_lat)
        crossings = []
        for ring in rings:
            for i in range(len(ring)):
                x1, y1 = ring[i]
                x2, y2 = ring[i - 1]
                if (y1 > lat) != (y2 > lat):
                    crossings.append(
                        (x2 - x1) * (lat - y1) / (y2 - y1) + x1)
        crossings.sort()
        for ix in range(grid):
            lon = min_lon + (ix + 0.5) / grid * (max_lon - min_lon)
            # ------------------
            # 交点の偶奇で内部かどうかを決める。
            # ------------------
            inside = False
            for crossing in crossings:
                if lon < crossing:
                    inside = not inside
                else:
                    break
            if inside:
                samples.append((lon, lat))
    if samples:
        return samples
    # ------------------------------------------------------------
    # 格子点が入らない小さな断片（小島等）は、頂点を重心へ
    # 寄せた点を標本にする。
    # ------------------------------------------------------------
    cx = sum(v[0] for v in vertices) / len(vertices)
    cy = sum(v[1] for v in vertices) / len(vertices)
    step = max(1, len(vertices) // 50)
    for vx, vy in vertices[::step]:
        for t in (0.5, 0.25, 0.75):
            lon, lat = vx + (cx - vx) * t, vy + (cy - vy) * t
            inside = False
            for ring in rings:
                if point_in_ring(lon, lat, ring):
                    inside = not inside
            if inside:
                samples.append((lon, lat))
                break
    return samples


def main():
    cache_dir = sys.argv[1] if len(sys.argv) > 1 else "/tmp/atlas-region-cache"
    zip_path = os.path.join(cache_dir, "AreaForecastLocalE.zip")
    data = fetch(ZIP_URL, zip_path)
    import io
    import zipfile
    archive = zipfile.ZipFile(io.BytesIO(data))
    # ------------------
    # zip bomb対策: 展開後サイズに上限を付ける
    # ------------------
    for info in archive.infolist():
        if info.file_size > 512 * 1024 * 1024:
            raise ValueError(f"ZIP内のファイルが大きすぎます: {info.filename}")
    shp = archive.read([n for n in archive.namelist()
                        if n.endswith(".shp")][0])
    dbf = archive.read([n for n in archive.namelist()
                        if n.endswith(".dbf")][0])
    regions = parse_shapefile(shp, dbf)
    if len(regions) < 150:
        raise SystemExit(f"細分区域の取得に失敗: {len(regions)}件")
    print(f"細分区域: {len(regions)}件")

    muni_path = os.path.join(REPO, "packages/delivery/src/municipality-data.ts")
    text = read_capped(muni_path).decode("utf-8")
    entries = re.findall(
        r'\{ pref: "([^"]+)", name: "([^"]+)", ward: "([^"]*)", rings: "([^"]+)" \}',
        text)
    print(f"市区町村: {len(entries)}件")

    assignment = []
    fallback = []
    for pref, name, ward, encoded in entries:
        rings = decode_rings(encoded)
        vertices = [point for ring in rings for point in ring]
        min_lon = min(v[0] for v in vertices)
        max_lon = max(v[0] for v in vertices)
        min_lat = min(v[1] for v in vertices)
        max_lat = max(v[1] for v in vertices)
        candidates = [
            i for i, region in enumerate(regions)
            if not (region["bbox"][2] < min_lon or region["bbox"][0] > max_lon
                    or region["bbox"][3] < min_lat
                    or region["bbox"][1] > max_lat)
        ]
        # ------------------------------------------------------------
        # 面積多数決：内部格子標本が入る区域の票数で決める。
        # 重心1点判定は凹形状・県境沿いで隣区域へ出るため使わない。
        # ------------------------------------------------------------
        votes = {}
        for lon, lat in interior_samples(rings):
            for i in candidates:
                b = regions[i]["bbox"]
                if lon < b[0] or lon > b[2] or lat < b[1] or lat > b[3]:
                    continue
                if point_in_region(lon, lat, regions[i]):
                    votes[i] = votes.get(i, 0) + 1
                    break
        if votes:
            assignment.append(max(votes, key=votes.get))
            continue
        # ------------------------------------------------------------
        # 標本がどの区域にも入らない断片（小島・北方領土等）は、
        # 市区町村の頂点平均から区域境界頂点への最短距離が
        # 最も小さい区域へ割り当てる。未割り当てのまま残すと
        # 塗りの中で白抜けになるため、必ずどこかへ寄せる。
        # ------------------------------------------------------------
        cx = sum(v[0] for v in vertices) / len(vertices)
        cy = sum(v[1] for v in vertices) / len(vertices)

        def nearest_distance(region):
            return min(
                math.hypot(cx - vx, cy - vy)
                for ring in region["rings"] for vx, vy in ring[::4])

        found = min(range(len(regions)),
                    key=lambda i: nearest_distance(regions[i]))
        fallback.append((pref, name, ward, regions[found]["name"]))
        assignment.append(found)
    print(f"近傍割り当て: {len(fallback)}件")
    for item in fallback[:20]:
        print("  ", item)

    # ------------------
    # 割り当ては2文字の36進数で詰める（区域数188 < 36^2）。
    # ------------------
    digits = "0123456789abcdefghijklmnopqrstuvwxyz"
    packed = "".join(
        "--" if a < 0 else digits[a // 36] + digits[a % 36] for a in assignment)
    names = ",\n  ".join(json.dumps(r["name"], ensure_ascii=False) for r in regions)
    chunks = "\n".join(
        f'  "{packed[i:i + 100]}" +' for i in range(0, len(packed), 100))
    chunks = chunks.rstrip(" +")
    out = f'''/* ------- 細分区域データ（気象庁GISデータ） ----------- */
/**
 * ------------------------------------------------------------------
 * 気象庁の細分区域（各地域の震度情報の発表単位、188件）の
 * 名称と、市区町村から細分区域への割り当て表。
 *
 * 出典: 気象庁「予報区等GISデータ」細分区域
 * （20240520_AreaForecastLocalE_GIS.zip）
 * https://www.data.jma.go.jp/developer/gis.html
 * 使用許諾条件: 公共データ利用規約（第1.0版）。割り当ては
 * ポリゴン内にあることで決めた派生物であり、ポリゴン自体は
 * 同梱しない。再生成は scripts/build-region-data.py。
 * municipality-data.ts を再生成した場合は再実行が必要
 * （割り当て表は市区町村データの並び順に依存する）。
 * ------------------------------------------------------------------
 */

/**
 * ------------------
 * 細分区域名（気象庁発表区域名）。
 * ------------------
 */
export const JP_INTENSITY_REGIONS: readonly string[] = [
  {names},
];

/**
 * ------------------------------------------------------------------
 * JP_MUNICIPALITIES の各要素が属する細分区域の添字。
 * 2文字の36進数で詰めてあり、"--" は割り当てなし。
 * ------------------------------------------------------------------
 */
export const MUNICIPALITY_REGION_PACKED: string =
{chunks};
'''
    out_path = os.environ.get(
        "REGION_DATA_OUT",
        os.path.join(REPO, "packages/delivery/src/region-data.ts"))
    atomic_write(out_path, out)
    print(f"出力しました: {out_path}（{len(out)} バイト）")


if __name__ == "__main__":
    main()
