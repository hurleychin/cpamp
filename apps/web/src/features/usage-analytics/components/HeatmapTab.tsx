import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/Button';
import { IconCheck, IconChevronDown, IconInfo, IconX } from '@/components/ui/icons';
import { SegmentedTabs, type SegmentedTabItem } from '@/components/ui/SegmentedTabs';
import { ChartCardSkeleton, MetricSummaryGridSkeleton } from '@/components/ui/Skeleton';
import { RhythmCoaxialChart } from '../charts/RhythmCoaxialChart';
import {
  RhythmDateGridChart,
  RhythmWeekdayExtendedChart,
} from '../charts/RhythmDateGridChart';
import { UsageHeatmapChart } from '../charts/UsageHeatmapChart';
import { heatmapScaleOptions } from '../model/displayHelpers';
import {
  computeRhythmHighlightsForMetric,
  isLegacyHeatmapMetric,
  type RhythmExtendedMetricKey,
  type RhythmViewMode,
} from '../model/rhythmModel';
import type { UsageHeatmapCellSelection, UsageHeatmapScaleMode } from '../model/types';
import type { UseUsageAnalyticsReturn } from '../hooks/useUsageAnalytics';
import { HeatmapDetailPanel } from './HeatmapDetailPanel';
import { HeatmapHighlightsPanel } from './HeatmapHighlightsPanel';
import { RhythmBucketDetailPanel } from './RhythmBucketDetailPanel';
import { RhythmSummaryStrip } from './RhythmSummaryStrip';
import styles from '../UsageAnalyticsPage.module.scss';

const PRIMARY_RHYTHM_METRICS: ReadonlyArray<RhythmExtendedMetricKey> = [
  'requestCount',
  'totalTokens',
  'estimatedCost',
  'failureRate',
];

const SECONDARY_RHYTHM_METRICS: ReadonlyArray<RhythmExtendedMetricKey> = [
  'failureCount',
  'costPerCall',
  'cacheHitRate',
  'avgTtftMs',
  'avgTps',
];

export function HeatmapTab({
  usage,
  pricingUnavailable,
}: {
  usage: UseUsageAnalyticsReturn;
  pricingUnavailable: boolean;
}) {
  const { t, i18n } = useTranslation();
  const [dismissedSparseKey, setDismissedSparseKey] = useState<string | null>(null);
  const lastInspectorTriggerRef = useRef<HTMLElement | null>(null);
  const inspectorColRef = useRef<HTMLElement | null>(null);
  const moreMetricMenuRef = useRef<HTMLDivElement | null>(null);
  const moreMetricTriggerRef = useRef<HTMLButtonElement | null>(null);
  const [moreMetricOpen, setMoreMetricOpen] = useState(false);
  const [manualViewMode, setManualViewMode] = useState<RhythmViewMode | null>(null);
  const [extendedMetricOverride, setExtendedMetricOverride] =
    useState<RhythmExtendedMetricKey | null>(null);
  const [selectedBucketMs, setSelectedBucketMs] = useState<number | null>(null);

  useEffect(() => {
    if (!moreMetricOpen || typeof document === 'undefined') return;
    const onPointerDown = (event: MouseEvent) => {
      if (moreMetricMenuRef.current && !moreMetricMenuRef.current.contains(event.target as Node)) {
        setMoreMetricOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setMoreMetricOpen(false);
        moreMetricTriggerRef.current?.focus();
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [moreMetricOpen]);

  const selectionResetKey = [
    usage.filters.granularity,
    usage.filters.timeRange,
    usage.bounds?.fromMs ?? 0,
    usage.bounds?.toMs ?? 0,
    usage.filters.model,
    usage.filters.provider,
    usage.filters.apiKeyHash,
    usage.filters.apiKeyHashes?.join(',') ?? '',
    usage.filters.apiKeyId,
    usage.filters.apiKeyKeyword,
    usage.filters.credential,
    usage.filters.authFile,
    usage.filters.clientCategory,
    usage.filters.status,
    usage.filters.searchQuery,
    usage.filters.minLatencyMs,
    usage.filters.cacheStatus,
  ].join('|');

  const [prevResetKey, setPrevResetKey] = useState(selectionResetKey);
  if (prevResetKey !== selectionResetKey) {
    setPrevResetKey(selectionResetKey);
    if (selectedBucketMs !== null) {
      setSelectedBucketMs(null);
    }
  }

  const rangeKey = `${usage.filters.timeRange}:${usage.bounds?.fromMs ?? 0}:${usage.bounds?.toMs ?? 0}`;
  const [prevRangeKey, setPrevRangeKey] = useState(rangeKey);
  if (prevRangeKey !== rangeKey) {
    setPrevRangeKey(rangeKey);
    if (manualViewMode !== null) {
      setManualViewMode(null);
    }
  }

  const sparseSpanMs = usage.bounds ? usage.bounds.toMs - usage.bounds.fromMs : null;
  const sparseNoticeKey = usage.bounds ? rangeKey : null;

  const rhythmCubeLoaded =
    usage.rhythmCubeLoaded ?? (usage.rhythmCoaxialBuckets?.length ?? 0) > 0;
  const rhythmCubeLoading = Boolean(usage.rhythmCubeLoading);
  const rhythmCubeError = usage.rhythmCubeError ?? '';

  const smartDefaultViewMode: RhythmViewMode =
    usage.rhythmDateGrid &&
    rhythmCubeLoaded &&
    sparseSpanMs !== null &&
    sparseSpanMs < 3 * 24 * 60 * 60 * 1000
      ? 'dateHour'
      : 'weekdayHour';

  const viewMode: RhythmViewMode = manualViewMode ?? smartDefaultViewMode;

  const showSparseRangeHint =
    viewMode === 'weekdayHour' &&
    sparseSpanMs !== null &&
    sparseSpanMs < 6.5 * 24 * 60 * 60 * 1000 &&
    dismissedSparseKey !== sparseNoticeKey;

  const isCostMetric = (m: RhythmExtendedMetricKey) =>
    m === 'estimatedCost' || m === 'costPerCall';

  const activeGranularity = (usage.cube?.window.granularity ?? usage.resolvedGranularity) as
    | 'hour'
    | 'day'
    | 'week';

  const effectiveMetric: RhythmExtendedMetricKey = useMemo(() => {
    const raw = extendedMetricOverride ?? usage.heatmapMetric;
    if (pricingUnavailable && isCostMetric(raw)) {
      return 'requestCount';
    }
    if (viewMode === 'weekdayHour' && activeGranularity !== 'hour' && !isLegacyHeatmapMetric(raw)) {
      return pricingUnavailable && isCostMetric(usage.heatmapMetric)
        ? 'requestCount'
        : usage.heatmapMetric;
    }
    return raw;
  }, [activeGranularity, extendedMetricOverride, pricingUnavailable, usage.heatmapMetric, viewMode]);

  const restoreInspectorTriggerFocus = useCallback(() => {
    const trigger = lastInspectorTriggerRef.current;
    lastInspectorTriggerRef.current = null;
    queueMicrotask(() => {
      if (trigger && trigger.isConnected) {
        trigger.focus();
        return;
      }
      const fallbackBtn = inspectorColRef.current?.querySelector<HTMLElement>(
        'button:not([disabled])'
      );
      fallbackBtn?.focus();
    });
  }, []);

  const handleSelectBucketMs = useCallback(
    (bucketMs: number | null) => {
      if (bucketMs !== null && selectedBucketMs === null && typeof document !== 'undefined') {
        lastInspectorTriggerRef.current =
          document.activeElement instanceof HTMLElement ? document.activeElement : null;
      }
      setSelectedBucketMs(bucketMs);
      if (bucketMs !== null && usage.selectedHeatmapCell) {
        usage.selectHeatmapCell(null);
      } else if (bucketMs === null && !usage.selectedHeatmapCell) {
        restoreInspectorTriggerFocus();
      }
    },
    [restoreInspectorTriggerFocus, selectedBucketMs, usage]
  );

  const handleSelectWeekdayCell = useCallback(
    (cell: UsageHeatmapCellSelection | null) => {
      if (cell === null) {
        usage.selectHeatmapCell(null);
        setSelectedBucketMs(null);
        restoreInspectorTriggerFocus();
        return;
      }
      if (
        !usage.selectedHeatmapCell &&
        selectedBucketMs === null &&
        typeof document !== 'undefined'
      ) {
        lastInspectorTriggerRef.current =
          document.activeElement instanceof HTMLElement ? document.activeElement : null;
      }
      // Prefer live Cube buckets matching (weekday, hour) so weekday×hour clicks open
      // the unified RhythmBucketDetailPanel with instant Cube data instead of legacy fallback.
      const liveBuckets = usage.rhythmCoaxialBuckets ?? [];
      const matchingBuckets = liveBuckets.filter(
        (b) => b.weekday === cell.weekday && b.hour === cell.hour
      );
      const activeMatching = matchingBuckets.filter((b) => b.calls > 0);
      const targetList = activeMatching.length > 0 ? activeMatching : matchingBuckets;
      if (targetList.length > 0) {
        const latest = targetList[targetList.length - 1];
        setSelectedBucketMs(latest.bucketMs);
        if (usage.selectedHeatmapCell) {
          usage.selectHeatmapCell(null);
        }
        return;
      }
      usage.selectHeatmapCell(cell);
      setSelectedBucketMs(null);
    },
    [restoreInspectorTriggerFocus, selectedBucketMs, usage]
  );

  const viewModeItems = useMemo<ReadonlyArray<SegmentedTabItem<RhythmViewMode>>>(
    () => [
      {
        id: 'dateHour',
        label:
          usage.rhythmDateGrid?.mode === 'dailyCalendar'
            ? t('usage_analytics.rhythm_view_dailyCalendar')
            : t('usage_analytics.rhythm_view_dateHour'),
      },
      { id: 'weekdayHour', label: t('usage_analytics.rhythm_view_weekdayHour') },
    ],
    [t, usage.rhythmDateGrid?.mode]
  );

  const primaryMetricItems = useMemo<ReadonlyArray<SegmentedTabItem<RhythmExtendedMetricKey>>>(
    () =>
      PRIMARY_RHYTHM_METRICS.map((key) => ({
        id: key,
        label: t(`usage_analytics.rhythm_metric_${key}`),
        disabled: pricingUnavailable && isCostMetric(key),
      })),
    [pricingUnavailable, t]
  );

  const secondaryMetricOptions = useMemo(
    () =>
      SECONDARY_RHYTHM_METRICS.filter((key) => !(pricingUnavailable && isCostMetric(key))).map(
        (key) => ({
          value: key,
          label: t(`usage_analytics.rhythm_metric_${key}`),
        })
      ),
    [pricingUnavailable, t]
  );
  const isSecondaryMetricActive = SECONDARY_RHYTHM_METRICS.includes(effectiveMetric);

  const handleMetricChange = useCallback(
    (metric: RhythmExtendedMetricKey) => {
      if (pricingUnavailable && isCostMetric(metric)) return;
      if (isLegacyHeatmapMetric(metric)) {
        setExtendedMetricOverride(null);
        usage.setHeatmapMetric(metric);
      } else {
        setExtendedMetricOverride(metric);
        // When Cube granularity is daily/weekly, hourly weekday grid cannot render Cube-only metrics;
        // switch cleanly to the Daily Calendar view where daily extended metrics are exact.
        if (activeGranularity !== 'hour' && usage.rhythmDateGrid) {
          setManualViewMode('dateHour');
        }
      }
    },
    [activeGranularity, pricingUnavailable, usage]
  );

  const heatmapScaleItems = useMemo<ReadonlyArray<SegmentedTabItem<UsageHeatmapScaleMode>>>(
    () =>
      heatmapScaleOptions.map((option) => ({
        id: option.value,
        label: t(option.labelKey),
      })),
    [t]
  );

  const heatmapFresh = usage.heatmapLoaded && !usage.heatmapDataStale && !usage.error;
  const hasCubeWeekdayActive =
    rhythmCubeLoaded &&
    activeGranularity === 'hour' &&
    Boolean(usage.rhythmWeekdayExtended?.some((c) => c.calls > 0));
  const showLegacyWeekdayChart =
    viewMode === 'weekdayHour' &&
    isLegacyHeatmapMetric(effectiveMetric) &&
    (heatmapFresh
      ? usage.heatmap.length > 0 || (!rhythmCubeLoading && !rhythmCubeError && !hasCubeWeekdayActive)
      : Boolean(usage.heatmapLoaded && usage.heatmapDataStale && !usage.error && !hasCubeWeekdayActive));
  const coaxialBuckets = useMemo(
    () => usage.rhythmCoaxialBuckets ?? [],
    [usage.rhythmCoaxialBuckets]
  );

  const selectedBucket = useMemo(
    () =>
      selectedBucketMs !== null
        ? coaxialBuckets.find((b) => b.bucketMs === selectedBucketMs) ?? null
        : null,
    [coaxialBuckets, selectedBucketMs]
  );

  const matchingSiblingBuckets = useMemo(() => {
    if (!selectedBucket || viewMode !== 'weekdayHour') return [];
    return coaxialBuckets
      .filter(
        (b) =>
          b.weekday === selectedBucket.weekday &&
          b.hour === selectedBucket.hour &&
          (b.calls > 0 || b.bucketMs === selectedBucket.bucketMs)
      )
      .sort((a, b) => b.bucketMs - a.bucketMs);
  }, [coaxialBuckets, selectedBucket, viewMode]);

  const activeFocusItems = useMemo(
    () => computeRhythmHighlightsForMetric(coaxialBuckets, effectiveMetric, pricingUnavailable),
    [coaxialBuckets, effectiveMetric, pricingUnavailable]
  );
  const hasCubeActivity = useMemo(
    () => coaxialBuckets.some((b) => b.calls > 0),
    [coaxialBuckets]
  );

  const rhythmWindowBounds = useMemo(() => {
    if (
      usage.cube?.window &&
      Number.isFinite(usage.cube.window.from_ms) &&
      Number.isFinite(usage.cube.window.to_ms) &&
      usage.cube.window.from_ms < usage.cube.window.to_ms
    ) {
      return { fromMs: usage.cube.window.from_ms, toMs: usage.cube.window.to_ms };
    }
    return usage.bounds;
  }, [usage.bounds, usage.cube?.window]);

  const isInitialLoading = Boolean(
    usage.loading &&
      !usage.heatmapLoaded &&
      !rhythmCubeLoaded &&
      !usage.error &&
      !rhythmCubeError &&
      !usage.isTransitioning
  );
  const displayTimeZone =
    usage.cube?.window.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

  if (isInitialLoading) {
    const loadingLabel = t('common.loading');
    return (
      <div className={styles.tabContent}>
        <MetricSummaryGridSkeleton
          count={4}
          columns={4}
          label={loadingLabel}
          testId="heatmap-kpi-skeleton"
        />
        <ChartCardSkeleton
          variant="matrix"
          height={380}
          label={loadingLabel}
          testId="heatmap-chart-skeleton"
        />
      </div>
    );
  }

  return (
    <div className={styles.tabContent}>
      <RhythmSummaryStrip
        buckets={coaxialBuckets}
        legacySummary={heatmapFresh ? usage.summary : null}
        legacyHeatmap={heatmapFresh ? usage.heatmap : []}
        granularity={activeGranularity}
        pricingUnavailable={pricingUnavailable}
        activeMetric={effectiveMetric}
        onSelectMetric={handleMetricChange}
        onSelectBucketMs={(ms) => handleSelectBucketMs(ms)}
      />

      <div className={styles.rhythmSplitGrid} data-testid="rhythm-split-workspace">
        <section
          className={[styles.panelCard, styles.insightsPanelCard, styles.rhythmMasterCard].join(
            ' '
          )}
        >
          <div className={styles.panelHeader}>
            <div className={styles.panelTitleGroup}>
              <h2 className={styles.panelTitle}>{t('usage_analytics.heatmap_title')}</h2>
              <p className={styles.panelSubtitle}>
                {t('usage_analytics.heatmap_subtitle', {
                  timeZone: displayTimeZone,
                })}
              </p>
            </div>
            <div className={styles.panelActions}>
              <SegmentedTabs<RhythmViewMode>
                ariaLabel={t('usage_analytics.rhythm_view_aria')}
                items={viewModeItems}
                activeTab={viewMode}
                onChange={(mode) => setManualViewMode(mode)}
                variant="joined"
                roleMode="group"
                size="sm"
                responsiveFullWidth={false}
              />
              {showLegacyWeekdayChart ? (
                <SegmentedTabs<UsageHeatmapScaleMode>
                  ariaLabel={t('usage_analytics.heatmap_scale_aria')}
                  items={heatmapScaleItems}
                  activeTab={usage.heatmapScaleMode}
                  onChange={(mode) => usage.setHeatmapScaleMode(mode)}
                  variant="joined"
                  roleMode="group"
                  size="sm"
                  responsiveFullWidth={false}
                />
              ) : null}
            </div>
          </div>

          <div className={styles.rhythmMetricBar}>
            <div className={styles.rhythmMetricPrimaryGroup}>
              <SegmentedTabs<RhythmExtendedMetricKey>
                ariaLabel={t('usage_analytics.heatmap_metric_aria')}
                items={primaryMetricItems}
                activeTab={
                  isSecondaryMetricActive ? ('' as RhythmExtendedMetricKey) : effectiveMetric
                }
                onChange={handleMetricChange}
                variant="joined"
                roleMode="group"
                size="sm"
                responsiveFullWidth={false}
              />
              <div className={styles.rhythmMoreMetricWrap} ref={moreMetricMenuRef}>
                <button
                  ref={moreMetricTriggerRef}
                  type="button"
                  className={[
                    styles.rhythmMoreMetricTrigger,
                    isSecondaryMetricActive ? styles.rhythmMoreMetricTriggerActive : '',
                  ]
                    .filter(Boolean)
                    .join(' ')}
                  aria-haspopup="listbox"
                  aria-expanded={moreMetricOpen}
                  aria-label={t('usage_analytics.rhythm_more_metrics_placeholder')}
                  data-testid="rhythm-more-metrics-trigger"
                  onClick={() => setMoreMetricOpen((open) => !open)}
                >
                  <span>
                    {isSecondaryMetricActive
                      ? t(`usage_analytics.rhythm_metric_${effectiveMetric}`)
                      : t('usage_analytics.rhythm_more_metrics_placeholder')}
                  </span>
                  <IconChevronDown size={13} aria-hidden="true" />
                </button>
                {moreMetricOpen ? (
                  <div
                    className={styles.rhythmMoreMetricMenu}
                    role="listbox"
                    aria-label={t('usage_analytics.rhythm_more_metrics_placeholder')}
                  >
                    {secondaryMetricOptions.map((opt) => {
                      const active = effectiveMetric === opt.value;
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          role="option"
                          aria-selected={active}
                          className={[
                            styles.rhythmMoreMetricOption,
                            active ? styles.rhythmMoreMetricOptionActive : '',
                          ]
                            .filter(Boolean)
                            .join(' ')}
                          onClick={() => {
                            handleMetricChange(opt.value);
                            setMoreMetricOpen(false);
                          }}
                        >
                          <span>{opt.label}</span>
                          {active ? <IconCheck size={13} aria-hidden="true" /> : null}
                        </button>
                      );
                    })}
                  </div>
                ) : null}
              </div>
            </div>
            <div
              className={styles.rhythmStateLegend}
              aria-label={t('usage_analytics.rhythm_state_legend_aria')}
            >
              <span className={styles.rhythmHealthLegendItem}>
                <i className={styles.rhythmDotFailed} aria-hidden="true" />
                {t('usage_analytics.rhythm_state_all_failed')}
              </span>
              <span className={styles.rhythmHealthLegendItem}>
                <i className={styles.rhythmDotIdle} aria-hidden="true" />
                {t('usage_analytics.rhythm_state_idle')}
              </span>
              <span className={styles.rhythmHealthLegendItem}>
                <i className={styles.rhythmDotUnknown} aria-hidden="true" />
                {t('usage_analytics.rhythm_state_unknown_or_future')}
              </span>
            </div>
          </div>

          {showSparseRangeHint ? (
            <div className={styles.heatmapSparseNotice} data-testid="heatmap-sparse-range-notice">
              <span className={styles.heatmapSparseNoticeLead}>
                <IconInfo size={14} aria-hidden="true" />
                <span>{t('usage_analytics.heatmap_sparse_range_hint')}</span>
              </span>
              <div className={styles.heatmapSparseNoticeActions}>
                <Button
                  type="button"
                  variant="secondary"
                  size="xs"
                  data-testid="heatmap-switch-month-btn"
                  onClick={() => usage.setFilters({ timeRange: 'this_month' })}
                >
                  {t('usage_analytics.heatmap_sparse_range_cta')}
                </Button>
                <button
                  type="button"
                  className={styles.heatmapSparseDismissBtn}
                  aria-label={t('common.close')}
                  onClick={() => setDismissedSparseKey(sparseNoticeKey)}
                >
                  <IconX size={13} aria-hidden="true" />
                </button>
              </div>
            </div>
          ) : null}

          {usage.heatmapFirstStoredMs &&
          usage.bounds &&
          usage.heatmapFirstStoredMs > usage.bounds.fromMs ? (
            <p className={styles.heatmapStorageNotice} data-testid="heatmap-first-stored-notice">
              {t('usage_analytics.heatmap_first_stored_notice', {
                time: new Intl.DateTimeFormat(i18n.language || 'en-US', {
                  year: 'numeric',
                  month: '2-digit',
                  day: '2-digit',
                  hour: '2-digit',
                  minute: '2-digit',
                  hour12: false,
                }).format(new Date(usage.heatmapFirstStoredMs)),
              })}
            </p>
          ) : null}

          {viewMode === 'dateHour' ? (
            rhythmCubeError && !rhythmCubeLoaded ? (
              <div className={styles.chartEmptyInline} data-testid="rhythm-cube-error">
                <span>{t('usage_analytics.error_title')}</span>
                <span>{rhythmCubeError}</span>
                <Button type="button" variant="secondary" size="xs" onClick={usage.refresh}>
                  {t('common.retry')}
                </Button>
              </div>
            ) : rhythmCubeLoading && !rhythmCubeLoaded ? (
              <ChartCardSkeleton
                variant="matrix"
                height={220}
                label={t('common.loading')}
                testId="rhythm-date-grid-skeleton"
              />
            ) : usage.rhythmDateGrid ? (
              <RhythmDateGridChart
                grid={usage.rhythmDateGrid}
                metric={effectiveMetric}
                pricingUnavailable={pricingUnavailable}
                selectedBucketMs={selectedBucketMs}
                onSelectBucketMs={handleSelectBucketMs}
              />
            ) : null
          ) : showLegacyWeekdayChart ? (
            <UsageHeatmapChart
              firstStoredMs={usage.heatmapFirstStoredMs}
              metric={usage.heatmapMetric}
              points={usage.heatmap}
              rangeContext={usage.heatmapRangeContext}
              scaleMode={usage.heatmapScaleMode}
              selectedCell={
                usage.heatmapDataStale
                  ? null
                  : usage.selectedHeatmapCell ??
                    (selectedBucket
                      ? { weekday: selectedBucket.weekday, hour: selectedBucket.hour }
                      : null)
              }
              onSelect={usage.heatmapDataStale ? () => undefined : handleSelectWeekdayCell}
            />
          ) : rhythmCubeError && !rhythmCubeLoaded ? (
            <div className={styles.chartEmptyInline} data-testid="rhythm-cube-error">
              <span>{t('usage_analytics.error_title')}</span>
              <span>{rhythmCubeError}</span>
              <Button type="button" variant="secondary" size="xs" onClick={usage.refresh}>
                {t('common.retry')}
              </Button>
            </div>
          ) : rhythmCubeLoading && !rhythmCubeLoaded ? (
            <ChartCardSkeleton
              variant="matrix"
              height={320}
              label={t('common.loading')}
              testId="rhythm-weekday-skeleton"
            />
          ) : (
            <RhythmWeekdayExtendedChart
              cells={usage.rhythmWeekdayExtended ?? []}
              metric={effectiveMetric}
              pricingUnavailable={pricingUnavailable}
              selectedCell={
                usage.selectedHeatmapCell ??
                (selectedBucket
                  ? { weekday: selectedBucket.weekday, hour: selectedBucket.hour }
                  : null)
              }
              onSelect={handleSelectWeekdayCell}
            />
          )}

          {rhythmCubeError && !rhythmCubeLoaded ? (
            <div className={styles.rhythmEmbeddedSection} data-testid="rhythm-coaxial-error">
              <div className={styles.chartEmptyInline}>
                <span>{t('usage_analytics.rhythm_coaxial_title')}</span>
                <span>{rhythmCubeError}</span>
                <Button type="button" variant="secondary" size="xs" onClick={usage.refresh}>
                  {t('common.retry')}
                </Button>
              </div>
            </div>
          ) : rhythmCubeLoading && !rhythmCubeLoaded ? (
            <div className={styles.rhythmEmbeddedSection}>
              <ChartCardSkeleton
                variant="chart"
                height={200}
                label={t('common.loading')}
                testId="rhythm-coaxial-skeleton"
              />
            </div>
          ) : coaxialBuckets.length > 0 ? (
            <RhythmCoaxialChart
              embedded
              buckets={coaxialBuckets}
              tokenScope={usage.anatomyScope}
              pricingUnavailable={pricingUnavailable}
              selectedBucketMs={selectedBucketMs}
              onSelectBucketMs={handleSelectBucketMs}
            />
          ) : null}
        </section>

        <aside
          ref={inspectorColRef}
          className={styles.rhythmInspectorCol}
          data-testid="rhythm-inspector-col"
        >
          {selectedBucket ? (
            <RhythmBucketDetailPanel
              bucket={selectedBucket}
              cubeRows={usage.filteredCubeRows}
              cubeDims={usage.cube?.dims}
              windowBounds={rhythmWindowBounds}
              activeFilters={usage.filters}
              credentialDisplayContext={usage.credentialDisplayContext}
              pricingUnavailable={pricingUnavailable}
              tokenScope={usage.anatomyScope}
              fromTimelineSlot={viewMode === 'weekdayHour'}
              siblingBuckets={matchingSiblingBuckets}
              onSelectSiblingBucket={(ms) => handleSelectBucketMs(ms)}
              onClear={() => handleSelectBucketMs(null)}
            />
          ) : heatmapFresh && usage.selectedHeatmapCell ? (
            <HeatmapDetailPanel
              activeFilters={usage.filters}
              bounds={usage.bounds}
              credentialDisplayContext={usage.credentialDisplayContext}
              dateCoverage={usage.heatmapDateCoverage}
              dateError={usage.heatmapDateError}
              metric={usage.heatmapMetric}
              timeZone={displayTimeZone}
              dateLoading={usage.heatmapDateLoading}
              dateLoaded={usage.heatmapDateLoaded}
              dateOptions={usage.heatmapDateOptions}
              detail={usage.heatmapDetail}
              detailPricingUnavailable={usage.heatmapDetailPricingUnavailable}
              firstStoredMs={usage.heatmapFirstStoredMs}
              rangeContext={usage.heatmapRangeContext}
              selectedCell={usage.selectedHeatmapCell}
              selectedDateKey={usage.selectedHeatmapDateKey}
              onClear={() => handleSelectWeekdayCell(null)}
              onSelectDate={usage.selectHeatmapDate}
            />
          ) : (
            <HeatmapHighlightsPanel
              compact
              activeMetric={effectiveMetric}
              highlights={
                heatmapFresh
                  ? usage.heatmapHighlights
                  : { requestPeaks: [], costPeaks: [], failureRisks: [] }
              }
              cubeItems={activeFocusItems}
              hasCubeActivity={hasCubeActivity}
              selectedCell={heatmapFresh ? usage.selectedHeatmapCell : null}
              selectedBucketMs={selectedBucketMs}
              timeZone={displayTimeZone}
              onSelect={heatmapFresh ? handleSelectWeekdayCell : () => undefined}
              onSelectBucketMs={(ms) => handleSelectBucketMs(ms)}
            />
          )}
        </aside>
      </div>
    </div>
  );
}
