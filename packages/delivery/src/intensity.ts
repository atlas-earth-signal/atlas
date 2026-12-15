/**
 * ------------------------------------------------------------------
 * 震度クラス・津波区分・観測点別震度の共通定義。
 * 速報カード（image）と震度分布図（quake-map）と Embed（bot）で
 * 同じ正規化・同じ色を使うための唯一の置き場。
 * ------------------------------------------------------------------
 */

/**
 * ------------------------------------------------------------------
 * 気象庁公式震度色（気象庁配色指針 表2-2）。自前の色に
 * 置き換えないこと。
 * ------------------------------------------------------------------
 */
export const INTENSITY_COLORS: Record<string, string> = Object.freeze({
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

/**
 * ------------------
 * 震度クラスキーから表示ラベル（5-→5弱など）への対応。凍結済み。
 * ------------------
 */
export const INTENSITY_LABELS: Record<string, string> = Object.freeze({
  '1': '1',
  '2': '2',
  '3': '3',
  '4': '4',
  '5-': '5弱',
  '5+': '5強',
  '6-': '6弱',
  '6+': '6強',
  '7': '7',
});

const INTENSITY_ALIASES: Record<string, string> = {
  '5弱': '5-',
  '5強': '5+',
  '6弱': '6-',
  '6強': '6+',
  // ------------------
  // p2pアダプタのメタデータで使われるP2P maxScaleコード（10..70）。
  // ------------------
  '10': '1',
  '20': '2',
  '30': '3',
  '40': '4',
  '45': '5-',
  '50': '5+',
  '55': '6-',
  '60': '6+',
  '70': '7',
};

/**
 * ------------------
 * 震度値（"5弱" / "5-" / 50）をクラスキーへ正規化する。
 * ------------------
 */
export function normalizeIntensity(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const v = String(value).trim();
  const key = Object.hasOwn(INTENSITY_ALIASES, v) ? INTENSITY_ALIASES[v]! : v;
  // ------------------
  // "constructor" 等を震度クラスと誤認しない。
  // ------------------
  return Object.hasOwn(INTENSITY_LABELS, key) ? key : null;
}

/**
 * -----------------------------------------------------------------
 * メタデータからの最大震度抽出（ベストエフォート）。出典間で
 * キーが一致していない：p2pはmaxScale、wolfxはmaxIntensity、
 * dmdssはmax_intを使う。
 * -----------------------------------------------------------------
 */
export function maxIntensityOf(event: {
  metadata?: Record<string, unknown>;
}): string | null {
  const m = event.metadata ?? {};
  for (const key of ['max_int', 'maxInt', 'maxIntensity', 'maxScale']) {
    const hit = normalizeIntensity(m[key]);
    if (hit) return hit;
  }
  return null;
}

/**
 * ------------------
 * 震度クラスの弱い順。比較と凡例の並びの正本。
 * ------------------
 */
export const INTENSITY_ORDER = [
  '1',
  '2',
  '3',
  '4',
  '5-',
  '5+',
  '6-',
  '6+',
  '7',
] as const;

/**
 * ------------------------------------------------------------------
 * 分布図の震度色。判別しやすい配色で、通常カードの気象庁
 * 公式色とは別に持つ。
 * 凡例バーと塗り分けで同じ色を使うため混同は起きない。
 * ------------------------------------------------------------------
 */
export const DISTRIBUTION_COLORS: Record<string, string> = Object.freeze({
  '1': '#9aa5b1',
  '2': '#5b9bd5',
  '3': '#70ad47',
  '4': '#ffd966',
  '5-': '#ed7d31',
  '5+': '#e5484d',
  '6-': '#c00000',
  '6+': '#7030a0',
  '7': '#b40068',
});

/**
 * ------------------
 * 分布図用の震度ラベル。INTENSITY_LABELSと同内容を分布図側で持つ。
 * ------------------
 */
export const SCALE_LABEL: Record<string, string> = Object.freeze({
  '1': '1',
  '2': '2',
  '3': '3',
  '4': '4',
  '5-': '5弱',
  '5+': '5強',
  '6-': '6弱',
  '6+': '6強',
  '7': '7',
});

const P2P_CODE_TO_SCALE: Record<number, string> = {
  10: '1',
  20: '2',
  30: '3',
  40: '4',
  45: '5-',
  50: '5+',
  55: '6-',
  60: '6+',
  70: '7',
};

/**
 * ------------------
 * 津波区分（metadata.tsunamiStatus）の日本語表示。
 * ------------------
 */
export const TSUNAMI_STATUS_LABEL_JA: Record<string, string> = Object.freeze({
  none: '心配なし',
  unknown: '不明',
  checking: '調査中',
  'non-effective': '若干の海面変動',
  watch: '津波注意報',
  warning: '津波警報',
});

/**
 * ------------------
 * metadata.tsunamiStatusの検証済み区分キー。不正値はnull。
 * ------------------
 */
export function tsunamiStatusOf(event: {
  metadata?: Record<string, unknown>;
}): string | null {
  const raw = event.metadata?.tsunamiStatus;
  return typeof raw === 'string' && Object.hasOwn(TSUNAMI_STATUS_LABEL_JA, raw)
    ? raw
    : null;
}

/**
 * ------------------
 * 観測点・細分区域ごとの震度1件分（都道府県・名称・震度クラス）。
 * ------------------
 */
export interface IntensityPoint {
  pref: string;
  addr: string;
  /**
   * ------------------
   * 震度クラスキー（"1".."4","5-","5+","6-","6+","7"）。
   * ------------------
   */
  scale: string;
  /**
   * ------------------
   * trueなら市区町村ではなく気象庁の震度観測地域名。
   * ------------------
   */
  isArea: boolean;
}

/**
 * ------------------
 * メタデータから観測点別震度を検証付きで取り出す。
 * ------------------
 */
export function intensityPointsOf(event: {
  metadata?: Record<string, unknown>;
}): IntensityPoint[] {
  const raw = event.metadata?.intensityPoints;
  if (!Array.isArray(raw)) return [];
  const out: IntensityPoint[] = [];
  for (const item of raw.slice(0, 2000)) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    // ------------------
    // 都道府県名・住所は短い地名のはず。長大な文字列は対応付けの
    // 前方一致走査を重くするだけなので、ここで切り捨てる。
    // ------------------
    const pref =
      typeof rec.pref === 'string' && rec.pref.length <= 16 ? rec.pref : null;
    const addr =
      typeof rec.addr === 'string' && rec.addr.length <= 64 ? rec.addr : null;
    const scale =
      typeof rec.scale === 'number'
        ? (P2P_CODE_TO_SCALE[rec.scale] ?? null)
        : typeof rec.scale === 'string' && Object.hasOwn(SCALE_LABEL, rec.scale)
          ? rec.scale
          : null;
    if (!pref || !addr || !scale) continue;
    out.push({pref, addr, scale, isArea: rec.isArea === true});
  }
  return out;
}

/**
 * ------------------
 * 震度別観測地点数（弱い順、0件の階級も含む範囲で返す）。
 * ------------------
 */
export function intensityCounts(
  points: IntensityPoint[],
): {scale: string; count: number}[] {
  const counts = new Map<string, number>();
  for (const point of points) {
    counts.set(point.scale, (counts.get(point.scale) ?? 0) + 1);
  }
  const present = INTENSITY_ORDER.filter(s => counts.has(s));
  if (!present.length) return [];
  const maxIndex = INTENSITY_ORDER.indexOf(present[present.length - 1]!);
  return INTENSITY_ORDER.slice(0, maxIndex + 1).map(scale => ({
    scale,
    count: counts.get(scale) ?? 0,
  }));
}

/**
 * ------------------
 * 各都道府県の最大震度（embedの「各地の最大震度」用）。
 * ------------------
 */
export function maxIntensityByPrefecture(
  points: IntensityPoint[],
): {pref: string; scale: string}[] {
  const best = new Map<string, string>();
  for (const point of points) {
    const current = best.get(point.pref);
    if (
      !current ||
      INTENSITY_ORDER.indexOf(point.scale as (typeof INTENSITY_ORDER)[number]) >
        INTENSITY_ORDER.indexOf(current as (typeof INTENSITY_ORDER)[number])
    ) {
      best.set(point.pref, point.scale);
    }
  }
  return (
    [...best.entries()]
      .map(([pref, scale]) => ({pref, scale}))
      // ------------------
      // 同震度は都道府県名順に固定し、観測点の到着順で Embed の
      // 並びが変わらないようにする（決定的な出力）。
      // ------------------
      .sort(
        (a, b) =>
          INTENSITY_ORDER.indexOf(b.scale as (typeof INTENSITY_ORDER)[number]) -
            INTENSITY_ORDER.indexOf(
              a.scale as (typeof INTENSITY_ORDER)[number],
            ) || a.pref.localeCompare(b.pref, 'ja'),
      )
  );
}
