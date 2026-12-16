import {
  magnitudeTypeOf,
  reviewStatusOf,
  severityRank,
  type ApprovalRequest,
  type AtlasConfig,
  type AtlasEvent,
  type DeliveryJob,
  type Lifecycle,
  type Logger,
  type Store,
} from '@atlas/core';
import {depthKmOf, magnitudeOf} from './card-content.ts';
import {digestEmbed, digestPayload, summarizeDigest} from './digest.ts';
import {buildAlertEmbed, type DescribeSource} from './embed.ts';
import {eventCardFilename, shouldAttachFlashImage} from './image.ts';
import {
  INTENSITY_LABELS,
  maxIntensityOf,
  tsunamiStatusOf,
} from './intensity.ts';
import {formatMessage} from './message.ts';
import {sendDeliveryJob, type FlashImageCacheEntry} from './sender.ts';

/**
 * ------------------
 * ダイジェスト・配信文の公開API（実体はdigest.ts/message.ts）。
 * ------------------
 */
export {formatDigestText, type DigestSummary} from './digest.ts';
export {formatMessage, replaceEmbedImage} from './message.ts';

/**
 * ------------------
 * Deliveryの依存。fetchFn未指定時はグローバルfetchを使う。
 * ------------------
 */
export interface DeliveryOptions {
  store: Store;
  config: AtlasConfig;
  logger: Logger;
  fetchFn?: typeof fetch;
  /**
   * ------------------
   * 表示名/帰属の参照（取り込みカタログから）。
   * ------------------
   */
  describeSource: DescribeSource;
}

/**
 * ------------------
 * enqueueの振り分けを変える任意指定（初回同期・集約固定・重複・承認済み）。
 * ------------------
 */
export interface EnqueueOptions {
  /**
   * ------------------
   * 出典の初回同期成功：滞留分であり、新鮮な発生ではない。
   * ------------------
   */
  initialSync?: boolean;
  /**
   * -------------------------------------------------------------
   * 集約を決して迂回しない（大量のアクティブ集合閉鎖）：遷移は
   * 高重要度でも出典×種別のダイジェストウィンドウに参加し、
   * 大量復旧はバーストではなく1件のダイジェストになる。
   * -------------------------------------------------------------
   */
  aggregateOnly?: boolean;
  /**
   * -------------------------------------------------------------
   * 経路横断の重複：この遷移は主メンバー経由で既に配信された
   * インシデントの繰り返しである（イベントidが与えられる）。
   * 重複抑制の判定として記録され、何も送信されない。
   * 実質的な更新がこれを設定して到着することはない（storeが判定）。
   * -------------------------------------------------------------
   */
  duplicateOf?: string | null;
  /**
   * ------------------
   * 承認済みリクエスト解放時に設定。承認ゲートを迂回する。
   * ------------------
   */
  approved?: boolean;
}

/**
 * ------------------------------------------------------------------
 * 古い滞留分のガード判定。初回同期の印付けは最初の取得成功のみを
 * カバーする。既存イベント（例：数か月前に発令された避難指示）の
 * 内容が後のポーリングで変化すると、さもなければ高重要度の即時
 * 迂回を取り、ライブ配信有効時に新しい警報として送信されて
 * しまう。発生が古いイベント — または発生時刻がなく、しばらく前に
 * 初めて見たもの — は迂回せずダイジェストに集約される。
 * 新鮮なイベントは影響を受けない。
 *
 * 未来の発生時刻（時計ずれ・上流の誤り）は信用しない：遠い未来の
 * タイムスタンプが付いた滞留分が永遠に「新鮮」として即時迂回を
 * 取り続けないよう、検知時刻で判定し直す。どちらの時刻も
 * 読めないイベントは滞留分として扱う。
 * ------------------------------------------------------------------
 */
function isStaleBacklog(event: AtlasEvent, now: Date): boolean {
  const nowMs = now.getTime();
  const occurredMs = event.occurredAt ? Date.parse(event.occurredAt) : NaN;
  if (Number.isFinite(occurredMs) && occurredMs <= nowMs + 3600_000) {
    return nowMs - occurredMs > 24 * 3600_000;
  }
  const firstSeenMs = Date.parse(event.firstSeenAt);
  if (!Number.isFinite(firstSeenMs)) return true;
  // ------------------
  // 検知時刻が未来なのは書き手との時計ずれとして新鮮に扱う。
  // 未来の発生時刻を信用しないのは上記分岐で担保される。
  // ------------------
  return nowMs - firstSeenMs > 15 * 60_000;
}

/**
 * ------------------------------------------------------------------
 * 永続SQLiteキュー、イベントごとのクールダウン、指数バックオフ
 * 再試行、復旧通知を備えた配信。
 *
 * スロットリング/集約（既定オン、ATLAS_DELIVERY_AGGREGATION=offで
 * イベント単位配信に戻る）：
 * - 重要度 >= ATLAS_DELIVERY_IMMEDIATE_SEVERITY（既定high）は集約と
 *   レート制限の外で即時送信される。
 * - それ以外は出典×種別のダイジェストウィンドウ（既定60秒）に保持され、
 *   SQLiteに永続化された後、1件のダイジェストとして送信される。
 * - 即時でない配信は出典ごとにレート制限される（既定10分あたり5件）。
 *   超過したダイジェストは次のウィンドウへ繰り越され、決して破棄されない。
 *   ただし保留上限が溢れる場合を除く（記録される）。最大経過時間より
 *   古いダイジェストはレート制限を越えて強制フラッシュする。
 * - イベントがまだウィンドウ内にある間に到着した復旧は、別通知ではなく
 *   そのダイジェスト内で相殺される。
 * - 初回同期の滞留分は出典ごとに1件のダイジェストになる（または無音）。
 * 全判定はドライラン含め delivery_decisions に記録される。
 * ドライランが既定：ジョブは記録されるが何も送信されない。
 *
 * 承認ゲート（既定オフ）：ATLAS_APPROVAL_KINDS /
 * ATLAS_APPROVAL_MIN_SEVERITY に一致する遷移は配信されず
 * 承認キューに保持される。承認は承認時点の通常経路で解放し、
 * 却下は破棄し、保留中リクエストは
 * ATLAS_APPROVAL_TTL_SEC 後に失効する。
 *
 * 実送信（HTTP・429・画像添付）は sender.ts、文面は message.ts /
 * digest.ts / embed.ts が担う。本クラスは振り分けとキュー管理のみ。
 * ------------------------------------------------------------------
 */
export class Delivery {
  private processInFlight: Promise<{
    sent: number;
    dryRun: number;
    failed: number;
    retried: number;
    digests: number;
    carried: number;
  }> | null = null;
  private readonly pngWarned = {value: false};
  private readonly opts: DeliveryOptions;

  constructor(opts: DeliveryOptions) {
    this.opts = opts;
  }

  private channels(): ('webhook' | 'discord')[] {
    const out: ('webhook' | 'discord')[] = [];
    if (this.opts.config.webhookUrl) out.push('webhook');
    if (this.opts.config.discordWebhookUrl) out.push('discord');
    // ------------------
    // 宛先未設定のドライランでも、運用者が送信予定内容を見られるよう、
    // 汎用webhookジョブを1件記録する。
    // ------------------
    if (!out.length && !this.opts.config.discordBotToken) out.push('webhook');
    return out;
  }

  private decide(
    event: AtlasEvent,
    transition: Lifecycle,
    decision: Parameters<Store['recordDecision']>[0]['decision'],
    now: Date,
    detail?: string,
    jobId?: string,
  ): void {
    this.opts.store.recordDecision(
      {
        eventId: event.id,
        sourceId: event.sourceId,
        kind: event.kind,
        transition,
        severity: event.severity,
        decision,
        detail: detail ?? null,
        jobId: jobId ?? null,
      },
      now,
    );
  }

  private enqueueEventJobs(
    event: AtlasEvent,
    transition: Lifecycle,
    now: Date,
    immediate: boolean,
  ): DeliveryJob[] {
    const {config, store} = this.opts;
    const channels = this.channels();
    const subscriptions = config.discordBotToken
      ? store.discordChannelsFor(event.kind)
      : [];
    if (!channels.length && !subscriptions.length) return [];
    const jobs: DeliveryJob[] = [];
    const imageFilename =
      config.flashImageAttach && shouldAttachFlashImage(event.kind)
        ? eventCardFilename(event, 'png')
        : null;
    const embed = buildAlertEmbed(event, this.opts.describeSource, {
      transition,
      dashboardUrl: config.consoleUrl,
      imageFilename,
    });
    const message = formatMessage(event, transition, this.opts.describeSource);
    const src = this.opts.describeSource(event.sourceId);
    for (const channel of channels) {
      const payload =
        channel === 'discord'
          ? JSON.stringify({
              embeds: [embed],
              // ------------------
              // 上流テキスト由来のメンションで通知を飛ばさない。
              // ------------------
              allowed_mentions: {parse: []},
            })
          : JSON.stringify({
              type: `atlas.event.${transition}`,
              transition,
              event: {
                id: event.id,
                kind: event.kind,
                title: event.title,
                body: event.body,
                region: event.region,
                severity: event.severity,
                status: event.status,
                magnitude: magnitudeOf(event.magnitude),
                magnitudeType: magnitudeTypeOf(event.metadata),
                reviewStatus: reviewStatusOf(event.metadata),
                maxIntensity: maxIntensityOf(event)
                  ? INTENSITY_LABELS[maxIntensityOf(event)!]
                  : null,
                tsunamiStatus: tsunamiStatusOf(event),
                depthKm: depthKmOf(event.depthKm),
                latitude: event.latitude,
                longitude: event.longitude,
                occurredAt: event.occurredAt,
                firstSeenAt: event.firstSeenAt,
                source: src.displayName,
                attribution: src.attribution,
                sources:
                  event.sources && event.sources.length > 1
                    ? [
                        ...new Set(
                          event.sources.map(
                            s =>
                              this.opts.describeSource(s.sourceId).displayName,
                          ),
                        ),
                      ]
                    : undefined,
              },
              message,
            });
      jobs.push(
        store.enqueueDelivery(
          {
            eventId: event.id,
            channel,
            transition,
            payload,
            nextAttemptAt: now.toISOString(),
            jobType: 'event',
            sourceId: event.sourceId,
            immediate,
            metadata: {severity: event.severity, kind: event.kind},
          },
          now,
        ),
      );
    }
    // ------------------
    // Discord botファンアウト：この種別を購読するチャンネルごとに1ジョブ。
    // ------------------
    for (const sub of subscriptions) {
      jobs.push(
        store.enqueueDelivery(
          {
            eventId: event.id,
            channel: 'discord-bot',
            transition,
            payload: JSON.stringify({
              embeds: [embed],
              allowed_mentions: {parse: []},
            }),
            nextAttemptAt: now.toISOString(),
            jobType: 'event',
            sourceId: event.sourceId,
            immediate,
            metadata: {
              severity: event.severity,
              kind: event.kind,
              guildId: sub.guildId,
              channelId: sub.channelId,
            },
          },
          now,
        ),
      );
    }
    return jobs;
  }

  /**
   * ------------------------------------------------------------------
   * 遷移を振り分ける：即時、ダイジェストウィンドウ、相殺、または抑制。
   * 今作成されたジョブを返す（集約/抑制時は空）。
   * ------------------------------------------------------------------
   */
  enqueue(
    event: AtlasEvent,
    transition: Lifecycle,
    now = new Date(),
    opts: EnqueueOptions = {},
  ): DeliveryJob[] {
    const {config, store, logger} = this.opts;
    if (transition === 'unchanged') return [];
    if (opts.duplicateOf) {
      logger.info('delivery suppressed as cross-route duplicate', {
        eventId: event.id,
        duplicateOf: opts.duplicateOf,
      });
      this.decide(
        event,
        transition,
        'duplicate-suppressed',
        now,
        `same incident as ${opts.duplicateOf}`,
      );
      return [];
    }
    // ------------------
    // 復旧/失効通知は元が送信されていれば常に出る。
    // new/updatedは重要度しきい値を満たさなければならない。
    // ------------------
    /*
     * ------------------
     * 復旧・失効は、元イベントの送信実績がある場合だけ出す。
     * しきい値未満で抑制されたイベントの復旧だけが届く
     * 孤立通知を防ぐ。
     * ------------------
     */
    if (transition === 'expired') {
      const sent = ['webhook', 'discord', 'discord-bot'].some(
        channel => store.lastDeliveryAt(event.id, channel) !== null,
      );
      if (!sent) {
        this.decide(
          event,
          transition,
          'below-threshold',
          now,
          'no prior delivery',
        );
        return [];
      }
    }
    if (
      (transition === 'new' || transition === 'updated') &&
      severityRank(event.severity) < severityRank(config.deliveryMinSeverity)
    ) {
      this.decide(
        event,
        transition,
        'below-threshold',
        now,
        `severity ${event.severity} < ${config.deliveryMinSeverity}`,
      );
      return [];
    }
    if (transition === 'updated' && config.deliveryCooldownSec > 0) {
      // ------------------
      // クールダウンは全チャンネルで見る。bot専用構成では
      // channels() が空になり、従来は判定自体が壊れていた。
      // 宛先を後から外した場合も、直近の送信は抑制理由になる。
      // ------------------
      let lastMs = -Infinity;
      for (const channel of ['webhook', 'discord', 'discord-bot']) {
        const last = store.lastDeliveryAt(event.id, channel);
        if (last) lastMs = Math.max(lastMs, Date.parse(last));
      }
      if (
        Number.isFinite(lastMs) &&
        now.getTime() - lastMs < config.deliveryCooldownSec * 1000
      ) {
        logger.info('delivery suppressed by cooldown', {eventId: event.id});
        this.decide(event, transition, 'cooldown', now);
        return [];
      }
    }

    const initialSync =
      opts.initialSync === true && config.deliveryInitialSync !== 'normal';
    const staleBacklog = !initialSync && isStaleBacklog(event, now);
    const aggregateOnly =
      initialSync || staleBacklog || opts.aggregateOnly === true;
    if (initialSync && config.deliveryInitialSync === 'silent') {
      this.decide(
        event,
        transition,
        'suppressed-initial',
        now,
        'initial-sync silent',
      );
      return [];
    }

    // ------------------
    // 承認ゲート：一致する遷移は即時/ダイジェスト配信に入らず
    // 承認キューで待つ。しきい値未満、クールダウン抑制、無音の
    // 初回同期遷移は決してゲートに到達しない（いずれにせよ
    // 配信されないため）。
    // ------------------
    if (!opts.approved && this.requiresApproval(event)) {
      const approval = store.createApprovalRequest(
        {event, transition, initialSync, ttlSec: config.approvalTtlSec},
        now,
      );
      logger.info('delivery held for approval', {
        eventId: event.id,
        approvalId: approval.id,
        kind: event.kind,
        transition,
      });
      this.decide(
        event,
        transition,
        'approval-pending',
        now,
        `approval ${approval.id}`,
      );
      return [];
    }

    if (!config.deliveryAggregation && !aggregateOnly) {
      // ------------------
      // 従来のイベント単位配信。
      // ------------------
      const jobs = this.enqueueEventJobs(event, transition, now, false);
      this.decide(
        event,
        transition,
        'immediate',
        now,
        'aggregation off',
        jobs[0]?.id,
      );
      return jobs;
    }

    // ------------------
    // 復旧の相殺：イベントはまだダイジェストウィンドウで待っているため、
    // 二重通知せず復旧をそのダイジェストに折り込む。同じイベントの
    // 保留項目が複数あれば全て相殺する（1件だけだと残りが
    // 「継続中」として数えられてしまう）。
    // ------------------
    if (
      (transition === 'recovered' || transition === 'expired') &&
      !initialSync
    ) {
      let offsetBucket: string | null = null;
      for (;;) {
        const pending = store.findPendingDigestItem(event.id);
        if (!pending) break;
        store.markDigestItemOffset(pending.id, now);
        offsetBucket = pending.bucketKey;
      }
      if (offsetBucket !== null) {
        logger.info('delivery offset in digest', {
          eventId: event.id,
          bucket: offsetBucket,
        });
        this.decide(event, transition, 'offset', now, `bucket ${offsetBucket}`);
        return [];
      }
    }

    // ------------------
    // 高重要度は集約とレート制限を迂回する。初回同期の滞留分は例外：
    // 既存状態であり、1件のダイジェストとして配信される。
    // ------------------
    if (
      !aggregateOnly &&
      severityRank(event.severity) >=
        severityRank(config.deliveryImmediateSeverity)
    ) {
      const jobs = this.enqueueEventJobs(event, transition, now, true);
      this.decide(
        event,
        transition,
        'immediate',
        now,
        `severity ${event.severity} >= ${config.deliveryImmediateSeverity}`,
        jobs[0]?.id,
      );
      return jobs;
    }

    /* ------------------
       出典×種別で集約（初回同期：出典ごと、全種別）。区切りは
       '|' とする: NUL区切りは Node 22 の node:sqlite が TEXT の
       読み戻しで NUL 以降を切り捨てるため、DB保存するキーには
       使えない（出典ID・種別はどちらも '|' を含まないスラッグ）。
       ------------------ */
    const bucketKey = initialSync
      ? `${event.sourceId}|__initial__`
      : `${event.sourceId}|${event.kind}`;
    // ------------------
    // 同じイベント×遷移が既にウィンドウ内にあれば重複として数えない。
    // 呼び出し側の再試行や再起動後の再生で件数が膨らむのを防ぐ。
    // ------------------
    const existing = store.findPendingDigestItem(event.id);
    if (
      existing &&
      existing.bucketKey === bucketKey &&
      existing.transition === transition
    ) {
      this.decide(
        event,
        transition,
        'duplicate-suppressed',
        now,
        `already pending in digest bucket ${bucketKey}`,
      );
      return [];
    }
    if (
      config.deliveryDigestMaxPending > 0 &&
      store.countPendingDigest(bucketKey) >= config.deliveryDigestMaxPending
    ) {
      logger.warn('digest pending overflow; item dropped', {
        sourceId: event.sourceId,
        kind: event.kind,
        cap: config.deliveryDigestMaxPending,
      });
      this.decide(
        event,
        transition,
        'dropped-overflow',
        now,
        `pending cap ${config.deliveryDigestMaxPending} reached`,
      );
      return [];
    }
    const windowEndsAt =
      store.pendingDigestWindowEnd(bucketKey) ??
      new Date(
        now.getTime() + config.deliveryDigestWindowSec * 1000,
      ).toISOString();
    store.addDigestItem(
      {
        bucketKey,
        sourceId: event.sourceId,
        kind: event.kind,
        eventId: event.id,
        transition,
        severity: event.severity,
        title: event.title,
        region: event.region,
        occurredAt: event.occurredAt,
        initialSync,
        windowEndsAt,
      },
      now,
    );
    this.decide(
      event,
      transition,
      'aggregated',
      now,
      initialSync
        ? 'initial-sync digest'
        : opts.aggregateOnly
          ? 'mass closure: aggregated, no immediate bypass'
          : staleBacklog
            ? 'stale backlog: aggregated, no immediate bypass'
            : `window ends ${windowEndsAt}`,
    );
    return [];
  }

  /**
   * ------------------------------------------------------------------
   * 承認ゲート述語（ATLAS_APPROVAL_KINDS /
   * ATLAS_APPROVAL_MIN_SEVERITY）。両方未設定＝ゲート無効。両方設定時は
   * 遷移が種別一覧と重要度下限の両方に一致しなければならない。
   * 一方のみの設定はその次元だけを制約する。
   * ------------------------------------------------------------------
   */
  requiresApproval(event: AtlasEvent): boolean {
    const {approvalKinds, approvalMinSeverity} = this.opts.config;
    if (!approvalKinds.length && approvalMinSeverity === null) return false;
    if (approvalKinds.length && !approvalKinds.includes(event.kind)) {
      return false;
    }
    if (
      approvalMinSeverity !== null &&
      severityRank(event.severity) < severityRank(approvalMinSeverity)
    )
      return false;
    return true;
  }

  /**
   * ------------------------------------------------------------------
   * 承認済みリクエストを通常配信へ解放し、承認時点で評価する
   * （集約ウィンドウ/クールダウンは今から開始）。
   * 呼び出し側（server）が承認/却下の監査遷移を所有するが、
   * 承認済みでないリクエストはここでも解放しない（防御）。
   * ------------------------------------------------------------------
   */
  releaseApproval(approval: ApprovalRequest, now = new Date()): DeliveryJob[] {
    if (approval.status !== 'approved') {
      this.opts.logger.warn('releaseApproval called for non-approved request', {
        approvalId: approval.id,
        status: approval.status,
      });
      return [];
    }
    return this.enqueue(approval.event, approval.transition, now, {
      initialSync: approval.initialSync,
      approved: true,
    });
  }

  /**
   * ------------------
   * TTLを過ぎた保留中承認を失効させる。失効したものを返す。
   * ------------------
   */
  expireApprovals(now = new Date()): ApprovalRequest[] {
    const expired = this.opts.store.expireApprovals(now);
    for (const approval of expired) {
      this.opts.logger.info('approval expired', {
        approvalId: approval.id,
        eventId: approval.eventId,
      });
    }
    return expired;
  }

  /**
   * ------------------
   * 出典の初回同期ウィンドウを閉じ、ダイジェストを今フラッシュさせる。
   * ------------------
   */
  endInitialSync(sourceId: string, now = new Date()): void {
    if (this.opts.config.deliveryInitialSync !== 'digest') return;
    this.opts.store.closeDigestBucket(`${sourceId}|__initial__`, now);
  }

  /**
   * ------------------------------------------------------------
   * 閉じたダイジェストウィンドウを配信ジョブへフラッシュし、出典ごとの
   * レート制限を守る（超過分は繰り越し、決して破棄しない）。
   * 1バケットの失敗で他バケットと通常ジョブを止めない。
   * ------------------------------------------------------------
   */
  flushDigests(now = new Date()): {
    digests: number;
    carried: number;
    items: number;
  } {
    const {config, store, logger} = this.opts;
    const counts = {digests: 0, carried: 0, items: 0};
    for (const bucketKey of store.dueDigestBuckets(
      now,
      config.deliveryDigestMaxAgeSec,
    )) {
      try {
        store.runInTransaction(() => this.flushBucket(bucketKey, now, counts));
      } catch (err) {
        logger.error('digest flush failed for bucket; will retry next tick', {
          bucketKey,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    return counts;
  }

  private flushBucket(
    bucketKey: string,
    now: Date,
    counts: {digests: number; carried: number; items: number},
  ): void {
    const {config, store, logger} = this.opts;
    const items = store.pendingDigestItems(bucketKey);
    if (!items.length) return;
    const sourceId = items[0]!.sourceId;
    const oldestAgeSec =
      (now.getTime() - Date.parse(items[0]!.createdAt)) / 1000;
    const forced =
      config.deliveryDigestMaxAgeSec > 0 &&
      oldestAgeSec > config.deliveryDigestMaxAgeSec;
    if (!forced && config.deliveryRateLimitCount > 0) {
      const since = new Date(
        now.getTime() - config.deliveryRateLimitWindowSec * 1000,
      ).toISOString();
      const {count, oldestAt} = store.countRateLimitedDeliveries(
        sourceId,
        since,
      );
      if (count >= config.deliveryRateLimitCount) {
        // ------------------
        // 最も古い計数対象配信がウィンドウを離れる時点まで繰り越し
        // （少なくともダイジェストウィンドウ1つ分）、その間新しい項目を統合する。
        // ------------------
        const freesAt = oldestAt
          ? Date.parse(oldestAt) + config.deliveryRateLimitWindowSec * 1000
          : now.getTime() + config.deliveryDigestWindowSec * 1000;
        const nextWindow = new Date(
          Math.max(
            freesAt,
            now.getTime() + config.deliveryDigestWindowSec * 1000,
          ),
        ).toISOString();
        store.carryDigestBucket(bucketKey, nextWindow);
        logger.info('digest carried by rate limit', {
          sourceId,
          items: items.length,
          count,
          nextWindow,
        });
        store.recordDecision(
          {
            eventId: items[0]!.eventId,
            sourceId,
            kind: items[0]!.kind,
            transition: null,
            severity: null,
            decision: 'carried',
            detail:
              `${items.length} items deferred to ${nextWindow} ` +
              `(rate ${count}/${config.deliveryRateLimitCount})`,
          },
          now,
        );
        counts.carried++;
        return;
      }
    }
    const summary = summarizeDigest(
      items,
      config.deliveryDigestMaxExamples,
      forced,
      now,
    );
    const jobs = this.channels().map(channel =>
      store.enqueueDelivery(
        {
          eventId: summary.examples[0]!.eventId,
          channel,
          transition: 'digest',
          payload: digestPayload(
            channel,
            summary,
            this.opts.describeSource,
            config.consoleUrl,
          ),
          nextAttemptAt: now.toISOString(),
          jobType: 'digest',
          sourceId,
          immediate: false,
          metadata: {
            kind: summary.kind,
            total: summary.total,
            active: summary.active,
            recovered: summary.recovered,
            offsetPairs: summary.offsetPairs,
            carried: summary.carried,
            initialSync: summary.initialSync,
            forcedByMaxAge: forced,
            bySeverity: summary.bySeverity,
          },
        },
        now,
      ),
    );
    if (config.discordBotToken && !summary.initialSync) {
      const embed = digestEmbed(
        summary,
        this.opts.describeSource,
        config.consoleUrl,
      );
      for (const sub of store.discordChannelsFor(
        summary.kind as AtlasEvent['kind'],
      )) {
        jobs.push(
          store.enqueueDelivery(
            {
              eventId: summary.examples[0]!.eventId,
              channel: 'discord-bot',
              transition: 'digest',
              payload: JSON.stringify({
                embeds: [embed],
                allowed_mentions: {parse: []},
              }),
              nextAttemptAt: now.toISOString(),
              jobType: 'digest',
              sourceId,
              immediate: false,
              metadata: {
                kind: summary.kind,
                total: summary.total,
                guildId: sub.guildId,
                channelId: sub.channelId,
              },
            },
            now,
          ),
        );
      }
    }
    // ------------------
    // 宛先が1件もない場合（bot専用構成で購読チャンネルなし、
    // 初回同期ダイジェスト等）はジョブを作らず、項目を消化済みに
    // して判定だけ残す。従来は jobs[0] 参照で例外となり、
    // ダイジェストも通常ジョブも毎tick止まり続けていた。
    // ------------------
    store.markDigestItemsDigested(
      items.map(i => i.id),
      jobs[0]?.id ?? '',
    );
    store.recordDecision(
      {
        eventId: summary.examples[0]!.eventId,
        sourceId,
        kind: summary.kind,
        transition: null,
        severity: null,
        decision: 'digested',
        detail:
          `${summary.total} items (active ${summary.active}, ` +
          `recovered ${summary.recovered}, offset ${summary.offsetPairs}, ` +
          `carried ${summary.carried}` +
          `${forced ? ', forced by max age' : ''}` +
          `${jobs.length ? '' : ', no destination: recorded only'})`,
        jobId: jobs[0]?.id ?? null,
      },
      now,
    );
    logger.info('digest queued', {
      sourceId,
      kind: summary.kind,
      total: summary.total,
      jobs: jobs.length,
      forced,
    });
    counts.digests += jobs.length;
    counts.items += items.length;
  }

  /**
   * ------------------------------------------------------------------
   * ダイジェストをフラッシュし、期限到来ジョブを処理。結果別件数を返す。
   * 再入は同じ実行を共有する：重なったtickが同じジョブを二重に
   * 送らないため（呼び出し側のガードに加えた防御）。
   * ------------------------------------------------------------------
   */
  processDue(now = new Date()): Promise<{
    sent: number;
    dryRun: number;
    failed: number;
    retried: number;
    digests: number;
    carried: number;
  }> {
    if (this.processInFlight) return this.processInFlight;
    const run = this.processDueInner(now).finally(() => {
      if (this.processInFlight === run) this.processInFlight = null;
    });
    this.processInFlight = run;
    return run;
  }

  private async processDueInner(now: Date): Promise<{
    sent: number;
    dryRun: number;
    failed: number;
    retried: number;
    digests: number;
    carried: number;
  }> {
    const {config, store, logger} = this.opts;
    const startedReal = Date.now();
    // ------------------
    // 注入された時刻を基準に、実経過時間を加えた「現在」を使う。
    // 遅い送信が続いても sentAt / 次回試行時刻が過去へずれない。
    // ------------------
    const effectiveNow = () =>
      new Date(now.getTime() + (Date.now() - startedReal));
    this.expireApprovals(now);
    const flushed = this.flushDigests(now);
    const counts = {
      sent: 0,
      dryRun: 0,
      failed: 0,
      retried: 0,
      digests: flushed.digests,
      carried: flushed.carried,
    };
    // ------------------
    // 即時ジョブ（高重要度）を先に送る。遅いwebhookの後ろで
    // 緊急地震速報が待たされないようにするため。同順位内は
    // 作成順を保つ（安定ソート）。
    // ------------------
    const due = store
      .dueDeliveries(now)
      .sort((a, b) => Number(b.immediate) - Number(a.immediate));
    const imageCache = new Map<string, Promise<FlashImageCacheEntry>>();
    for (const job of due) {
      if (config.deliveryMode !== 'live') {
        store.updateDelivery(job.id, {
          status: 'dry-run',
          sentAt: effectiveNow().toISOString(),
        });
        logger.info('delivery dry-run', {
          jobId: job.id,
          channel: job.channel,
          transition: job.transition,
        });
        counts.dryRun++;
        continue;
      }
      const outcome = await sendDeliveryJob(
        job,
        {
          config,
          store,
          logger,
          fetchFn: this.opts.fetchFn ?? fetch,
          describeSource: this.opts.describeSource,
          imageCache,
          pngWarned: this.pngWarned,
          random: Math.random,
        },
        effectiveNow(),
      );
      const attempts = job.attempts + 1;
      if (outcome.kind === 'sent') {
        store.updateDelivery(job.id, {
          status: 'sent',
          attempts,
          sentAt: effectiveNow().toISOString(),
          lastError: null,
        });
        counts.sent++;
      } else if (
        outcome.kind === 'failed' ||
        attempts >= config.deliveryMaxAttempts
      ) {
        store.updateDelivery(job.id, {
          status: 'failed',
          attempts,
          lastError: outcome.message,
        });
        logger.error('delivery failed permanently', {
          jobId: job.id,
          attempts,
          error: outcome.message,
        });
        counts.failed++;
      } else {
        store.updateDelivery(job.id, {
          attempts,
          lastError: outcome.message,
          nextAttemptAt: new Date(
            effectiveNow().getTime() + outcome.delaySec * 1000,
          ).toISOString(),
        });
        counts.retried++;
      }
    }
    return counts;
  }
}
