import {reviewStatusOf, severityRank} from './types.ts';
import type {AtlasEvent, Kind, Severity} from './types.ts';

/**
 * -----------------------------------------------------------------
 * 経路横断のインシデント同一性: 複数経路が報告する同一の物理現象
 * （地震/EEW/津波）を複数イベントとして配信・表示してはならない。
 * 照合は意図的に保守的である — 重複が残るのは回復可能だが、別の
 * 地震を統合して消すのは回復不能 — ため、確認可能な全基準が一致し、
 * データ欠落は照合を広げず狭める:
 *
 *
 *
 * - 種別は決して跨がない（同一発生に対するEEWと後の地震報告は別
 *   プロダクトであり両方配信される）。
 * - 同一ソースの報告は決して統合しない（一機関の別報告はその機関の
 *   領分。電文バリアントの重複排除はアダプタにある）。
 * - 正確に共有されるイベントid（wolfx-ws/wolfx-http/dmdataを跨ぐ
 *   JMA EEW EventID）は、時刻の妥当性上限付きで即一致する。
 * - それ以外は発生/発表時刻、震央距離、マグニチュードの全てが
 *   近くなければならない。座標が無ければ近似照合は一切しない。
 *
 *
 * 種別ごとの閾値（時刻/距離/マグニチュード）:
 * - quake:   60s / 100km / 0.5 — 1つの地震に対する各機関の発生時刻は
 *   数秒・数十km以内で一致する。数分離れた余震や同規模の近隣地震は
 *   別々に残る。
 * - eew:     30s / 100km / 1.0 — EEW推定は続報や中継で動くが、
 *   発生推定は共有される。
 * - tsunami: 600s / 200km / 0.7 — occurredAtの意味が経路で異なる
 *   （発生時刻か発表時刻か）ため窓は広く、代わりに座標と
 *   マグニチュードを必須として補う。
 * 片方にマグニチュードが無い場合、時刻と距離は通常上限の半分
 * 以内でなければならない。
 * -----------------------------------------------------------------
 */
export const INCIDENT_KINDS: readonly Kind[] = Object.freeze([
  'quake',
  'eew',
  'tsunami',
]);

interface IncidentThresholds {
  timeSec: number;
  distanceKm: number;
  magnitudeDelta: number;
}

/* ------- 閾値は凍結する。利用側の変更で照合規則を変えさせない。 ----------- */
export const INCIDENT_THRESHOLDS: Readonly<
  Record<string, Readonly<IncidentThresholds>>
> = Object.freeze({
  quake: Object.freeze({timeSec: 60, distanceKm: 100, magnitudeDelta: 0.5}),
  eew: Object.freeze({timeSec: 30, distanceKm: 100, magnitudeDelta: 1.0}),
  tsunami: Object.freeze({timeSec: 600, distanceKm: 200, magnitudeDelta: 0.7}),
});

/**
 * ----------------------------------------------------------------
 * 経路ごとの表示代表優先度（小さいほど優先）: 国内公式中継が先、
 * 次に地域機関、次に世界機関。
 * 配信のプライマリは別（速度のため先着優先）。これは重複排除後の
 * 一覧が表示するメンバーを選ぶだけである。
 * ----------------------------------------------------------------
 */
const SOURCE_PRIORITY: Record<string, number> = {
  dmdss: 10,
  'jma-xml': 20,
  p2p: 30,
  'wolfx-ws': 40,
  'wolfx-http': 50,
  cwa: 60,
  usgs: 70,
  emsc: 80,
  // --------------------------------------------------------------
  // bmkgは既定で内部専用（再配布条件）のため公開経路より下位に置く:
  // 代表が内部専用のインシデントは公開面から完全に消えてしまうため
  // である。
  // --------------------------------------------------------------
  bmkg: 90,
  ptwc: 100,
};

/** ------- 表示代表の優先度（小さいほど優先）。未知の経路は最下位の500。 ----------- */
export function incidentSourcePriority(sourceId: string): number {
  return SOURCE_PRIORITY[sourceId] ?? 500;
}

/** ------- インシデント照合に使う報告の最小項目。時刻・座標は欠けてもよい。 ----------- */
export interface IncidentCandidate {
  sourceId: string;
  externalId: string | null;
  kind: Kind;
  magnitude: number | null;
  latitude: number | null;
  longitude: number | null;
  occurredAt: string | null;
  metadata: Record<string, unknown>;
}

/**
 * ----------------------------------------------------------------
 * 他経路も持つ上流イベントidを経路が公開している場合の共有id:
 * JMA EEW EventID（wolfxのexternalId、dmdataメタデータの
 * head.eventId）。経路ローカルなidは共有されず、ここに列挙しては
 * ならない。
 * ----------------------------------------------------------------
 */
export function sharedEventIds(c: IncidentCandidate): string[] {
  /* ------------------
     共有idはEEWのJMA EventIDだけである。他種別や他経路の
     metadata.eventId（経路ローカルなid）を共有idとして扱うと、
     無関係な報告同士を統合してしまうため対象を限定する。
     ------------------ */
  if (c.kind !== 'eew') return [];
  const ids: string[] = [];
  if (
    (c.sourceId === 'wolfx-ws' || c.sourceId === 'wolfx-http') &&
    c.externalId?.trim() &&
    c.externalId !== 'wolfx-eew'
  ) {
    ids.push(`jma-eew:${c.externalId.trim()}`);
  }
  const metaEventId = c.metadata?.eventId;
  if (
    c.sourceId === 'dmdss' &&
    typeof metaEventId === 'string' &&
    metaEventId.trim()
  ) {
    ids.push(`jma-eew:${metaEventId.trim()}`);
  }
  return ids;
}

/* ------- 有限かつ地球上の範囲内にある座標だけを照合に使う。 ----------- */
function validCoord(lat: number | null, lon: number | null): boolean {
  return (
    lat !== null &&
    lon !== null &&
    Number.isFinite(lat) &&
    Number.isFinite(lon) &&
    Math.abs(lat) <= 90 &&
    Math.abs(lon) <= 180
  );
}

function validMagnitude(mag: number | null): mag is number {
  return mag !== null && Number.isFinite(mag);
}

function distanceKm(
  aLat: number,
  aLon: number,
  bLat: number,
  bLon: number,
): number {
  const rad = Math.PI / 180;
  const dLat = (bLat - aLat) * rad;
  const dLon = (bLon - aLon) * rad;
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(aLat * rad) * Math.cos(bLat * rad) * Math.sin(dLon / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** ------- matchIncident の判定結果。reason は機械可読な理由コード。 ----------- */
export interface IncidentMatch {
  matched: boolean;
  reason: string;
  /** ------- ソートキー: 正確なidが先、次に時刻が最も近いもの。小さいほど優先。 ----------- */
  score: number;
}

const NO_MATCH: IncidentMatch = {
  matched: false,
  reason: 'no-match',
  score: Infinity,
};

/** ------- 2つの報告が同一現象か判定する。純粋関数。 ----------- */
export function matchIncident(
  a: IncidentCandidate,
  b: IncidentCandidate,
): IncidentMatch {
  if (!INCIDENT_KINDS.includes(a.kind) || a.kind !== b.kind) return NO_MATCH;
  if (a.sourceId === b.sourceId) return NO_MATCH;
  const aTime = a.occurredAt ? Date.parse(a.occurredAt) : NaN;
  const bTime = b.occurredAt ? Date.parse(b.occurredAt) : NaN;
  const timeDeltaSec =
    Number.isFinite(aTime) && Number.isFinite(bTime)
      ? Math.abs(aTime - bTime) / 1000
      : null;

  const bIds = new Set(sharedEventIds(b));
  if (sharedEventIds(a).some(id => bIds.has(id))) {
    // ---------------------------------------------------------
    // 同一の上流イベントid: 時刻が大きく離れていない限り一致する
    // （id再利用/解析事故の場合は、同じラベルを付けた別現象である）。
    //
    // ---------------------------------------------------------
    if (timeDeltaSec !== null && timeDeltaSec > 3600) return NO_MATCH;
    return {matched: true, reason: 'shared-event-id', score: 0};
  }

  const t = INCIDENT_THRESHOLDS[a.kind]!;
  if (timeDeltaSec === null || timeDeltaSec > t.timeSec) return NO_MATCH;
  /* ------------------
     座標なし/NaN/範囲外: 決して推測しない。NaNは比較が全て
     false になるため、明示的に弾かないと素通りで一致してしまう。
     ------------------ */
  if (
    !validCoord(a.latitude, a.longitude) ||
    !validCoord(b.latitude, b.longitude)
  ) {
    return NO_MATCH;
  }
  const dist = distanceKm(a.latitude!, a.longitude!, b.latitude!, b.longitude!);
  if (!Number.isFinite(dist)) return NO_MATCH;
  if (validMagnitude(a.magnitude) && validMagnitude(b.magnitude)) {
    if (dist > t.distanceKm) return NO_MATCH;
    if (Math.abs(a.magnitude - b.magnitude) > t.magnitudeDelta) return NO_MATCH;
  } else {
    // ------- 片方のマグニチュード不明: 時刻/場所のはるかに厳しい一致を要求する。 -----------
    if (timeDeltaSec > t.timeSec / 2 || dist > t.distanceKm / 2)
      return NO_MATCH;
  }
  return {
    matched: true,
    reason: `approx time=${Math.round(timeDeltaSec)}s dist=${Math.round(dist)}km`,
    score: 1 + timeDeltaSec,
  };
}

/**
 * ------------------------------------------------------------------
 * 非プライマリメンバーの遷移が、インシデント重複排除にもかかわらず
 * 配信するほど実質的か: プライマリを超えて深刻度を上げる、値を
 * 確定させる（プライマリが速報/不明な所で精査/最終）、または
 * プライマリが閉じていないEEWを閉じる（最終/取消）場合。通常の
 * 重複続報は抑制されたままである。
 * ------------------------------------------------------------------
 */
export function isMaterialIncidentUpdate(
  member: Pick<AtlasEvent, 'kind' | 'severity' | 'metadata'>,
  primary: Pick<AtlasEvent, 'severity' | 'metadata'>,
): boolean {
  if (
    severityRank(member.severity as Severity) >
    severityRank(primary.severity as Severity)
  ) {
    return true;
  }
  const memberReview = reviewStatusOf(member.metadata);
  const primaryReview = reviewStatusOf(primary.metadata);
  if (
    (memberReview === 'reviewed' || memberReview === 'final') &&
    primaryReview !== 'reviewed' &&
    primaryReview !== 'final'
  ) {
    return true;
  }
  // ------- 震度点・最大震度・津波区分を新たに持つ続報は実質的更新。 -----------
  const hasPoints = (m: Record<string, unknown>) =>
    Array.isArray(m.intensityPoints) && m.intensityPoints.length > 0;
  if (
    member.kind === 'quake' &&
    hasPoints(member.metadata) &&
    !hasPoints(primary.metadata)
  ) {
    return true;
  }
  const hasScale = (m: Record<string, unknown>) =>
    (typeof m.maxScale === 'number' &&
      Number.isFinite(m.maxScale) &&
      m.maxScale > 0) ||
    (typeof m.maxIntensity === 'string' && m.maxIntensity !== '');
  if (
    member.kind === 'quake' &&
    hasScale(member.metadata) &&
    !hasScale(primary.metadata)
  ) {
    return true;
  }
  if (member.kind === 'eew') {
    const closes = (m: Record<string, unknown>) =>
      m.isFinal === true || m.isCancel === true;
    if (closes(member.metadata) && !closes(primary.metadata)) return true;
  }
  return false;
}
