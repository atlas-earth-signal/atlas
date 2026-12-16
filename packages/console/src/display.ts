/* ==============================
   常時表示モード（純粋ヘルパー）
   ============================== */
/* ------------------
   プロジェクター等への常時表示向け。全情報源・全種別を監視し、
   注目すべき事象へ自動で焦点を合わせ、状況を文章で要約する
   「自律監視」画面の判断材料をここで作る。Reactには依存しない。
   ------------------ */
import type {EventDto} from './common.ts';

/**
 * ------------------
 * 震度クラスの弱い順。色とラベルは速報カード・分布図と揃える。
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
 * ------------------
 * 震度分布図の塗り色（delivery の DISTRIBUTION_COLORS と同値）。
 * ------------------
 */
export const INTENSITY_COLORS: Record<string, string> = {
  '1': '#9aa5b1',
  '2': '#5b9bd5',
  '3': '#70ad47',
  '4': '#ffd966',
  '5-': '#ed7d31',
  '5+': '#e5484d',
  '6-': '#c00000',
  '6+': '#7030a0',
  '7': '#b40068',
};

/**
 * ------------------
 * 震度クラスキーから表示ラベルへの対応。
 * ------------------
 */
export const INTENSITY_LABELS: Record<string, string> = {
  '1': '1',
  '2': '2',
  '3': '3',
  '4': '4',
  '5-': '5弱',
  '5+': '5強',
  '6-': '6弱',
  '6+': '6強',
  '7': '7',
};

const INTENSITY_ALIASES: Record<string, string> = {
  '5弱': '5-',
  '5強': '5+',
  '6弱': '6-',
  '6強': '6+',
};

/**
 * ------------------
 * 震度表記（"5弱" / "5-"）をクラスキーへ正規化する。不明はnull。
 * ------------------
 */
export function intensityKey(value: string | null | undefined): string | null {
  if (!value) return null;
  const key = Object.hasOwn(INTENSITY_ALIASES, value)
    ? INTENSITY_ALIASES[value]!
    : value;
  return Object.hasOwn(INTENSITY_LABELS, key) ? key : null;
}

/**
 * ------------------
 * 震度の強さ（弱い順の添字）。不明は -1。
 * ------------------
 */
export function intensityRank(value: string | null | undefined): number {
  const key = intensityKey(value);
  return key ? (INTENSITY_ORDER as readonly string[]).indexOf(key) : -1;
}

/**
 * ------------------
 * 津波区分の日本語表示。
 * ------------------
 */
export const TSUNAMI_LABEL: Record<string, string> = {
  none: '津波の心配はありません',
  unknown: '津波については不明です',
  checking: '津波を調査中です',
  'non-effective': '若干の海面変動が予想されます',
  watch: '津波注意報が発表されています',
  warning: '津波警報が発表されています',
};

/**
 * ------------------
 * 種別の日本語表示（常時表示の要約・ティッカー用）。
 * ------------------
 */
export const KIND_LABEL: Record<string, string> = {
  quake: '地震',
  eew: '緊急地震速報',
  tsunami: '津波',
  warning: '気象警報・注意報',
  typhoon: '台風',
  flood: '洪水',
  sediment: '土砂災害',
  tornado: '竜巻',
  'record-rain': '記録的短時間大雨',
  'linear-rain': '線状降水帯',
  volcano: '火山',
  river: '河川',
  dam: 'ダム',
  heat: '熱中症',
  evacuation: '避難情報',
  'quake-advisory': '地震関連情報',
  'weather-info': '気象情報',
  'power-outage': '停電',
  'telecom-outage': '通信障害',
  tide: '潮位',
  lightning: '雷',
  'fdma-report': '消防庁情報',
  'marine-warning': '海上警報',
  'marine-forecast': '海上予報',
  forecast: '天気予報',
  outlook: '天候見通し',
  'road-closure': '道路通行止め',
  userquake: '地震感知',
  'hazard-risk': '危険度分布',
  'air-quality': '大気質',
  'traffic-anomaly': '交通異常',
  wave: '波浪',
  'global-alert': '海外災害',
  'tide-info': '潮位情報',
};

const SEVERITY_RANK: Record<string, number> = {
  info: 0,
  low: 1,
  medium: 2,
  high: 3,
  critical: 4,
};

/**
 * ------------------
 * 重要度の強さ。不明は情報扱い。
 * ------------------
 */
export function severityRankOf(severity: string): number {
  return Object.hasOwn(SEVERITY_RANK, severity) ? SEVERITY_RANK[severity]! : 0;
}

function eventTime(e: EventDto): number {
  const t = e.occurredAt ? Date.parse(e.occurredAt) : NaN;
  return Number.isFinite(t) ? t : -Infinity;
}

/**
 * ------------------------------------------------------------------
 * 同じ地震を複数経路が報じた重複を束ねる。発生分・震源地名・
 * マグニチュード（小数1桁）が同じものは同一とみなし、観測点別
 * 震度を持つ報、最大震度を持つ報の順に代表を選ぶ。新しい順に返す。
 * ------------------------------------------------------------------
 */
export function dedupeQuakes(events: EventDto[]): EventDto[] {
  const quakes = events.filter(e => e.kind === 'quake');
  const groups = new Map<string, EventDto>();
  const score = (e: EventDto) =>
    (e.intensityPoints?.length ? 4 : 0) +
    (e.maxIntensity ? 2 : 0) +
    (typeof e.magnitude === 'number' ? 1 : 0);
  for (const e of quakes) {
    const t = eventTime(e);
    const minute = Number.isFinite(t) ? Math.floor(t / 60_000) : 'x';
    const mag = typeof e.magnitude === 'number' ? e.magnitude.toFixed(1) : 'x';
    const key = `${minute}|${e.region ?? e.title}|${mag}`;
    const current = groups.get(key);
    if (!current || score(e) > score(current)) groups.set(key, e);
  }
  return [...groups.values()].sort((a, b) => eventTime(b) - eventTime(a));
}

/**
 * ------------------------------------------------------------------
 * 日本周辺の事象か。常時表示・配信画面は日本の地震を主役にするため、
 * 海外地震（USGS等）は震度情報があるか大規模な場合だけ扱い、
 * 通常は日本周辺の地震を最新・リストに使う。位置が無いものは
 * 震度情報の有無で判断する。
 * ------------------------------------------------------------------
 */
export function isJapanEvent(e: EventDto): boolean {
  if (e.intensityPoints?.length || e.maxIntensity) return true;
  if (
    typeof e.latitude === 'number' &&
    typeof e.longitude === 'number' &&
    Number.isFinite(e.latitude) &&
    Number.isFinite(e.longitude)
  ) {
    return (
      e.latitude >= 20 &&
      e.latitude <= 50 &&
      e.longitude >= 122 &&
      e.longitude <= 152
    );
  }
  /* ------------------
     位置が無い警報・注意報等は国内情報として扱う。
     ------------------ */
  return true;
}

/**
 * ------------------
 * 都道府県ごとの最大震度（クラスキー）。震度分布図の塗り分け用。
 * ------------------
 */
export function prefIntensity(e: EventDto | null): Map<string, string> {
  const out = new Map<string, string>();
  for (const point of e?.intensityPoints ?? []) {
    const key = intensityKey(point.scale);
    if (!key) continue;
    const current = out.get(point.pref);
    if (!current || intensityRank(key) > intensityRank(current)) {
      out.set(point.pref, key);
    }
  }
  return out;
}

/**
 * ------------------
 * 地図の表示範囲（経緯度）。
 * ------------------
 */
export interface DisplayRange {
  minLon: number;
  maxLon: number;
  minLat: number;
  maxLat: number;
}

/**
 * ------------------
 * 全国表示の既定範囲（沖縄〜北海道）。
 * ------------------
 */
export const JAPAN_RANGE: DisplayRange = {
  minLon: 128.5,
  maxLon: 146.5,
  minLat: 30.5,
  maxLat: 45.8,
};

/**
 * ------------------------------------------------------------------
 * 焦点イベントへ地図を寄せる範囲。震度観測県のラベル位置と震源を
 * 包み、最小の広がりを確保して余白を付ける。位置情報が無ければ
 * 全国表示へ倒す。
 * ------------------------------------------------------------------
 */
export function fitRange(
  focus: EventDto | null,
  prefLabels: Map<string, [number, number]>,
): DisplayRange {
  if (!focus) return JAPAN_RANGE;
  const points: [number, number][] = [];
  if (
    typeof focus.latitude === 'number' &&
    typeof focus.longitude === 'number' &&
    Number.isFinite(focus.latitude) &&
    Number.isFinite(focus.longitude)
  ) {
    points.push([focus.longitude, focus.latitude]);
  }
  for (const pref of prefIntensity(focus).keys()) {
    const label = prefLabels.get(pref);
    if (label) points.push(label);
  }
  if (!points.length) return JAPAN_RANGE;
  let minLon = Math.min(...points.map(p => p[0]));
  let maxLon = Math.max(...points.map(p => p[0]));
  let minLat = Math.min(...points.map(p => p[1]));
  let maxLat = Math.max(...points.map(p => p[1]));
  /* ------------------
     最小の広がり: 近すぎるズームで周辺が見えなくならないようにする。
     ------------------ */
  const minLonSpan = 5.5;
  const minLatSpan = 4.2;
  if (maxLon - minLon < minLonSpan) {
    const c = (minLon + maxLon) / 2;
    minLon = c - minLonSpan / 2;
    maxLon = c + minLonSpan / 2;
  }
  if (maxLat - minLat < minLatSpan) {
    const c = (minLat + maxLat) / 2;
    minLat = c - minLatSpan / 2;
    maxLat = c + minLatSpan / 2;
  }
  const padLon = (maxLon - minLon) * 0.12;
  const padLat = (maxLat - minLat) * 0.12;
  return {
    minLon: minLon - padLon,
    maxLon: maxLon + padLon,
    minLat: minLat - padLat,
    maxLat: maxLat + padLat,
  };
}

/**
 * ------------------------------------------------------------------
 * 自律監視の焦点選定。直近6時間で最も重要度の高い有効イベントを
 * 優先し、同点は新しい順。無ければ最新地震、それも無ければ
 * 最新イベント。平常時は最新地震へ寄せた画面になる。
 * ------------------------------------------------------------------
 */
export function pickFocus(
  events: EventDto[],
  quakes: EventDto[],
  nowMs: number,
): EventDto | null {
  const recent = events.filter(
    e =>
      e.status === 'active' &&
      severityRankOf(e.severity) >= 2 &&
      isJapanEvent(e) &&
      nowMs - eventTime(e) < 6 * 3_600_000,
  );
  if (recent.length) {
    return [...recent].sort(
      (a, b) =>
        severityRankOf(b.severity) - severityRankOf(a.severity) ||
        eventTime(b) - eventTime(a),
    )[0]!;
  }
  return quakes[0] ?? events[0] ?? null;
}

/**
 * ------------------
 * 情報源の稼働状況（要約文の材料）。
 * ------------------
 */
export interface SourceHealth {
  total: number;
  ok: number;
  error: number;
  disabled: number;
}

/**
 * ------------------------------------------------------------------
 * 状況要約の文章を組み立てる。全種別の直近動向、最大震度、
 * 有効な警戒情報、情報源の稼働を短い文で並べる。データから
 * 機械的に作る要約であり、推測は混ぜない。
 * ------------------------------------------------------------------
 */
export function summarize(
  events: EventDto[],
  quakes: EventDto[],
  health: SourceHealth,
  nowMs: number,
): string[] {
  const lines: string[] = [];
  const dayAgo = nowMs - 24 * 3_600_000;
  const quakes24 = quakes.filter(e => eventTime(e) >= dayAgo);
  const maxQuake = quakes24.reduce<EventDto | null>(
    (best, e) =>
      !best || intensityRank(e.maxIntensity) > intensityRank(best.maxIntensity)
        ? e
        : best,
    null,
  );
  if (quakes24.length) {
    const maxText = maxQuake?.maxIntensity
      ? `、最大震度は${maxQuake.region ?? ''}の震度${maxQuake.maxIntensity}`
      : '';
    lines.push(`直近24時間の地震は${quakes24.length}件${maxText}です。`);
  } else {
    lines.push('直近24時間に記録された地震はありません。');
  }

  const alerts = events.filter(
    e =>
      e.status === 'active' &&
      e.kind !== 'global-alert' &&
      isJapanEvent(e) &&
      severityRankOf(e.severity) >= 3 &&
      nowMs - eventTime(e) < 24 * 3_600_000,
  );
  if (alerts.length) {
    const kinds = [
      ...new Set(alerts.map(e => KIND_LABEL[e.kind] ?? e.kind)),
    ].slice(0, 4);
    lines.push(
      `重要度の高い情報が${alerts.length}件有効です（${kinds.join('・')}）。`,
    );
  } else {
    lines.push('重要度の高い警戒情報は現在ありません。');
  }

  const activeKinds = new Set(
    events.filter(e => eventTime(e) >= dayAgo).map(e => e.kind),
  );
  lines.push(
    `全${Object.keys(KIND_LABEL).length}種別のうち、直近24時間に動きがあったのは${activeKinds.size}種別です。`,
  );

  if (health.total > 0) {
    const errorText = health.error ? `、異常${health.error}経路` : '';
    lines.push(
      `情報源は${health.total}経路中${health.ok}経路が正常${errorText}で、監視を続けています。`,
    );
  }
  return lines;
}

/**
 * ------------------
 * 新年までの残り時間の表示（常時表示の時計脇）。
 * ------------------
 */
export function newYearCountdown(now: Date): string {
  const target = new Date(now.getFullYear() + 1, 0, 1);
  const diff = Math.max(0, target.getTime() - now.getTime());
  const days = Math.floor(diff / 86_400_000);
  const hours = Math.floor((diff % 86_400_000) / 3_600_000);
  const minutes = Math.floor((diff % 3_600_000) / 60_000);
  const seconds = Math.floor((diff % 60_000) / 1000);
  return `新年まで ${days}日 ${hours}時間 ${minutes}分 ${seconds}秒`;
}

/**
 * ------------------
 * 深さの表示。「ごく浅い」は10km未満の慣用表現に寄せる。
 * ------------------
 */
export function depthText(depthKm: number | null | undefined): string {
  if (typeof depthKm !== 'number' || !Number.isFinite(depthKm)) return '';
  if (depthKm < 10) return '深さごく浅い';
  return `深さ${Math.round(depthKm)}km`;
}

/**
 * ------------------
 * 日時の表示（2026/12/16 13:30 形式、常時表示用）。
 * ------------------
 */
export function displayDateTime(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const pad = (n: number) => String(n).padStart(2, '0');
  return (
    `${d.getFullYear()}/${pad(d.getMonth() + 1)}/${pad(d.getDate())} ` +
    `${pad(d.getHours())}:${pad(d.getMinutes())}`
  );
}

/**
 * ------------------------------------------------------------------
 * 直近24時間の1時間ごとの地震回数（古い順、24要素）。
 * 配信画面の小さな棒グラフに使う。
 * ------------------------------------------------------------------
 */
export function hourlyQuakeCounts(quakes: EventDto[], nowMs: number): number[] {
  const counts = new Array<number>(24).fill(0);
  for (const q of quakes) {
    const t = eventTime(q);
    const ageHours = Math.floor((nowMs - t) / 3_600_000);
    if (ageHours >= 0 && ageHours < 24) {
      counts[23 - ageHours] = (counts[23 - ageHours] ?? 0) + 1;
    }
  }
  return counts;
}

/**
 * ------------------------------------------------------------------
 * 観測点別震度を震度の強い順に束ねる。同じ震度の地点名を並べ、
 * 配信画面の情報パネルで読み上げ・表示しやすい形にする。
 * ------------------------------------------------------------------
 */
export function intensityPointGroups(
  e: EventDto | null,
): {scale: string; label: string; places: string[]}[] {
  const byScale = new Map<string, string[]>();
  for (const point of e?.intensityPoints ?? []) {
    const key = intensityKey(point.scale);
    if (!key) continue;
    const list = byScale.get(key) ?? [];
    if (!list.includes(point.addr)) list.push(point.addr);
    byScale.set(key, list);
  }
  return [...byScale.entries()]
    .sort((a, b) => intensityRank(b[0]) - intensityRank(a[0]))
    .map(([scale, places]) => ({
      scale,
      label: INTENSITY_LABELS[scale] ?? scale,
      places,
    }));
}

/**
 * ------------------------------------------------------------------
 * 情報パネルに出す警戒情報一覧。直近24時間で有効な中重要度以上を
 * 重要度順・新しい順に並べる（地震そのものは除く）。
 * ------------------------------------------------------------------
 */
export function alertList(events: EventDto[], nowMs: number): EventDto[] {
  return events
    .filter(
      e =>
        e.kind !== 'quake' &&
        e.kind !== 'global-alert' &&
        isJapanEvent(e) &&
        e.status === 'active' &&
        severityRankOf(e.severity) >= 2 &&
        nowMs - eventTime(e) < 24 * 3_600_000,
    )
    .sort(
      (a, b) =>
        severityRankOf(b.severity) - severityRankOf(a.severity) ||
        eventTime(b) - eventTime(a),
    )
    .slice(0, 8);
}

/**
 * ------------------
 * 発生からの経過時間の表示（配信画面の最新地震カード用）。
 * ------------------
 */
export function elapsedText(
  iso: string | null | undefined,
  nowMs: number,
): string {
  if (!iso) return '';
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return '';
  const sec = Math.max(0, Math.floor((nowMs - t) / 1000));
  if (sec < 60) return `発生から${sec}秒`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `発生から${min}分`;
  const hours = Math.floor(min / 60);
  if (hours < 24) return `発生から${hours}時間${min % 60}分`;
  return `発生から${Math.floor(hours / 24)}日`;
}

/**
 * ------------------------------------------------------------------
 * その他情報パネル用。地震・警戒情報以外（台風・火山・停電・
 * 交通など）の直近24時間の動きを新しい順に並べる。
 * ------------------------------------------------------------------
 */
export function otherInfoList(events: EventDto[], nowMs: number): EventDto[] {
  const seen = new Set<string>();
  return events
    .filter(e => {
      if (e.kind === 'quake' || e.kind === 'eew') return false;
      if (nowMs - eventTime(e) >= 24 * 3_600_000) return false;
      const key = `${e.kind}|${e.title}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort((a, b) => eventTime(b) - eventTime(a))
    .slice(0, 8);
}

/**
 * ------------------
 * 総合警戒レベル。配信画面上部バーの色と表示に使う。
 * ------------------
 */
export interface AlertLevel {
  level: 'normal' | 'caution' | 'warning' | 'danger';
  label: string;
}

/**
 * ------------------------------------------------------------------
 * 直近の事象から総合警戒レベルを決める。EEW・津波警報・震度5弱
 * 以上は危険、震度4や重要度highは警戒、震度3や中重要度は注意。
 * ------------------------------------------------------------------
 */
export function alertLevel(
  events: EventDto[],
  quakes: EventDto[],
  nowMs: number,
): AlertLevel {
  const recent = (e: EventDto, hours: number) =>
    nowMs - eventTime(e) < hours * 3_600_000;
  const danger =
    events.some(
      e =>
        e.status === 'active' &&
        recent(e, 1) &&
        (e.kind === 'eew' || e.severity === 'critical'),
    ) ||
    quakes.some(
      q =>
        recent(q, 3) &&
        (intensityRank(q.maxIntensity) >= 4 || q.tsunamiStatus === 'warning'),
    );
  if (danger) return {level: 'danger', label: '危険・警戒中'};
  const warning =
    events.some(
      e =>
        e.status === 'active' &&
        recent(e, 6) &&
        severityRankOf(e.severity) >= 3,
    ) || quakes.some(q => recent(q, 6) && intensityRank(q.maxIntensity) >= 3);
  if (warning) return {level: 'warning', label: '警戒中'};
  const caution =
    events.some(
      e =>
        e.status === 'active' &&
        recent(e, 6) &&
        severityRankOf(e.severity) >= 2,
    ) || quakes.some(q => recent(q, 6) && intensityRank(q.maxIntensity) >= 2);
  if (caution) return {level: 'caution', label: '注意'};
  return {level: 'normal', label: '平常監視中'};
}

/**
 * ------------------------------------------------------------------
 * 配信タイトル案。現在の状況から地震ライブらしい題名を作る。
 * 配信者がコピーしてそのまま使える形にする。
 * ------------------------------------------------------------------
 */
export function streamTitle(
  quakes: EventDto[],
  level: AlertLevel,
  now: Date,
): string {
  const date = `${now.getMonth() + 1}/${now.getDate()}`;
  const latest = quakes[0];
  const latestText = latest
    ? `最新地震 ${latest.region ?? latest.title}${
        latest.maxIntensity ? ` 最大震度${latest.maxIntensity}` : ''
      }`
    : '地震・災害情報を常時監視';
  return `【地震ライブ】${date} ATLAS 全情報源監視中｜${level.label}｜${latestText}`;
}

/**
 * ------------------
 * 読み上げ用に文を整える。単位・略語・記号を読みやすい形へ
 * 置き換え、長すぎる本文は先頭の文だけに短縮する。
 * 字幕表示には元の文を使い、音声だけこちらを使う。
 * ------------------
 */
export function speechText(text: string): string {
  let out = text
    .replace(/https?:\/\/\S+/g, '')
    .replace(/ATLAS/g, 'アトラス')
    .replace(/EEW/g, '緊急地震速報')
    .replace(/GDACS/g, 'ジーダックス')
    .replace(/\bM(\d+(?:\.\d+)?)\b/g, 'マグニチュード$1')
    .replace(/震度([1-7])(弱|強)?/g, (_m, n: string, suffix?: string) => {
      const reading: Record<string, string> = {
        '1': 'いち',
        '2': 'に',
        '3': 'さん',
        '4': 'よん',
        '5': 'ご',
        '6': 'ろく',
        '7': 'なな',
      };
      const tail = suffix === '弱' ? 'じゃく' : suffix === '強' ? 'きょう' : '';
      return `しんど${reading[n] ?? n}${tail}`;
    })
    .replace(/(\d)km\/h/g, '$1キロメートル毎時')
    .replace(/(\d)km/g, '$1キロメートル')
    .replace(/(\d)m\/s/g, '$1メートル毎秒')
    .replace(/(\d)mm/g, '$1ミリ')
    .replace(/(\d)cm/g, '$1センチ')
    .replace(/(\d)hPa/g, '$1ヘクトパスカル')
    .replace(/(\d)%/g, '$1パーセント')
    .replace(/(\d)℃/g, '$1度')
    .replace(/【([^】]*)】/g, '、$1、')
    .replace(/[（）()]/g, '、')
    .replace(/[・/:：]/g, '、')
    .replace(/(\d)\s*[-〜~]\s*(\d)/g, '$1から$2')
    .replace(/\s+/g, ' ')
    .replace(/、+/g, '、')
    .replace(/。+/g, '。')
    .trim();
  /* ------------------
     長文は先頭3文・180文字まで。速報の要点だけ読む。
     ------------------ */
  const sentences = out.split('。').filter(Boolean);
  if (sentences.length > 3) out = `${sentences.slice(0, 3).join('。')}。`;
  if (out.length > 180) out = `${out.slice(0, 180)}。以下省略します。`;
  return out;
}

/**
 * ------------------
 * 停電マップ用に、停電イベントを都道府県別の戸数へ集計する。
 * 戸数は本文・タイトルの「約○軒／○戸」表記から拾う。
 * ------------------
 */
export const PREFECTURE_NAMES = [
  '北海道',
  '青森県',
  '岩手県',
  '宮城県',
  '秋田県',
  '山形県',
  '福島県',
  '茨城県',
  '栃木県',
  '群馬県',
  '埼玉県',
  '千葉県',
  '東京都',
  '神奈川県',
  '新潟県',
  '富山県',
  '石川県',
  '福井県',
  '山梨県',
  '長野県',
  '岐阜県',
  '静岡県',
  '愛知県',
  '三重県',
  '滋賀県',
  '京都府',
  '大阪府',
  '兵庫県',
  '奈良県',
  '和歌山県',
  '鳥取県',
  '島根県',
  '岡山県',
  '広島県',
  '山口県',
  '徳島県',
  '香川県',
  '愛媛県',
  '高知県',
  '福岡県',
  '佐賀県',
  '長崎県',
  '熊本県',
  '大分県',
  '宮崎県',
  '鹿児島県',
  '沖縄県',
];

export function outageByPref(
  events: EventDto[],
): Map<string, {households: number; count: number}> {
  const out = new Map<string, {households: number; count: number}>();
  for (const e of events) {
    if (e.kind !== 'power-outage' || e.status !== 'active') continue;
    const text = `${e.region ?? ''} ${e.title} ${e.body ?? ''}`;
    const pref = PREFECTURE_NAMES.find(name => text.includes(name));
    if (!pref) continue;
    const m = text.match(/約?\s*([\d,]+)\s*(?:軒|戸)/);
    const households = m ? Number(m[1]!.replaceAll(',', '')) : 0;
    const cur = out.get(pref) ?? {households: 0, count: 0};
    cur.households += households;
    cur.count += 1;
    out.set(pref, cur);
  }
  return out;
}

/** 停電戸数から地図の塗り色を決める。 */
export function outageColor(households: number): string {
  if (households >= 10000) return '#c00000';
  if (households >= 1000) return '#e5484d';
  if (households >= 100) return '#ed7d31';
  if (households > 0) return '#ffd966';
  return '#5b9bd5';
}

/**
 * ------------------
 * 強震モニタ風の推定震度円。震源からの距離で震度が
 * 弱まる目安を同心円で示す（実測ではない推定表示）。
 * 半径は経度差換算の概算。
 * ------------------
 */
export function kyoshinCircles(
  magnitude: number | null,
  depthKm: number | null,
): {label: string; radiusDeg: number; color: string}[] {
  const m = magnitude ?? 5;
  const depthFactor = Math.max(0.5, 1 - (depthKm ?? 10) / 300);
  const base = Math.max(0.3, (m - 3.5) * 0.55) * depthFactor;
  return [
    {label: '震度5弱以上', radiusDeg: base * 0.45, color: '#e5484d'},
    {label: '震度4', radiusDeg: base * 0.75, color: '#ed7d31'},
    {label: '震度3', radiusDeg: base * 1.15, color: '#ffd966'},
    {label: '震度1', radiusDeg: base * 1.8, color: '#9aa5b1'},
  ];
}

/**
 * ------------------
 * 地図層の定義。震度・停電・強震に加え、雨雲・台風・津波・
 * 火山・河川・避難・交通・ヒート・海外を切り替えられる。
 * ------------------
 */
export const MAP_LAYERS = [
  'quake',
  'outage',
  'alert',
  'rain',
  'typhoon',
  'tsunami',
  'volcano',
  'river',
  'evacuation',
  'transport',
  'heat',
  'world',
] as const;
export type MapLayer = (typeof MAP_LAYERS)[number];

export const MAP_LAYER_LABEL: Record<MapLayer, string> = {
  quake: '震度分布',
  outage: '停電マップ',
  alert: '強震モニタ風',
  rain: '雨雲レーダー',
  typhoon: '台風進路',
  tsunami: '津波マップ',
  volcano: '火山マップ',
  river: '河川水位',
  evacuation: '避難情報',
  transport: '交通マップ',
  heat: '過去地震ヒート',
  world: '海外地震',
};

/** 層ごとに対象とする種別（マーカー表示用）。 */
export const LAYER_KINDS: Partial<Record<MapLayer, string[]>> = {
  typhoon: ['typhoon'],
  tsunami: ['tsunami'],
  volcano: ['volcano'],
  river: ['river', 'dam', 'flood'],
  evacuation: ['evacuation'],
  transport: ['road-closure', 'traffic-anomaly', 'telecom-outage'],
  world: ['global-alert'],
};

/**
 * ------------------
 * 避難・津波など、地域名から都道府県を塗る層の集計。
 * ------------------
 */
export function prefEventCounts(
  events: EventDto[],
  kinds: string[],
): Map<string, number> {
  const out = new Map<string, number>();
  for (const e of events) {
    if (!kinds.includes(e.kind) || e.status !== 'active') continue;
    const text = `${e.region ?? ''} ${e.title} ${e.body ?? ''}`;
    for (const pref of PREFECTURE_NAMES) {
      if (text.includes(pref)) out.set(pref, (out.get(pref) ?? 0) + 1);
    }
  }
  return out;
}

/**
 * ------------------
 * 海外地震層用の粗い大陸輪郭（経度・緯度の簡略ポリゴン）。
 * 位置関係が分かる程度の概形で、精密な海岸線ではない。
 * ------------------
 */
export const WORLD_LAND: [number, number][][] = [
  // 北アメリカ
  [
    [-168, 66],
    [-140, 70],
    [-125, 71],
    [-110, 68],
    [-95, 69],
    [-85, 66],
    [-80, 62],
    [-78, 58],
    [-65, 50],
    [-60, 46],
    [-70, 42],
    [-74, 39],
    [-76, 35],
    [-80, 32],
    [-81, 26],
    [-84, 30],
    [-89, 30],
    [-94, 29],
    [-97, 26],
    [-97, 22],
    [-94, 18],
    [-90, 21],
    [-87, 21],
    [-88, 16],
    [-83, 9],
    [-79, 9],
    [-83, 15],
    [-90, 14],
    [-95, 16],
    [-102, 18],
    [-105, 20],
    [-110, 24],
    [-114, 29],
    [-117, 33],
    [-122, 37],
    [-124, 42],
    [-124, 47],
    [-130, 54],
    [-145, 60],
    [-158, 58],
    [-165, 60],
  ],
  // 南アメリカ
  [
    [-79, 9],
    [-72, 12],
    [-64, 10],
    [-52, 5],
    [-44, -3],
    [-35, -8],
    [-39, -15],
    [-40, -22],
    [-48, -27],
    [-52, -33],
    [-58, -39],
    [-65, -41],
    [-65, -45],
    [-67, -50],
    [-69, -54],
    [-71, -54],
    [-74, -50],
    [-73, -44],
    [-73, -37],
    [-72, -30],
    [-70, -20],
    [-70, -18],
    [-75, -15],
    [-79, -8],
    [-81, -4],
    [-80, 1],
    [-77, 4],
  ],
  // アフリカ
  [
    [-6, 35],
    [10, 37],
    [11, 34],
    [20, 32],
    [30, 31],
    [33, 27],
    [35, 23],
    [38, 20],
    [40, 15],
    [43, 12],
    [48, 11],
    [51, 12],
    [48, 5],
    [42, -2],
    [40, -10],
    [36, -20],
    [33, -27],
    [28, -33],
    [20, -35],
    [17, -32],
    [15, -27],
    [12, -18],
    [13, -10],
    [9, -1],
    [9, 4],
    [4, 6],
    [-3, 5],
    [-8, 5],
    [-13, 8],
    [-17, 15],
    [-16, 21],
    [-15, 27],
    [-10, 31],
  ],
  // ユーラシア
  [
    [-9, 37],
    [-9, 43],
    [-2, 44],
    [0, 46],
    [-5, 48],
    [0, 50],
    [5, 53],
    [8, 55],
    [8, 57],
    [18, 56],
    [21, 60],
    [25, 60],
    [28, 66],
    [32, 70],
    [45, 68],
    [60, 69],
    [75, 72],
    [90, 75],
    [105, 77],
    [120, 73],
    [135, 72],
    [150, 70],
    [165, 69],
    [178, 66],
    [170, 60],
    [158, 52],
    [150, 45],
    [142, 42],
    [140, 38],
    [138, 35],
    [135, 34],
    [129, 33],
    [126, 38],
    [122, 38],
    [120, 32],
    [118, 25],
    [110, 20],
    [108, 12],
    [104, 8],
    [100, 6],
    [98, 10],
    [94, 17],
    [91, 22],
    [88, 22],
    [80, 15],
    [77, 8],
    [72, 20],
    [66, 25],
    [61, 25],
    [57, 27],
    [52, 26],
    [50, 29],
    [48, 30],
    [44, 29],
    [43, 12],
    [40, 15],
    [35, 28],
    [34, 31],
    [36, 36],
    [30, 36],
    [27, 37],
    [23, 36],
    [19, 40],
    [15, 38],
    [12, 44],
    [8, 44],
    [3, 43],
    [0, 39],
    [-2, 37],
  ],
  // 東南アジア・インドネシア概形
  [
    [95, 5],
    [100, 0],
    [105, -3],
    [110, -2],
    [115, -3],
    [120, -4],
    [125, -2],
    [130, -3],
    [136, -2],
    [141, -3],
    [146, -6],
    [150, -9],
    [145, -8],
    [140, -8],
    [132, -4],
    [125, -9],
    [118, -10],
    [110, -7],
    [102, -4],
    [97, 2],
  ],
  // オーストラリア
  [
    [113, -22],
    [114, -28],
    [115, -34],
    [118, -35],
    [124, -33],
    [130, -32],
    [136, -35],
    [140, -38],
    [145, -38],
    [150, -37],
    [153, -30],
    [153, -25],
    [151, -20],
    [146, -19],
    [143, -15],
    [142, -11],
    [140, -17],
    [136, -15],
    [135, -12],
    [132, -11],
    [126, -14],
    [122, -17],
    [118, -20],
    [114, -21],
  ],
];
