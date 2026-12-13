import {gunzipSync} from 'node:zlib';
import type {EventInput, Kind} from '@atlas/core';
import {
  fetchBytesWithPolicy,
  num,
  parseJson,
  SourceFormatError,
  SourceHttpError,
  str,
} from './adapter.ts';
import type {FetchContext} from './adapter.ts';
import {
  capText,
  decodeHtmlEntities,
  depthOrNull,
  isoOrNull,
  latitudeOrNull,
  longitudeOrNull,
  magnitudeOrNull,
  obj,
} from './shared.ts';
import type {Obj} from './shared.ts';

/**
 * ------------------------------------------------------------------
 * dmdata.jp（dmdss）ソケット作成と電文変換。チケット URL と
 * API キーは記録・保存しない。
 * ------------------------------------------------------------------
 */

/* ------- dmdss (dmdata.jp) ----------- */

/**
 * ------------------------------------------------------------------
 * dmdata.jp API v2（Project DM-D.S.S）。公式リファレンスどおり。
 * - POST https://api.dmdata.jp/v2/socket でソケットを作成する。認証は
 *   API キーをユーザー名、空パスワードとする HTTP Basic（決して
 *   クエリパラメータにしない）。JSON body は classifications +
 *   appName を持つ。
 * - 応答の websocket.url は短命のチケット付き wss URL。決して
 *   記録・保存してはならない。
 * - サーバは type=start、次に type=ping（同じ pingId で type=pong と
 *   応答）と type=data 電文を送る。data メッセージは classification /
 *   head（type、author、time、eventId、serial、headline）/ body /
 *   format / compression / encoding を持つ。format=xml の body は
 *   JMA XML、compression=gzip の body は base64 エンコード gzip。
 * 認証情報の環境変数名は ATLAS_DMDSS_API_KEY
 * （classifications 上書き: ATLAS_DMDSS_CLASSIFICATIONS）。
 * ------------------------------------------------------------------
 */
export const DMDSS_CREDENTIAL_KEY = 'ATLAS_DMDSS_API_KEY';
/** ------- dmdata 分類上書きを読む環境変数名。 ----------- */
export const DMDSS_CLASSIFICATIONS_KEY = 'ATLAS_DMDSS_CLASSIFICATIONS';
/** ------- dmdata API の基底URL。ソケット作成先の決定に使う。 ----------- */
export const DMDSS_API_BASE = 'https://api.dmdata.jp/v2';
/** ------- 既定で購読する dmdata 分類（地震電文と緊急地震速報）。 ----------- */
export const DMDSS_DEFAULT_CLASSIFICATIONS: readonly string[] = Object.freeze([
  'telegram.earthquake',
  'eew.forecast',
]);
const DMDSS_APP_NAME = 'ATLAS';

/** ------- classifications 上書き環境変数値を解析する。空は既定集合を意味する。 ----------- */
export function parseDmdssClassifications(
  raw: string | null | undefined,
): string[] {
  const items = [
    ...new Set(
      (raw ?? '')
        .split(',')
        .map(s => s.trim())
        .filter(s => /^[a-z0-9_.-]{1,64}$/.test(s)),
    ),
  ].slice(0, 20);
  return items.length ? items : [...DMDSS_DEFAULT_CLASSIFICATIONS];
}

/** ------- ソケット作成要求を組み立てる。不正な分類は落とし最大20件に絞る。 ----------- */
export function buildDmdssSocketRequest(
  classifications: readonly string[] = DMDSS_DEFAULT_CLASSIFICATIONS,
): {classifications: string[]; appName: string} {
  const items = [
    ...new Set(classifications.filter(s => /^[a-z0-9_.-]{1,64}$/.test(s))),
  ].slice(0, 20);
  return {
    classifications: items.length ? items : [...DMDSS_DEFAULT_CLASSIFICATIONS],
    appName: DMDSS_APP_NAME,
  };
}

/** ------- dmdata ソケット作成の任意指定。APIキーはヘッダでのみ送る。 ----------- */
export interface DmdssSocketOptions {
  apiKey: string;
  classifications?: readonly string[];
  fetchFn?: typeof fetch;
  userAgent?: string;
  apiBase?: string;
  timeoutMs?: number;
}

/**
 * ------------------------------------------------------------------
 * dmdata ソケットを作成し、チケット付き WebSocket URL を返す。
 * API キーは Basic Authorization ヘッダでのみ送る。エラー
 * メッセージにキー、応答 body、チケット URL を決して含めない。
 * ------------------------------------------------------------------
 */
export async function requestDmdssSocketUrl(
  opts: DmdssSocketOptions,
): Promise<string> {
  const credential = Buffer.from(`${opts.apiKey}:`, 'utf8').toString('base64');
  const ctx: FetchContext = {
    fetchFn: opts.fetchFn ?? fetch,
    now: new Date(),
    credentials: {},
    userAgent: opts.userAgent ?? 'ATLAS/2.0 (disaster information aggregator)',
  };
  // ---------------------------------------------------------------
  // 共通取得ポリシーを通し、Authorization がクロスオリジン
  // リダイレクトで漏れないようにする。応答サイズにも上限を設ける。
  // ---------------------------------------------------------------
  let data: Uint8Array;
  try {
    const fetched = await fetchBytesWithPolicy(
      ctx,
      `${opts.apiBase ?? DMDSS_API_BASE}/socket`,
      {
        Authorization: `Basic ${credential}`,
        'Content-Type': 'application/json',
      },
      {
        method: 'POST',
        body: JSON.stringify(buildDmdssSocketRequest(opts.classifications)),
        timeoutMs: opts.timeoutMs ?? 20_000,
        maxBytes: 64 * 1024,
      },
    );
    data = fetched.data;
  } catch (err) {
    if (err instanceof SourceHttpError) {
      const wrapped = new Error(
        `dmdata のソケット作成要求が失敗しました（HTTP ${err.status}。APIキーと権限を確認してください）`,
      ) as Error & {status: number};
      wrapped.status = err.status;
      throw wrapped;
    }
    throw err;
  }
  let payload: Obj;
  try {
    payload = obj(JSON.parse(new TextDecoder().decode(data)));
  } catch {
    throw new SourceFormatError(
      'dmdata のソケット作成応答をJSONとして解釈できませんでした',
    );
  }
  if (payload.status !== 'ok') {
    throw new SourceFormatError(
      'dmdata がソケット作成要求を受け付けませんでした（APIキーの権限を確認してください）',
    );
  }
  const url = str(obj(payload.websocket).url);
  if (!url)
    throw new SourceFormatError(
      'dmdata のソケット作成応答に WebSocket URL がありません',
    );
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new SourceFormatError(
      'dmdata のソケット作成応答の WebSocket URL が不正です',
    );
  }
  if (parsed.protocol !== 'wss:') {
    throw new SourceFormatError(
      'dmdata のソケット作成応答の WebSocket URL が不正です',
    );
  }
  return url;
}

/** ------- data メッセージ body をテキストへ復元する（gzip+base64 / base64 対応）。 ----------- */
export function decodeDmdssBody(message: Obj): string {
  if (typeof message.body !== 'string') {
    throw new SourceFormatError(
      'dmdata のデータメッセージ本文がテキストではありません',
    );
  }
  const body = message.body;
  if (body.length > 8 * 1024 * 1024) {
    throw new SourceFormatError(
      'dmdata のデータメッセージ本文が大きすぎます（上限を超えたため破棄しました）',
    );
  }
  try {
    if (message.compression === 'gzip') {
      // ------- 展開後サイズに上限を設ける（展開爆弾対策）。 -----------
      return gunzipSync(Buffer.from(body, 'base64'), {
        maxOutputLength: 16 * 1024 * 1024,
      }).toString('utf8');
    }
    if (message.encoding === 'base64') {
      const decoded = Buffer.from(body, 'base64');
      if (decoded.length > 16 * 1024 * 1024) {
        throw new SourceFormatError(
          'dmdata のデータメッセージ本文が大きすぎます（上限を超えたため破棄しました）',
        );
      }
      return decoded.toString('utf8');
    }
  } catch (err) {
    if (err instanceof SourceFormatError) throw err;
    throw new SourceFormatError(
      'dmdata のデータメッセージ本文を復号できませんでした',
    );
  }
  return body;
}

function cleanXmlText(inner: string): string {
  const cdata = inner.match(/^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/);
  const text = cdata
    ? cdata[1]!.trim()
    : decodeHtmlEntities(inner.replace(/<[^>]+>/g, '')).trim();
  return capText(text, 2000);
}

function xmlFirstText(xml: string, tag: string): string | null {
  const m = xml.match(
    new RegExp(
      `<(?:[\\w.-]+:)?${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:[\\w.-]+:)?${tag}>`,
    ),
  );
  if (!m) return null;
  return cleanXmlText(m[1]!) || null;
}

function xmlAllTexts(xml: string, tag: string): string[] {
  const out: string[] = [];
  for (const m of [
    ...xml.matchAll(
      new RegExp(
        `<(?:[\\w.-]+:)?${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:[\\w.-]+:)?${tag}>`,
        'g',
      ),
    ),
  ].slice(0, 100)) {
    const text = cleanXmlText(m[1]!);
    if (text) out.push(text);
  }
  return out;
}

/** ------- 震度表記（1..7、5-、5+等）をP2P震度コードへ変換する。 ----------- */
const INTENSITY_CODE: Record<string, number> = {
  '1': 10,
  '2': 20,
  '3': 30,
  '4': 40,
  '5-': 45,
  '5弱': 45,
  '5+': 50,
  '5強': 50,
  '6-': 55,
  '6弱': 55,
  '6+': 60,
  '6強': 60,
  '7': 70,
};

/* ------- 観測点別震度1件。addrは末尾の「＊」を除いた正規化済み名称。 ----------- */
interface DmdssIntensityPoint {
  pref: string;
  addr: string;
  scale: number;
  isArea: boolean;
  /* ------- 自治体震度計（電文の観測点名末尾に「＊」が付いていた）か。 ----------- */
  isMunicipal?: boolean;
}

/**
 * ------------------------------------------------------------------
 * 自治体震度計の観測点名には末尾に「＊」が付く（例: 京丹波町本庄＊）。
 * p2p経路と震度観測点マスタは＊無し表記のため、そのままでは
 * 座標索引に一致せず未特定になる。addrは＊（半角*が来た場合も）を
 * 除いて正規化し、自治体震度計であることはisMunicipalに残す。
 * 互換API・公開DTOは観測点の項目を明示的に写すためisMunicipalは
 * 外部へ出ず、外部挙動の変化はname／addrの正規化のみである。
 * ------------------------------------------------------------------
 */
function normalizeStationName(name: string): {
  addr: string;
  isMunicipal: boolean;
} {
  return {
    addr: name.replace(/[\s*＊]+$/, ''),
    isMunicipal: /[*＊][\s*＊]*$/.test(name),
  };
}

/**
 * ------------------------------------------------------------------
 * VXSE53等のIntensity/Observationから観測点別震度を抽出する。
 * 構造はPref＞Area＞City＞IntensityStationで、各階層にNameと
 * MaxInt（観測点はInt）を持つ。観測点があれば観測点単位、無ければ
 * 市区町村単位、それも無ければ区域単位（isArea）で拾う。
 * ------------------------------------------------------------------
 */
function parseIntensityPoints(xml: string): DmdssIntensityPoint[] {
  const block = (tag: string, src: string): string[] =>
    [
      ...src.matchAll(
        new RegExp(
          `<(?:[\\w.-]+:)?${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:[\\w.-]+:)?${tag}>`,
          'g',
        ),
      ),
    ].map(m => m[1]!);
  const observation = block('Observation', xml)[0];
  if (!observation) return [];
  const out: DmdssIntensityPoint[] = [];
  for (const prefBlock of block('Pref', observation)) {
    const pref = xmlFirstText(prefBlock, 'Name');
    if (!pref) continue;
    for (const areaBlock of block('Area', prefBlock)) {
      const areaName = xmlFirstText(areaBlock, 'Name');
      const cities = block('City', areaBlock);
      if (!cities.length) {
        const scale = INTENSITY_CODE[xmlFirstText(areaBlock, 'MaxInt') ?? ''];
        if (areaName && scale) {
          out.push({
            pref: capText(pref, 50),
            addr: capText(areaName, 100),
            scale,
            isArea: true,
          });
        }
        continue;
      }
      for (const cityBlock of cities) {
        const cityName = xmlFirstText(cityBlock, 'Name');
        const stations = block('IntensityStation', cityBlock);
        if (!stations.length) {
          const scale = INTENSITY_CODE[xmlFirstText(cityBlock, 'MaxInt') ?? ''];
          if (cityName && scale) {
            out.push({
              pref: capText(pref, 50),
              addr: capText(cityName, 100),
              scale,
              isArea: false,
            });
          }
          continue;
        }
        for (const stationBlock of stations) {
          const name = xmlFirstText(stationBlock, 'Name');
          const scale = INTENSITY_CODE[xmlFirstText(stationBlock, 'Int') ?? ''];
          if (name && scale) {
            const {addr, isMunicipal} = normalizeStationName(name);
            if (addr) {
              out.push({
                pref: capText(pref, 50),
                addr: capText(addr, 100),
                scale,
                isArea: false,
                ...(isMunicipal ? {isMunicipal: true} : {}),
              });
            }
          }
        }
      }
    }
  }
  return out.slice(0, 2000);
}

/** ------- 津波コメント文から津波区分を判定する。 ----------- */
export function tsunamiStatusFromComment(
  comment: string | null,
): string | null {
  if (!comment) return null;
  if (comment.includes('大津波警報')) return 'warning';
  if (comment.includes('津波警報')) return 'warning';
  if (comment.includes('津波注意報')) return 'watch';
  if (comment.includes('心配はありません') || comment.includes('心配なし')) {
    return comment.includes('若干の海面変動') ? 'non-effective' : 'none';
  }
  if (comment.includes('若干の海面変動')) return 'non-effective';
  if (comment.includes('調査中')) return 'checking';
  return null;
}

const COORD_RE = /^([+-]\d+(?:\.\d+)?)([+-]\d+(?:\.\d+)?)([+-]\d+)?\/$/;

interface TelegramFields {
  title: string | null;
  headline: string | null;
  magnitude: number | null;
  /** ------- type 属性からのマグニチュード尺度（Mj、Mw、...）。 ----------- */
  magnitudeType: string | null;
  /** ------- 存在する場合の Head InfoType（発表/訂正/遅延/取消）。 ----------- */
  infoType: string | null;
  latitude: number | null;
  longitude: number | null;
  depthKm: number | null;
  region: string | null;
  originTime: string | null;
  maxIntensity: string | null;
  tsunamiComment: string | null;
  /** ------- 観測点別震度（VXSE53のIntensity/Observation由来）。 ----------- */
  intensityPoints: DmdssIntensityPoint[];
}

/**
 * ------------------------------------------------------------------
 * JMA XML 電文から見出しフィールド（マグニチュード／震源／
 * 発生時刻／最大震度／津波コメント）を抽出する。構造化された
 * 震度／都道府県予報／津波ゾーン／火山の抽出は利用者がないため
 * 行わない。
 * ------------------------------------------------------------------
 */
function parseTelegramXml(xml: string): TelegramFields {
  // ------------------------------------------------------------------
  // Magnitude / Coordinate / OriginTime。最後の出現を優先する。
  // ------------------------------------------------------------------
  const magnitudes = xmlAllTexts(xml, 'Magnitude');
  const magnitudeTypes = [
    ...xml.matchAll(/<(?:[\w.-]+:)?Magnitude\s[^>]*\btype="([^"]+)"/g),
  ].map(m => m[1]!);
  const coordinates = xmlAllTexts(xml, 'Coordinate');
  const originTimes = xmlAllTexts(xml, 'OriginTime');
  let latitude: number | null = null;
  let longitude: number | null = null;
  let depthKm: number | null = null;
  const coord = coordinates.length
    ? COORD_RE.exec(coordinates[coordinates.length - 1]!)
    : null;
  if (coord) {
    latitude = latitudeOrNull(Number(coord[1]));
    longitude = longitudeOrNull(Number(coord[2]));
    if (latitude === null || longitude === null) {
      latitude = null;
      longitude = null;
    }
    if (coord[3]) {
      depthKm = depthOrNull(Math.abs(Number(coord[3])) / 1000);
    }
  }
  const hypo = xml.match(
    /<(?:[\w.-]+:)?Hypocenter(?:\s[^>]*)?>([\s\S]*?)<\/(?:[\w.-]+:)?Hypocenter>/,
  );
  const headlineBlock = xml.match(
    /<(?:[\w.-]+:)?Headline(?:\s[^>]*)?>([\s\S]*?)<\/(?:[\w.-]+:)?Headline>/,
  );
  const originRaw = originTimes.length
    ? originTimes[originTimes.length - 1]!
    : null;
  const originDate = originRaw ? new Date(originRaw) : null;
  const capOrNull = (v: string | null, max: number): string | null =>
    v ? capText(v, max) : null;
  return {
    title: capOrNull(xmlFirstText(xml, 'Title'), 300),
    headline: capOrNull(
      headlineBlock ? xmlFirstText(headlineBlock[1]!, 'Text') : null,
      1000,
    ),
    magnitude: magnitudes.length
      ? magnitudeOrNull(num(magnitudes[magnitudes.length - 1]))
      : null,
    magnitudeType: magnitudeTypes.length
      ? capText(magnitudeTypes[magnitudeTypes.length - 1]!, 20)
      : null,
    infoType: capOrNull(xmlFirstText(xml, 'InfoType'), 50),
    latitude,
    longitude,
    depthKm,
    region: capOrNull(hypo ? xmlFirstText(hypo[1]!, 'Name') : null, 200),
    originTime:
      originDate && !Number.isNaN(originDate.getTime())
        ? originDate.toISOString()
        : null,
    maxIntensity: capOrNull(xmlFirstText(xml, 'MaxInt'), 20),
    tsunamiComment: capOrNull(
      xmlAllTexts(xml, 'Text').find(t => t.includes('津波')) ?? null,
      500,
    ),
    intensityPoints: parseIntensityPoints(xml),
  };
}

const KIND_BY_TITLE: readonly [string, Kind][] = [
  ['津波', 'tsunami'],
  ['震源・震度', 'quake'],
  ['震度速報', 'quake'],
  ['震源に関する情報', 'quake'],
  ['地震回数', 'quake'],
  ['火山', 'volcano'],
  ['降灰', 'volcano'],
  ['噴火', 'volcano'],
];

function dmdssKind(
  classification: string,
  headType: string,
  title: string | null,
): Kind {
  if (classification.startsWith('eew')) return 'eew';
  if (headType.startsWith('VTSE')) return 'tsunami';
  if (headType.startsWith('VXSE')) return 'quake';
  if (title) {
    for (const [needle, kind] of KIND_BY_TITLE)
      if (title.includes(needle)) return kind;
  }
  return 'eew'; // ------- 未分類電文に対するフォールバック -----------
}

const DMDSS_KIND_TITLES: Partial<Record<Kind, string>> = {
  quake: '地震情報',
  tsunami: '津波情報',
  eew: '緊急地震速報',
};

/** ------- dmdata data メッセージ1件をイベントへ変換する。非 data メッセージは null。 ----------- */
export function dmdssDataMessageToEvent(message: unknown): EventInput | null {
  const msg = obj(message);
  // ------------------------------------------------------------------
  // 電文は data メッセージのみ（start / ping / error はトランスポート）。
  // head/body が存在する場合、従来どおり type の欠落を許容する。
  // ------------------------------------------------------------------
  if (msg.type !== undefined && msg.type !== null && msg.type !== 'data')
    return null;
  if (!('head' in msg) && !('body' in msg)) return null;
  const head = obj(msg.head);
  const classification = capText(str(msg.classification) ?? '', 64);
  const headType = capText(str(head.type) ?? '', 64);
  const bodyText = decodeDmdssBody(msg);
  const trimmed = bodyText.trimStart();
  let fields: TelegramFields = {
    title: null,
    headline: null,
    magnitude: null,
    magnitudeType: null,
    infoType: null,
    latitude: null,
    longitude: null,
    depthKm: null,
    region: null,
    originTime: null,
    maxIntensity: null,
    tsunamiComment: null,
    intensityPoints: [],
  };
  if (trimmed.startsWith('<')) {
    fields = parseTelegramXml(bodyText);
  } else if (trimmed.startsWith('{')) {
    try {
      const doc = obj(JSON.parse(bodyText));
      fields.title = str(doc.title) ?? str(doc.Title);
      fields.headline = str(doc.headline);
    } catch {
      // ------- 非 JSON body。空フィールドを保ち、head metadata はなお適用する。 -----------
    }
  }
  const kind = dmdssKind(classification, headType, fields.title);
  const rawMessageId =
    str(msg.id) ?? (num(msg.id) !== null ? String(num(msg.id)) : null);
  const messageId = rawMessageId ? capText(rawMessageId, 128) : null;
  const serial =
    typeof head.serial === 'number' && Number.isFinite(head.serial)
      ? head.serial
      : typeof head.serial === 'string'
        ? capText(head.serial, 32)
        : null;
  const eventId = str(head.eventId) ? capText(str(head.eventId)!, 128) : null;
  const headTime = isoOrNull(str(head.time));
  const externalId = messageId
    ? `dmdss-${messageId}`
    : `dmdss-${headType || 'telegram'}-${eventId ?? ''}` +
      `${serial !== null ? `-${serial}` : ''}-${headTime ?? ''}`;
  return {
    sourceId: 'dmdss',
    externalId,
    kind,
    title: capText(
      fields.title ??
        str(head.headline) ??
        DMDSS_KIND_TITLES[kind] ??
        '防災情報',
      300,
    ),
    body:
      fields.headline ??
      (str(head.headline) ? capText(str(head.headline)!, 1000) : null),
    region: fields.region,
    magnitude: fields.magnitude,
    depthKm: fields.depthKm,
    latitude: fields.latitude,
    longitude: fields.longitude,
    occurredAt: fields.originTime ?? headTime,
    metadata: {
      classification: classification || null,
      headType: headType || null,
      serial,
      eventId,
      maxIntensity: fields.maxIntensity,
      // ------- 互換API・分布図が使う正本形（p2pと共通）。 -----------
      maxScale: fields.maxIntensity
        ? (INTENSITY_CODE[fields.maxIntensity] ?? null)
        : null,
      ...(fields.intensityPoints.length
        ? {intensityPoints: fields.intensityPoints}
        : {}),
      tsunamiStatus: tsunamiStatusFromComment(fields.tsunamiComment),
      issueType:
        headType === 'VXSE53'
          ? 'DetailScale'
          : headType === 'VXSE51'
            ? 'ScalePrompt'
            : headType === 'VXSE52'
              ? 'Destination'
              : null,
      tsunamiComment: fields.tsunamiComment,
      magType: fields.magnitudeType,
      infoType: fields.infoType,
      // -----------------------------------------------------
      // JMA 電文の値は暫定値。電文テキスト中の明示的な最終報
      // のみが最終報告を示す。
      // -----------------------------------------------------
      reviewStatus:
        kind === 'quake' || kind === 'eew' || kind === 'tsunami'
          ? bodyText.includes('最終報')
            ? 'final'
            : 'preliminary'
          : null,
      sourceUpdatedAt: headTime,
    },
  };
}

/** ------- 生 dmdata WS メッセージ1件（またはその JSON 配列）をイベントへ解析する。 ----------- */
export function parseDmdssMessage(raw: string): EventInput[] {
  const data = parseJson(raw);
  const messages = Array.isArray(data) ? data.slice(0, 100) : [data];
  const out: EventInput[] = [];
  for (const message of messages) {
    const event = dmdssDataMessageToEvent(message);
    if (event) out.push(event);
  }
  return out;
}
