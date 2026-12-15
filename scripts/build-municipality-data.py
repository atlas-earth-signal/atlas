#!/usr/bin/env python3
# ------------------------------------------------------------------
# packages/delivery/src/municipality-data.ts を国土数値情報
# 行政区域データ（N03、2025年版）から再生成する。
#
# 出典: 国土交通省 国土数値情報ダウンロードサイト
#   https://nlftp.mlit.go.jp/ksj/gml/datalist/KsjTmplt-N03-2025.html
# 使用許諾条件: オープンデータ（CC BY 4.0）。同梱データは
# Douglas-Peucker簡略化（許容誤差0.006度）と座標量子化
# （0.001度）・差分符号化を行った派生物であり、帰属表示は
# municipality-data.ts のヘッダーと THIRD_PARTY_LICENSES.md、
# 速報画像フッターに置く。
#
# 使い方: 都道府県別ZIP（N03-20250101_<都道府県コード2桁>_GML.zip）
# を置いたディレクトリで実行する。ZIPが無い都道府県は公式サイト
# から取得する（全国版ZIPは約630MBのため県別を使う）。
#
#   python3 scripts/build-municipality-data.py [ZIP置き場]
#
# 出力先は $MUNICIPALITY_DATA_OUT で上書きできる。
# ------------------------------------------------------------------
import io
import json
import math
import os
import sys
import urllib.request
import zipfile

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from geo_build_common import atomic_write, download_capped, read_capped

BASE_URL = "https://nlftp.mlit.go.jp/ksj/gml/data/N03/N03-2025"
TOL = 0.006
# ------------------
# 小島嶼の除去条件（対角と面積の両方が小さいリング）。
# ------------------
MIN_DIAG = 0.01
MIN_AREA = 0.00002


def dp(points, tol):
    # ------------------------------------------------------------------
    # 閉じたリングは同じ点で始まり終わるため距離判定が退化する。
    # 最遠点で分割し、両方の鎖を単純化する（build-geo-data.pyと同じ）。
    # ------------------------------------------------------------------
    if len(points) > 3 and points[0] == points[-1]:
        ax, ay = points[0]
        far = max(range(1, len(points) - 1),
                  key=lambda i: (points[i][0] - ax) ** 2 + (points[i][1] - ay) ** 2)
        return dp(points[:far + 1], tol)[:-1] + dp(points[far:], tol)
    if len(points) <= 2:
        return points
    keep = [False] * len(points)
    keep[0] = keep[-1] = True
    stack = [(0, len(points) - 1)]
    while stack:
        a, b = stack.pop()
        if b <= a + 1:
            continue
        ax, ay = points[a]
        bx, by = points[b]
        dx, dy = bx - ax, by - ay
        norm = math.hypot(dx, dy) or 1e-9
        best, bestd = -1, tol
        for i in range(a + 1, b):
            px, py = points[i]
            d = abs(dy * px - dx * py + bx * ay - by * ax) / norm
            if d > bestd:
                bestd, best = d, i
        if best > 0:
            keep[best] = True
            stack.append((a, best))
            stack.append((best, b))
    return [p for p, k in zip(points, keep) if k]


def rings_of(geom):
    if geom["type"] == "Polygon":
        return geom["coordinates"]
    if geom["type"] == "MultiPolygon":
        return [r for poly in geom["coordinates"] for r in poly]
    return []


def ring_area(r):
    s = 0
    for i in range(len(r) - 1):
        s += r[i][0] * r[i + 1][1] - r[i + 1][0] * r[i][1]
    return abs(s) / 2


def encode_ring(ring):
    # ------------------
    # 0.001度へ量子化し、初点絶対値＋差分で符号化する。
    # ------------------
    pts = []
    for x, y in ring:
        q = (round(x * 1000), round(y * 1000))
        if not pts or pts[-1] != q:
            pts.append(q)
    if len(pts) < 4:
        return None
    vals = [pts[0][0], pts[0][1]]
    for i in range(1, len(pts)):
        vals.append(pts[i][0] - pts[i - 1][0])
        vals.append(pts[i][1] - pts[i - 1][1])
    return ",".join(str(v) for v in vals)


def load_prefecture(zip_dir, code):
    name = f"N03-20250101_{code:02d}_GML.zip"
    path = os.path.join(zip_dir, name)
    if os.path.exists(path):
        data = read_capped(path)
    else:
        url = f"{BASE_URL}/{name}"
        print(f"取得しています: {url}", file=sys.stderr)
        data = download_capped(url, timeout=300)
        os.makedirs(zip_dir, exist_ok=True)
        atomic_write(path, data, mode="wb")
    with zipfile.ZipFile(io.BytesIO(data)) as zf:
        geojson_name = next(n for n in zf.namelist() if n.endswith(".geojson"))
        # ------------------
        # zip bomb対策: 展開後サイズに上限を付ける
        # ------------------
        info = zf.getinfo(geojson_name)
        if info.file_size > 512 * 1024 * 1024:
            raise ValueError(f"GeoJSONが大きすぎます: {info.file_size} バイト")
        return json.loads(zf.read(geojson_name))


def main():
    zip_dir = sys.argv[1] if len(sys.argv) > 1 else "."
    rows = []
    for code in range(1, 48):
        collection = load_prefecture(zip_dir, code)
        for feature in collection["features"]:
            props = feature["properties"]
            pref = props.get("N03_001")
            city = props.get("N03_004")
            ward = props.get("N03_005")
            # ------------------
            # 市区町村名の無い区域（所属未定地等）は描かない。
            # ------------------
            if not pref or not city:
                continue
            encoded = []
            for ring in rings_of(feature["geometry"]):
                xs = [p[0] for p in ring]
                ys = [p[1] for p in ring]
                diag = math.hypot(max(xs) - min(xs), max(ys) - min(ys))
                if diag < MIN_DIAG and ring_area(ring) < MIN_AREA:
                    continue
                simplified = dp([(round(x, 5), round(y, 5)) for x, y in ring], TOL)
                enc = encode_ring(simplified)
                if enc:
                    encoded.append(enc)
            if encoded:
                rows.append((pref, city, ward or "", ";".join(encoded)))
        print(f"{code:02d} 完了（累計 {len(rows)}件）", file=sys.stderr)

    out_path = os.environ.get("MUNICIPALITY_DATA_OUT") or os.path.join(
        os.path.dirname(os.path.abspath(__file__)), "..",
        "packages", "delivery", "src", "municipality-data.ts")
    lines = [
        "/* ------- 市区町村境界データ（国土数値情報 N03） ----------- */",
        "/**",
        " * ------------------------------------------------------------------",
        " * 震度分布図の市区町村塗り分け用境界データ。",
        " *",
        " * 出典: 国土交通省 国土数値情報ダウンロードサイト",
        " * 「行政区域データ」（N03、2025年版、2025年1月1日時点）",
        " * https://nlftp.mlit.go.jp/ksj/gml/datalist/KsjTmplt-N03-2025.html",
        " * 使用許諾条件: オープンデータ（CC BY 4.0）。本データは",
        " * Douglas-Peucker簡略化（許容誤差0.006度）、小島嶼除去、",
        " * 座標の0.001度量子化と差分符号化を行った派生物である。",
        " * 再生成は scripts/build-municipality-data.py。",
        " *",
        " * 模式的な参照地理情報であり、測量データではなく、避難判断には",
        " * 使わない。境界が未確定の地域は原典の暫定境界に従う。",
        " * ------------------------------------------------------------------",
        " */",
        "",
        "export interface MunicipalityShape {",
        "  /** ------- 都道府県名（例: 群馬県）。 ----------- */",
        "  pref: string;",
        "  /** ------- 市区町村名（例: 前橋市、千代田区）。 ----------- */",
        "  name: string;",
        "  /** ------- 政令指定都市の行政区名（無ければ空文字）。 ----------- */",
        "  ward: string;",
        "  /** ------- 差分符号化リング。decodeRings()で復号する。 ----------- */",
        "  rings: string;",
        "}",
        "",
        f"/** ------- 全{len(rows)}件（政令指定都市は行政区単位）。 ----------- */",
        "export const JP_MUNICIPALITIES: MunicipalityShape[] = [",
    ]
    for pref, city, ward, rings in rows:
        lines.append(
            "  { pref: %s, name: %s, ward: %s, rings: %s },"
            % (json.dumps(pref, ensure_ascii=False),
               json.dumps(city, ensure_ascii=False),
               json.dumps(ward, ensure_ascii=False),
               json.dumps(rings)))
    lines.append("];")
    lines.append("")
    atomic_write(out_path, "\n".join(lines))
    print(f"書き出しました: {out_path}（{len(rows)}件）", file=sys.stderr)


if __name__ == "__main__":
    main()
