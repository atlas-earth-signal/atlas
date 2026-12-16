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
      if (mag === null)
        return scale !== null && scale >= 40 ? 'medium' : 'medium';
      if (mag >= 7) return 'critical';
      if (mag >= 6) return 'high';
      if (mag >= 5 || (scale !== null && scale >= 40)) return 'medium';
      if (mag >= 4 || (scale !== null && scale >= 30)) return 'low';
      return 'info';
    }
    case 'tsunami':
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
    case 'power-outage':
    case 'telecom-outage':
    case 'river':
    case 'road-closure':
    case 'heat':
      return 'low';
    default:
      return 'info';
  }
}
