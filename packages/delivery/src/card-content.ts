import {magnitudeTypeOf, type Kind, type Severity} from '@atlas/core';
import {
  INTENSITY_COLORS,
  INTENSITY_LABELS,
  maxIntensityOf,
} from './intensity.ts';
import {severityColorOf} from './labels.ts';
import {capCodePoints, cleanText, stripPictographs, wrapText} from './text.ts';

/**
 * ------------------------------------------------------------------
 * 速報カードの「何を載せるか」：見出し導出、主要指標、事実チップ、
 * 補足文の選択と標準行動指針。描画（image.ts / card-map.ts）から
 * 分離し、事実の捏造なしにイベントから導出する規則だけを持つ。
 * ------------------------------------------------------------------
 */

export interface EventCardInput {
  kind: Kind;
  title: string;
  body?: string | null;
  region?: string | null;
  severity: Severity;
  magnitude?: number | null;
  depthKm?: number | null;
  latitude?: number | null;
  longitude?: number | null;
  occurredAt?: string | null;
  /**
   * ------------------
   * 検知時刻。occurredAt不明時に検知として表示。
   * ------------------
   */
  firstSeenAt?: string | null;
  /**
   * ------------------
   * 保存状態。resolved/expiredでは、タイトル・本文・数値が
   * 継続中の内容のまま残っていても、カードは復旧・解除・終了
   * として描く（投稿本文との不一致防止）。
   * ------------------
   */
  status?: 'active' | 'resolved' | 'expired';
  /**
   * ------------------
   * 最終更新時刻。復旧・解除カードの時刻表示に使う。
   * ------------------
   */
  updatedAt?: string | null;
  metadata?: Record<string, unknown>;
}

/**
 * ------------------
 * 復旧・解除・終了済みか。
 * ------------------
 */
export function isClosedEvent(event: EventCardInput): boolean {
  return event.status === 'resolved' || event.status === 'expired';
}

/**
 * ------------------------------------------------------------------
 * 終了状態で見出し・主指標・補足を復旧・解除へ上書きする種別。
 * 地震・予報・報告系は保存期間切れ（expired）でも過去の事実として
 * そのまま描くため含めない。
 * ------------------------------------------------------------------
 */
const CLOSED_CARD_KINDS: ReadonlySet<string> = new Set([
  'eew',
  'tsunami',
  'warning',
  'flood',
  'sediment',
  'tornado',
  'record-rain',
  'linear-rain',
  'volcano',
  'river',
  'dam',
  'heat',
  'evacuation',
  'power-outage',
  'telecom-outage',
  'lightning',
  'marine-warning',
  'road-closure',
  'hazard-risk',
  'traffic-anomaly',
]);

/**
 * ------------------
 * 終了状態の上書き描画対象か。
 * ------------------
 */
export function isClosedCardEvent(event: EventCardInput): boolean {
  if (isClosedEvent(event) && CLOSED_CARD_KINDS.has(event.kind)) return true;
  // ------------------
  // 保存状態がactiveでも、取消・解除が明示された報は終了として描く。
  // ------------------
  if (event.kind === 'eew' && event.metadata?.isCancel === true) return true;
  if (event.kind === 'tsunami' && event.metadata?.cancelled === true)
    return true;
  return false;
}

/**
 * ------------------------------------------------------------------
 * 一部解除・格下げ等の「閉じ様updated」の差分表現。継続中でも
 * 対象縮小・レベル低下が明示された報は、その差分自体が読者に
 * 伝えるべき事実であり、通常の続報として埋もれさせない。
 * ------------------------------------------------------------------
 */
export interface ChangeNote {
  /**
   * ------------------
   * 状態ピル表示（一部解除／格下げ／縮小）。
   * ------------------
   */
  label: string;
  /**
   * ------------------
   * 差分を述べる文（本文から逐語抽出、無ければ定型文）。
   * ------------------
   */
  sentence: string;
}

/**
 * ------------------
 * 一部解除・格下げの検出。該当なしはnull。
 * ------------------
 */
export function changeNoteOf(event: EventCardInput): ChangeNote | null {
  if (isClosedCardEvent(event)) return null;
  const metaNote =
    typeof event.metadata?.changeNote === 'string'
      ? cleanText(event.metadata.changeNote, 120)
      : '';
  const text = `${event.title} ${event.body ?? ''}`;
  const patterns: {label: string; re: RegExp; fallback: string}[] = [
    {
      label: '一部解除',
      re: /一部(の地域|地域)?(で|は)?解除|解除された地域/,
      fallback: '一部の地域で解除されました。残りの地域では継続中です。',
    },
    {
      label: '格下げ',
      /* ------------------
         格上げ（注意報→警報、レベル上昇の切替）や、水位等の
         引き下げを格下げと誤認しないよう、警報・注意報・レベル
         の文脈がある場合だけに限る。
         ------------------ */
      re: /(警報|注意報)(から|を)注意報?(に|へ)?(切り替え|切替|引き下げ|格下げ)|(警報|注意報|警戒レベル|レベル)[^。]{0,16}(引き下げ|格下げ)/,
      fallback:
        '警戒の段階が引き下げられました。引き続き公式発表を確認してください。',
    },
    {
      label: '縮小',
      re: /対象(地域|範囲|地区)(が|は)?(縮小|狭ま)|規制範囲(が|は)?縮小/,
      fallback: '対象範囲は縮小しました。残りの範囲では継続中です。',
    },
  ];
  for (const {label, re, fallback} of patterns) {
    if (metaNote && re.test(metaNote)) return {label, sentence: metaNote};
    if (!re.test(text)) continue;
    const sentence = (event.body ?? '')
      .split(/(?<=。)/)
      .map(x => x.trim())
      .find(x => re.test(x) && x.length <= 160);
    return {label, sentence: sentence ?? fallback};
  }
  return metaNote ? {label: '続報', sentence: metaNote} : null;
}

/**
 * ------------------------------------------------------------------
 * 時刻ラベルの種別別精緻化。観測値の時刻を「発表」、予報の
 * 対象日を「発生」と誤表示しない。対象日メタデータがある
 * 予報系だけ「対象」とし、無い場合は発表時刻として扱う。
 * ------------------------------------------------------------------
 */
export function timeLabelOf(event: EventCardInput): string {
  if (isClosedCardEvent(event)) {
    return event.kind === 'power-outage' || event.kind === 'telecom-outage'
      ? '復旧'
      : event.status === 'expired'
        ? '終了'
        : '解除';
  }
  const observed = new Set([
    'tide',
    'tide-info',
    'wave',
    'river',
    'dam',
    'air-quality',
    'heat',
    'lightning',
    'hazard-risk',
  ]);
  if (observed.has(event.kind)) return '観測';
  const forecast = new Set(['forecast', 'outlook', 'marine-forecast']);
  if (
    forecast.has(event.kind) &&
    (typeof event.metadata?.targetDate === 'string' ||
      typeof event.metadata?.validDate === 'string')
  ) {
    return '対象';
  }
  const occurred = new Set([
    'quake',
    'eew',
    'userquake',
    'tsunami',
    'volcano',
    'power-outage',
    'telecom-outage',
    'global-alert',
  ]);
  return occurred.has(event.kind) ? '発生' : '発表';
}

/**
 * ------------------------------------------------------------------
 * 終了状態の読者向け文。種別ごとに「何が終わったか」を述べる。
 * 本文が継続中の内容のまま残っている場合の置き換えに使う。
 * ------------------------------------------------------------------
 */
export function closedSentenceOf(event: EventCardInput): string {
  const region = summarizeRegion(event.region);
  switch (event.kind) {
    case 'power-outage':
      return region
        ? `${region}の停電は復旧しました。`
        : '停電は復旧しました。';
    case 'telecom-outage':
      return '通信障害は復旧しました。';
    case 'evacuation':
      return '避難情報は解除されました。自治体の発表を確認してください。';
    case 'road-closure':
      return '道路規制は解除されました。';
    case 'warning':
    case 'marine-warning':
      return '警報・注意報は解除されました。';
    case 'tsunami':
      return '津波警報・注意報は解除されました。';
    case 'eew':
      return event.metadata?.isCancel === true
        ? '緊急地震速報は取り消されました。'
        : '緊急地震速報の発表は終了しました。';
    default:
      return event.status === 'expired'
        ? 'この情報の掲載は終了しました。最新情報は公式発表で確認してください。'
        : 'この情報は解除されました。最新情報は公式発表で確認してください。';
  }
}

/**
 * --------------------------------------------------------------
 * 複数地域リストは名前途中で切り捨てず要約する：
 * 「東京都多摩西部・埼玉県秩父地方・…」は壊れたテキストに読め、
 * 「東京都多摩西部ほか4地域」は完全で正直である。
 * --------------------------------------------------------------
 */
export function summarizeRegion(
  region: string | null | undefined,
): string | null {
  const clean = cleanText(region);
  if (!clean) return null;
  const parts = clean
    .split(/[・、,]/)
    .map(x => x.trim())
    .filter(Boolean);
  if (parts.length <= 2) return clean;
  return `${parts[0]}ほか${parts.length - 1}地域`;
}

/**
 * ------------------
 * 有限な数値だけを通す入口。NaN・Infinity・非数値はnull。
 * ------------------
 */
export function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/**
 * ------------------------------------------------------------------
 * 数値の妥当性範囲。上流データが有限でも馬鹿げた値
 * （M999.9、深さ9999km、警戒レベル99、津波999m、停電9990億戸）を
 * 警報として表示しない。範囲外は「値なし」として省略する。
 * ------------------------------------------------------------------
 */
export function magnitudeOf(value: unknown): number | null {
  const v = finiteNumber(value);
  return v !== null && v >= -2 && v <= 10.5 ? v : null;
}

/**
 * ------------------
 * 震源の深さ（km）。0〜1000の範囲外は表示しない。
 * ------------------
 */
export function depthKmOf(value: unknown): number | null {
  const v = finiteNumber(value);
  return v !== null && v >= 0 && v <= 1000 ? v : null;
}

/**
 * ------------------
 * 警戒レベル・噴火警戒レベルは1〜5の整数。
 * ------------------
 */
export function levelOf(value: unknown): number | null {
  const v = finiteNumber(value);
  return v !== null && Number.isInteger(v) && v >= 1 && v <= 5 ? v : null;
}

/**
 * ------------------
 * 世帯・戸数・人数（日本の総人口を超える値は誤り）。
 * ------------------
 */
export function countOf(value: unknown): number | null {
  const v = finiteNumber(value);
  return v !== null && v >= 0 && v <= 200_000_000 ? Math.round(v) : null;
}

/**
 * ------------------
 * 予想される津波の高さ（m）。0超50以下の範囲外は表示しない。
 * ------------------
 */
export function tsunamiHeightOf(value: unknown): number | null {
  const v = finiteNumber(value);
  return v !== null && v > 0 && v <= 50 ? v : null;
}

/**
 * ------------------
 * 改正メルカリ震度（MMI）。0〜12の範囲外は表示しない。
 * ------------------
 */
export function mmiOf(value: unknown): number | null {
  const v = finiteNumber(value);
  return v !== null && v >= 0 && v <= 12 ? v : null;
}

/**
 * ---------------------------------------------------------------
 * 種別+地域+タイトルから事実を捏造せず導出する短い見出し。
 * 種別チップと主要指標パネルが既に現象とどれくらいを担うため、
 * 見出しはどこで（または使える地域がなければ現象名）だけを
 * 担えばよい。規則のない種別では整形済みタイトルにフォールバック。
 * ---------------------------------------------------------------
 */
export function headlineOf(event: EventCardInput): string {
  const rawTitle = cleanText(event.title) || '（無題）';
  // ------------------
  // 末尾の範囲括弧（対象範囲は…）は詳細であり見出しではない。
  // 残すと実際の見出しが「…」切り捨てに押し込まれた。
  // ------------------
  const title =
    rawTitle
      .replace(/^火山名[　\s]+/, '')
      .replace(/[（(][^）)]{12,}[）)]\s*$/, '')
      .trim() || rawTitle;
  const region = summarizeRegion(event.region);
  // ------------------
  // 終了状態では、現象名だけの見出し（停電中の事業者名など）を
  // 復旧・解除の見出しへ置き換える。地域は副題が担う。
  // ------------------
  if (isClosedCardEvent(event)) {
    switch (event.kind) {
      case 'power-outage':
        return '停電復旧';
      case 'telecom-outage':
        return '通信復旧';
      case 'evacuation':
        return '避難解除';
      case 'road-closure':
        return '規制解除';
      case 'warning':
        return '警報・注意報解除';
      case 'marine-warning':
        return '海上警報解除';
      case 'tsunami':
        if (/解除/.test(title)) return title;
        return '津波解除';
      default:
        break;
    }
  }
  switch (event.kind) {
    case 'quake':
    case 'eew':
    case 'volcano':
      if (region) return region;
      break;
    case 'tsunami':
      if (title.includes('大津波警報')) return '大津波警報';
      if (title.includes('津波警報')) return '津波警報';
      if (title.includes('津波注意報')) return '津波注意報';
      if (region) return region;
      break;
    case 'evacuation': {
      const m = title.match(
        /^(緊急安全確保|避難指示|避難勧告|高齢者等避難|避難準備)/,
      );
      if (m) return m[1]!;
      if (region) return region;
      break;
    }
    default:
      break;
  }
  // ------------------
  // 汎用整形：チップとパネルが既に言っている先頭の種別ラベル/
  // 括弧を落とす。例：
  // 「緊急地震速報（警報）宮城県沖で強い揺れ」→「宮城県沖で強い揺れ」。
  // ------------------
  let cleaned = title
    .replace(/^(停電情報|避難情報|津波情報|地震情報|道路規制)\s*/, '')
    .replace(/(府県週間天気予報|府県天気予報|週間天気予報)$/, '')
    .replace(
      /\s*(全面通行止|通行止め|通行止|片側交互通行|車線規制|速度規制)([（(][^）)]*[）)])?\s*$/,
      '',
    )
    .replace(/\s*約?[\d,]+(軒|戸)$/, '')
    .replace(/^緊急地震速報[（(][^）)]*[）)]\s*/, '')
    .replace(/[（(]警戒レベル\d+[）)]\s*/g, '')
    .trim();
  if (region && cleaned.endsWith(region) && cleaned.length > region.length) {
    cleaned = cleaned.slice(0, -region.length).trim();
  }
  // ------------------
  // タイトル＝現象+地域リスト、パネル＝地域要約：地域を2回言わず
  // （その過程で切り捨てず）済むよう、見出しには現象だけを残す。
  // ------------------
  const firstArea = cleanText(event.region)
    .split(/[・、,]/)[0]
    ?.trim();
  if (firstArea && cleaned.includes(firstArea)) {
    const prefix = cleaned.slice(0, cleaned.indexOf(firstArea)).trim();
    if (prefix.length >= 3) cleaned = prefix;
  }
  // ------------------
  // 地域名で切ると開き括弧がぶら下がる場合がある。
  // 例：「地震解説情報（石川県能登地方）」→「地震解説情報（」。
  // ------------------
  cleaned = cleaned.replace(/[（(]\s*$/, '').trim();
  if (!cleaned) cleaned = title;
  return cleaned;
}

/**
 * ---------------------------------------------------------------
 * 副題：見出しにまだ含まれていない地域と、避難については範囲
 * （対象世帯数など）を担うタイトル残部。追加するものが
 * なければnullを返す。
 * ---------------------------------------------------------------
 */
export function subtitleOf(
  event: EventCardInput,
  headline: string,
): string | null {
  const region = summarizeRegion(event.region);
  const parts: string[] = [];
  const firstArea = cleanText(event.region)
    .split(/[・、,]/)[0]
    ?.trim();
  if (
    region &&
    !headline.includes(region) &&
    !(firstArea && headline.includes(firstArea))
  )
    parts.push(region);
  if (event.kind === 'evacuation' && !isClosedCardEvent(event)) {
    const counts = event.title.match(/対象は?[\d,]+世帯[^、。]*/);
    if (counts && !headline.includes(counts[0])) parts.push(counts[0]);
    else {
      const households = countOf(event.metadata?.totalHouseholds);
      const people = countOf(event.metadata?.totalPeople);
      if (households !== null) {
        parts.push(
          `対象 ${households.toLocaleString('ja-JP')}世帯` +
            (people !== null ? `・${people.toLocaleString('ja-JP')}人` : ''),
        );
      }
    }
  }
  return parts.length ? parts.join('　') : null;
}

/**
 * ------------------
 * カードの主要指標パネル1件分（ラベル・値・塗り色）。
 * ------------------
 */
export interface PrimaryMetric {
  label: string;
  value: string;
  /**
   * ------------------
   * パネル塗り色。
   * ------------------
   */
  color: string;
}

/**
 * -----------------------------------------------------------------
 * 種別ごとに読者が最初に見るべき1つの数値。イベントに存在する
 * 値（または津波の高さについては本文に逐語で述べられた値）のみを
 * 使う — ここで推定はしない。
 * -----------------------------------------------------------------
 */
export function primaryMetricOf(event: EventCardInput): PrimaryMetric | null {
  const m = event.metadata ?? {};
  // ------------------
  // 終了状態の主指標は、継続中の数値（停電戸数・警戒レベル・
  // 発表中）ではなく、復旧・解除そのものを示す。地震の震度・
  // 規模は過去の事実として残してよいため対象外。
  // ------------------
  if (isClosedCardEvent(event)) {
    const green = '#27ae60';
    switch (event.kind) {
      case 'power-outage':
        return {label: '停電戸数', value: '0戸', color: green};
      case 'telecom-outage':
        return {label: '通信状態', value: '復旧済み', color: green};
      case 'evacuation':
        return {label: '避難情報', value: '解除', color: green};
      case 'road-closure':
        return {label: '規制内容', value: '解除', color: green};
      case 'warning':
      case 'marine-warning':
        return {label: '状態', value: '解除済み', color: green};
      case 'tsunami':
        return {label: '津波', value: '解除', color: green};
      case 'eew':
        return {
          label: '緊急地震速報',
          value: m.isCancel === true ? '取消' : '終了',
          color: green,
        };
      case 'flood':
      case 'sediment':
      case 'hazard-risk':
      case 'lightning':
      case 'river':
      case 'dam':
      case 'heat':
      case 'tornado':
      case 'record-rain':
      case 'linear-rain':
      case 'volcano':
      case 'traffic-anomaly':
        return {label: '状態', value: '解除', color: green};
      default:
        break;
    }
  }
  const intensity = maxIntensityOf(event);
  if (
    intensity &&
    (event.kind === 'quake' ||
      event.kind === 'eew' ||
      event.kind === 'userquake')
  ) {
    return {
      label: event.kind === 'eew' ? '予想最大震度' : '最大震度',
      value: INTENSITY_LABELS[intensity]!,
      color: INTENSITY_COLORS[intensity]!,
    };
  }
  if (event.kind === 'tsunami') {
    const fromMeta =
      tsunamiHeightOf(m.tsunamiHeightM) ??
      tsunamiHeightOf(m.expectedHeightM) ??
      tsunamiHeightOf(m.heightM);
    const fromBody = event.body?.match(/津波の高さは\s*(\d+(?:\.\d+)?)\s*m/);
    const height =
      fromMeta ?? (fromBody ? tsunamiHeightOf(Number(fromBody[1])) : null);
    if (height !== null) {
      return {
        label: '予想される津波の高さ',
        value: `${height}m`,
        color: severityColorOf(event.severity),
      };
    }
    // ------------------
    // 高さの記載なし：パネルは依然「で、どうなのか」に答えなければならない。
    // 津波カードのマグニチュードパネルは誤解を招く（津波の大きさに
    // 見える）。代わりに注意報の状態を述べる。
    // ------------------
    const text = `${event.title} ${event.body ?? ''}`;
    if (
      /津波の心配はありません|津波の影響はありません|津波注意報.*解除/.test(
        text,
      )
    ) {
      return {label: '津波', value: '心配なし', color: '#27ae60'};
    }
    const adv = text.match(/(大津波警報|津波警報|津波注意報)/);
    if (adv) {
      return {
        label: '発表中',
        value: adv[1]!,
        color: severityColorOf(event.severity),
      };
    }
  }
  const level = levelOf(m.level) ?? levelOf(m.maxLevel);
  if (
    level !== null &&
    (event.kind === 'evacuation' ||
      event.kind === 'hazard-risk' ||
      event.kind === 'flood' ||
      event.kind === 'sediment' ||
      event.kind === 'lightning' ||
      event.kind === 'volcano')
  ) {
    return {
      label:
        event.kind === 'volcano'
          ? '噴火警戒レベル'
          : event.kind === 'lightning'
            ? '雷活動度'
            : '警戒レベル',
      value: String(level),
      color: severityColorOf(event.severity),
    };
  }
  const households =
    countOf(m.households) ??
    countOf(m.outageHouseholds) ??
    countOf(m.affectedHouseholds);
  if (households !== null && event.kind === 'power-outage') {
    return {
      label: '停電戸数',
      value:
        m.lessThan === true
          ? `${households.toLocaleString('ja-JP')}戸未満`
          : `約${households.toLocaleString('ja-JP')}戸`,
      color: severityColorOf(event.severity),
    };
  }
  if (event.kind === 'road-closure') {
    const m = cleanText(event.title).match(
      /(全面通行止|通行止|片側交互通行|車線規制|速度規制)/,
    );
    if (m) {
      return {
        label: '規制内容',
        value: m[1]!,
        color: severityColorOf(event.severity),
      };
    }
  }
  const phenomena = Array.isArray(m.phenomena)
    ? m.phenomena
        .filter((x): x is string => typeof x === 'string')
        .map(x => cleanText(x, 40))
        .filter(Boolean)
        .slice(0, 20)
    : [];
  if (
    (event.kind === 'warning' || event.kind === 'marine-warning') &&
    phenomena.length
  ) {
    const top =
      phenomena.find(x => x.includes('特別警報')) ??
      phenomena.find(x => x.includes('警報')) ??
      phenomena[0]!;
    return {
      label:
        phenomena.length > 1
          ? `発表中（ほか${phenomena.length - 1}件）`
          : '発表中',
      value: top,
      color: severityColorOf(event.severity),
    };
  }
  if (event.kind === 'river') {
    const state = typeof m.state === 'string' ? cleanText(m.state, 40) : '';
    const levelM = finiteNumber(m.levelM);
    if (state) {
      return {
        label: levelM !== null ? `水位 ${levelM.toFixed(2)}m` : '河川水位',
        value: state.replace(/超過$/, ''),
        color: severityColorOf(event.severity),
      };
    }
  }
  if (event.kind === 'forecast' || event.kind === 'marine-forecast') {
    const weather = Array.isArray(m.weather)
      ? m.weather
          .filter((x): x is string => typeof x === 'string')
          .map(x => cleanText(x, 20))
          .filter(Boolean)
          .slice(0, 4)
      : [];
    if (weather.length) {
      return {
        label: '天気',
        value: weather.slice(0, 2).join(' → '),
        color: severityColorOf(event.severity),
      };
    }
  }
  if (event.kind === 'outlook' && phenomena.length) {
    return {
      label: '早期注意',
      value: phenomena[0]!,
      color: severityColorOf(event.severity),
    };
  }
  const magnitude = magnitudeOf(event.magnitude);
  if (magnitude !== null && (event.kind === 'quake' || event.kind === 'eew')) {
    const magType = magnitudeTypeOf(event.metadata);
    return {
      label: event.kind === 'eew' ? '地震の規模（予想）' : '地震の規模',
      value: `M${magnitude.toFixed(1)}${magType ? `（${magType}）` : ''}`,
      color: severityColorOf(event.severity),
    };
  }
  if (event.kind === 'eew') {
    // ------------------
    // 震度/マグニチュード推定がまだない（早期報告または要約DTO）：
    // パネルは依然「何が起きているか」に答える。
    // ------------------
    return {
      label: '緊急地震速報',
      value: m.isCancel === true ? '取消' : '発表中',
      color: severityColorOf(event.severity),
    };
  }
  return null;
}

/**
 * ------------------
 * 気象庁震度の短い説明（気象庁震度階級関連解説表、要約）。
 * ------------------
 */
const INTENSITY_DESCRIPTIONS: Record<string, string> = {
  '4': '震度4：ほとんどの人が揺れを感じ、電灯などが大きく揺れます。',
  '5-': '震度5弱：大半の人が恐怖を覚え、ものにつかまりたくなります。',
  '5+': '震度5強：ものにつかまらないと歩くことが難しい揺れです。',
  '6-': '震度6弱：立っていることが困難な揺れです。',
  '6+': '震度6強：はわないと動くことができず、飛ばされることもあります。',
  '7': '震度7：耐震性の低い建物は、倒れるものが多くなります。',
};

/**
 * ------------------
 * 地震系種別の最大震度に対応する気象庁解説の要約。該当なしはnull。
 * ------------------
 */
export function intensityDescriptionOf(event: EventCardInput): string | null {
  if (
    event.kind !== 'quake' &&
    event.kind !== 'eew' &&
    event.kind !== 'userquake' &&
    event.kind !== 'quake-advisory'
  ) {
    return null;
  }
  const intensity = maxIntensityOf(event);
  return intensity ? (INTENSITY_DESCRIPTIONS[intensity] ?? null) : null;
}

/**
 * ------------------
 * 主要パネル脇に並べる二次的事実1件分（ラベル・値）。
 * ------------------
 */
export interface FactChip {
  label: string;
  value: string;
}

/**
 * ---------------------------------------------------------------
 * 見出し、副題、ヘッダー時刻、主要パネルが既に言っているものを
 * 除く、優先順の二次的事実。
 * ---------------------------------------------------------------
 */
export function factChips(
  event: EventCardInput,
  headline: string,
  subtitle: string | null,
  primary: PrimaryMetric | null,
  hasMap: boolean,
): FactChip[] {
  const chips: FactChip[] = [];
  const m = event.metadata ?? {};
  const region = summarizeRegion(event.region);
  if (
    region &&
    !headline.includes(region) &&
    !(subtitle ?? '').includes(region) &&
    primary?.label !== '対象地域'
  ) {
    chips.push({
      label:
        event.kind === 'quake' || event.kind === 'eew'
          ? '震源地'
          : event.kind === 'evacuation'
            ? '対象地域'
            : '地域',
      value: region,
    });
  }
  // ------------------
  // 地震の事実は地震系カードにのみ属する。例えば台風イベントに
  // 紛れ込んだマグニチュード/深さ/震度（不正な上流データ）が
  // 最大震度/M/深さチップとして表面化してはならない。
  // ------------------
  const quakeFamily =
    event.kind === 'quake' ||
    event.kind === 'eew' ||
    event.kind === 'tsunami' ||
    event.kind === 'quake-advisory' ||
    event.kind === 'userquake';
  const intensity = maxIntensityOf(event);
  if (
    quakeFamily &&
    intensity &&
    primary?.label !== '最大震度' &&
    primary?.label !== '予想最大震度'
  ) {
    chips.push({
      label: event.kind === 'eew' ? '予想最大震度' : '最大震度',
      value: INTENSITY_LABELS[intensity]!,
    });
  }
  const magnitude = magnitudeOf(event.magnitude);
  if (quakeFamily && magnitude !== null && !primary?.value.startsWith('M')) {
    const magType = magnitudeTypeOf(event.metadata);
    chips.push({
      label:
        event.kind === 'eew'
          ? '規模（予想）'
          : event.kind === 'tsunami'
            ? '地震の規模'
            : '規模',
      value: `M${magnitude.toFixed(1)}${magType ? `（${magType}）` : ''}`,
    });
  }
  const depthKm = depthKmOf(event.depthKm);
  if (quakeFamily && depthKm !== null) {
    chips.push({label: '深さ', value: `約${Math.round(depthKm)}km`});
  }
  // ------------------
  // MMIは気象庁震度とは異なる尺度。決して換算しない。
  // ------------------
  const mmi = mmiOf(m.mmi);
  if (mmi !== null && !intensity) {
    chips.push({label: '揺れ（MMI）', value: mmi.toFixed(1)});
  }
  const level = levelOf(m.level);
  if (
    !isClosedCardEvent(event) &&
    level !== null &&
    primary?.label !== '警戒レベル' &&
    primary?.label !== '噴火警戒レベル' &&
    (event.kind === 'evacuation' ||
      event.kind === 'hazard-risk' ||
      event.kind === 'flood' ||
      event.kind === 'sediment' ||
      event.kind === 'lightning' ||
      event.kind === 'volcano')
  ) {
    chips.push({label: '警戒レベル', value: String(level)});
  }
  const cause = typeof m.cause === 'string' ? cleanText(m.cause, 40) : '';
  if (cause && event.kind === 'road-closure' && !headline.includes(cause)) {
    chips.push({label: '原因', value: cause});
  }
  const restoration =
    typeof m.restorationEstimate === 'string'
      ? cleanText(m.restorationEstimate, 40)
      : '';
  if (
    restoration &&
    event.kind === 'power-outage' &&
    !isClosedCardEvent(event)
  ) {
    chips.push({label: '復旧見込み', value: restoration});
  }
  const lat = finiteNumber(event.latitude);
  const lon = finiteNumber(event.longitude);
  if (
    !hasMap &&
    lat !== null &&
    lon !== null &&
    Math.abs(lat) <= 90 &&
    Math.abs(lon) <= 180
  ) {
    // ------------------
    // 南半球・西半球を北緯・東経と誤表示しない。
    // ------------------
    chips.push({
      label: '位置',
      value:
        `${lat >= 0 ? '北緯' : '南緯'}${Math.abs(lat).toFixed(1)}度 ` +
        `${lon >= 0 ? '東経' : '西経'}${Math.abs(lon).toFixed(1)}度`,
    });
  }
  return chips.slice(0, 4);
}

const ACTION_KEYWORDS = [
  '避難',
  '高台',
  '身の安全',
  '注意してください',
  '待ってください',
  '移動し',
  '近づかない',
  '離れて',
  '警戒してください',
];
const OUTLOOK_KEYWORDS = [
  '津波の心配はありません',
  '津波の影響はありません',
  '繰り返し',
  '今後',
  '見込み',
  '予想されます',
  '危険度が高まっています',
];

/**
 * ---------------------------------------------------------------
 * 補足文：見出し/パネル/チップを超えて情報を追加する本文文のみ
 * （行動指針と見通し）。震源地・深さ・規模・震度を言い直す文は
 * 落とす。完全な文のみ — カードが文を「…」で終えることは決してない。
 * ---------------------------------------------------------------
 */
export function supplementSentences(event: EventCardInput): string[] {
  // ------------------
  // 終了状態では、本文が継続中の内容のまま残っていても補足に
  // 出さない。本文自体が復旧・解除を述べている場合だけそれを使い、
  // それ以外は状態文へ置き換える。
  // ------------------
  if (isClosedCardEvent(event)) {
    const body = cleanText(event.body);
    const closed = body
      .split(/(?<=。)/)
      .map(s => s.trim())
      .filter(s =>
        /(復旧しました|解除されました|終了しました|取り消されました)/.test(s),
      );
    return closed.length ? closed.slice(0, 2) : [closedSentenceOf(event)];
  }
  const change = changeNoteOf(event);
  if (!event.body) return change ? [change.sentence] : [];
  // ------------------
  // 長大な本文で文分割・採点が膨らまないよう頭打ちにする。
  // ------------------
  const raw = stripPictographs(capCodePoints(event.body, 20000)).trim();
  if (!raw) return [];
  // ------------------
  // 行構造の本文（"注記: ..."）はまず行ごとに分割しラベルを剥がす。
  // 末尾の事実文が先行するラベル行に統合され（一緒に落とされ）
  // ないようにするため。
  // ------------------
  const sentences = raw
    .split(/\n+/)
    .flatMap(line =>
      line
        .replace(/\s+/g, ' ')
        .trim()
        .replace(/^[^:：]{1,12}[:：]\s*/, '')
        .split(/(?<=。)/),
    )
    .map(s => s.trim())
    .filter(s => s.length > 1);
  const scored = sentences
    .filter(sentence => !/[A-Za-z_][\w-]*=/.test(sentence))
    // ------------------
    // "key:"接頭辞を剥がした後に残るラベル-値断片（日付、裸の
    // マグニチュード、種別名）を落とす。ヘッダーの言い直しである。
    // ------------------
    .filter(
      sentence =>
        /[ぁ-んァ-ヶ一-龠]/.test(sentence) &&
        !/^\d{4}-\d{2}-\d{2}/.test(sentence) &&
        sentence.length >= 6,
    )
    .map((sentence, index) => {
      // ------------------
      // 事実文（数値、レベル、観測状態）は行動指針より優先：指針は
      // 汎用的にも提供されるが、落とした事実
      // （「放流により下流の水位が上昇します」）は失われる。
      // ------------------
      const isAction = ACTION_KEYWORDS.some(k => sentence.includes(k));
      const isFact =
        /[0-9０-９]/.test(sentence) ||
        /(上昇|下降|発生|観測|発表され|超過|到達|接近|上陸|噴火|氾濫|決壊|停電|規制|解除|継続)/.test(
          sentence,
        );
      let score = 1;
      if (isFact && !isAction) score += 4;
      if (isAction) score += 3;
      if (OUTLOOK_KEYWORDS.some(k => sentence.includes(k))) score += 2;
      // ------------------
      // カード上に既にある事実の言い直し。
      // ------------------
      if (
        /震源は|震源地は|深さは|規模はM|マグニチュード/.test(sentence) &&
        !ACTION_KEYWORDS.some(k => sentence.includes(k))
      )
        score -= 5;
      if (event.region && sentence.startsWith(`震源は${event.region}`))
        score -= 5;
      return {sentence, index, score};
    });
  // ------------------
  // 優先順：ボックスに全て収まらない場合、行動指針が背景の
  // 見通し文に勝つ。
  // ------------------
  // ------------------
  // 長文は無言で落とさず、節境界で分割して候補に残す。
  // ------------------
  const expanded = scored.flatMap(s =>
    s.sentence.length <= 200
      ? [s]
      : s.sentence
          .split(/(?<=、)/)
          .reduce<string[]>((acc, clause) => {
            const last = acc[acc.length - 1];
            if (last && last.length + clause.length <= 160) {
              acc[acc.length - 1] = last + clause;
            } else if (clause.length <= 200) {
              acc.push(clause);
            }
            return acc;
          }, [])
          .map((part, i) => ({
            sentence: part.endsWith('。')
              ? part
              : `${part.replace(/、$/, '')}。`,
            index: s.index + i / 100,
            score: s.score,
          })),
  );
  const picked = expanded
    .filter(s => s.score > 0 && s.sentence.length <= 200)
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .slice(0, 3);
  // ------------------
  // 出典順に表示：スコアは包含を決め、読み順は決めない
  // （行動が原因より先だと脈絡なく読めた）。
  // ------------------
  const result = picked.sort((a, b) => a.index - b.index).map(s => s.sentence);
  // ------------------
  // 差分文は先頭に置き、重複は除く。
  // ------------------
  if (change && !result.some(s => s.includes(change.sentence.slice(0, 10)))) {
    result.unshift(change.sentence);
  }
  return result.slice(0, 4);
}

/**
 * ----------------------------------------------------------------
 * 種別ごとの標準行動指針。本文に独自の行動/見通し文がない場合のみ
 * 表示。これらは汎用安全促し（および公式警戒レベルの意味）であり、
 * 決してイベント事実ではない：出典が提供しない到達時刻、復旧見込み、
 * 期間を捏造しない。
 * ----------------------------------------------------------------
 */
export function guidanceSentences(event: EventCardInput): string[] {
  if (isClosedCardEvent(event)) return [closedSentenceOf(event)];
  const level = levelOf(event.metadata?.level);
  switch (event.kind) {
    case 'eew':
      return ['強い揺れに備え、身の安全を確保してください。'];
    case 'tsunami': {
      const text = `${event.title} ${event.body ?? ''}`;
      if (
        /津波の心配はありません|津波の影響はありません|津波の危険はありません|津波警報・注意報は発表されていません/.test(
          text,
        )
      ) {
        return ['津波の心配はありません。'];
      }
      return ['海岸や河口付近から離れ、高い場所へ避難してください。'];
    }
    case 'evacuation':
      if (level !== null && level >= 5) {
        return ['直ちに身の安全を確保し、命を守る行動をとってください。'];
      }
      if (level === 4) return ['危険な場所から全員避難してください。'];
      if (level === 3) {
        return ['高齢者など避難に時間のかかる人は避難してください。'];
      }
      return ['自治体の発表を確認し、避難の準備をしてください。'];
    case 'power-outage':
      return ['復旧の見込みは、電力会社の発表を確認してください。'];
    case 'road-closure':
      return ['規制期間と迂回路は道路情報で確認してください。'];
    case 'quake':
      return ['今後の揺れと公式発表に注意してください。'];
    default:
      return ['最新情報は公式発表で確認してください。'];
  }
}

/**
 * -----------------------------------------------------------------
 * 完全な補足文を`maxLines`折り返し行に収める。収まらない文は
 * 丸ごと落とす。ボックスより長い単一文は節境界（、）で切り、
 * カードにぶら下がった「…」を決して表示しない。
 * -----------------------------------------------------------------
 */
export function fitSupplement(
  sentences: string[],
  maxEm: number,
  maxLines: number,
): string[] {
  if (maxLines <= 0) return [];
  const lines: string[] = [];
  let dropped = false;
  for (const sentence of sentences) {
    const wrapped = wrapText(sentence, maxEm, maxLines);
    const fitsWhole = !wrapped.some(l => l.endsWith('…'));
    if (fitsWhole && lines.length + wrapped.length <= maxLines) {
      lines.push(...wrapped);
      continue;
    }
    if (lines.length === 0 && !fitsWhole) {
      // ------------------
      // 長すぎる1文：収まる先行節を残す。
      // ------------------
      const clauses = sentence.split(/(?<=、)/);
      let kept = '';
      for (const clause of clauses) {
        const trial = kept + clause;
        if (wrapText(trial, maxEm, maxLines).some(l => l.endsWith('…'))) break;
        kept = trial;
      }
      if (kept) {
        lines.push(...wrapText(kept.replace(/、$/, '。'), maxEm, maxLines));
        dropped = true;
      } else {
        dropped = true;
      }
    }
    // ------------------
    // そうでなければこの文を丸ごと落とし、後の短い文を試す。
    // ------------------
    else if (!fitsWhole || lines.length + wrapped.length > maxLines) {
      dropped = true;
    }
  }
  // ------------------
  // 落とした文があることを無言にしない。収まる場合は注記行を足し、
  // 満杯の場合は最終行を注記へ置き換える。
  // ------------------
  if (dropped && lines.length) {
    const note = '（詳細は公式発表で確認してください）';
    if (lines.length < maxLines) lines.push(note);
    else if (!lines[lines.length - 1]!.includes('公式発表')) {
      lines[lines.length - 1] = note;
    }
  }
  return lines.slice(0, maxLines);
}
