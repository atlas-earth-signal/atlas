import type {EventInput, Severity} from './types.ts';

/**
 * ------------------------------------------------------------------
 * アダプタが明示設定しない場合の既定の深刻度推定。
 * 意図的に保守的: 未知の種別は "info" のままとし、既定では配信を
 * 誘発しない。
 * ------------------------------------------------------------------
 */
export function inferSeverity(input: EventInput): Severity {
  if (input.severity) return input.severity;
  /*
   * ------------------
   * NaN/Infinity は欠落として扱い、比較の素通りで誤判定しない。
   * ------------------
   */
  const mag =
    typeof input.magnitude === 'number' && Number.isFinite(input.magnitude)
      ? input.magnitude
      : null;
  switch (input.kind) {
    case 'eew':
      return mag !== null && mag >= 7 ? 'critical' : 'high';
    case 'quake': {
      /*
       * ------------------
       * 浅い地震はMが小さくても震度が大きい。最大震度
       * （maxScale: 10=震度1 … 70=震度7、または文字列）
       * とMの高い方で判定する。
       * ------------------
       */
      const rawScale = input.metadata?.maxScale;
      const scale =
        typeof rawScale === 'number' && Number.isFinite(rawScale)
          ? rawScale
          : null;
      if (scale !== null && scale >= 60) return 'critical';
      if (scale !== null && scale >= 50) return 'high';
      // ------------------
      // 規模も最大震度も無い報（気象庁XMLの見出しだけの
      // 震度速報・震源情報など）は、内容が判明した報と
      // 同じ medium にしない。震度4以上が判明していれば
      // その分だけ上げる。
      // ------------------
      if (mag === null) return scale !== null && scale >= 40 ? 'medium' : 'low';
      if (mag >= 7) return 'critical';
      if (mag >= 6) return 'high';
      if (mag >= 5 || (scale !== null && scale >= 40)) return 'medium';
      if (mag >= 4 || (scale !== null && scale >= 30)) return 'low';
      return 'info';
    }
    case 'tsunami': {
      // ------------------
      // 津波は区分で深刻度が大きく違う。若干の海面変動や
      // 心配なしまで high にすると、本物の警報と同格になる。
      // ------------------
      const status =
        typeof input.metadata?.tsunamiStatus === 'string'
          ? input.metadata.tsunamiStatus
          : null;
      const text = `${input.title} ${input.body ?? ''}`;
      // ------------------
      // 区分が判明していれば標題（「津波警報・注意報・予報」の
      // ような種別名）より優先する。
      // ------------------
      if (status === 'warning') {
        return text.includes('大津波警報') ? 'critical' : 'high';
      }
      if (status === 'watch') return 'high';
      if (status === 'checking') return 'medium';
      if (status === 'non-effective') return 'low';
      if (status === 'none') return 'info';
      if (text.includes('大津波警報')) return 'critical';
      if (text.includes('津波警報') || text.includes('津波注意報')) {
        return 'high';
      }
      if (text.includes('調査中')) return 'medium';
      if (
        text.includes('若干の海面変動') ||
        /no tsunami (danger|threat)/i.test(text)
      ) {
        return 'low';
      }
      if (text.includes('解除')) return 'info';
      return 'medium';
    }
    case 'evacuation':
      return 'high';
    case 'warning':
    case 'volcano':
    case 'typhoon':
    case 'flood':
    case 'sediment':
    case 'tornado':
    case 'linear-rain':
    case 'record-rain':
      return 'medium';
    case 'heat':
      // ------------------
      // 特別警戒アラートは環境省WBGT経路と揃えて medium。
      // ------------------
      return input.title.includes('特別警戒') ||
        (input.body ?? '').includes('特別警戒')
        ? 'medium'
        : 'low';
    case 'power-outage':
    case 'telecom-outage':
    case 'river':
    case 'road-closure':
      return 'low';
    default:
      return 'info';
  }
}
