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
import { RhythmYearGridChart } from '../charts/RhythmYearGridChart';
import { heatmapScaleOptions } from '../model/displayHelpers';
import {
  adaptLegacyHeatmapToWeekdayCells,
  buildRhythmYearGrid,
  computeRhythmHighlightsForMetric,
  isLegacyHeatmapMetric,
  mergeRhythmActiveSessionsIntoBuckets,
  mergeRhythmActiveSessionsIntoDateGrid,
  mergeRhythmActiveSessionsIntoWeekdayGrid,
  type RhythmExtendedMetricKey,
  type RhythmViewMode,
  type RhythmYearSelection,
} from '../model/rhythmModel';
import type { UsageHeatmapCellSelection, UsageHeatmapScaleMode } from '../model/types';
import {
  MAX_RHYTHM_ACTIVE_SESSIONS_SPAN_MS,
  useRhythmEnhancements,
  type RhythmEnhancementsCache,
} from '../hooks/useRhythmEnhancements';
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
  'activeSessions',
];

export interface HeatmapTabProps {
  usage: UseUsageAnalyticsReturn;
  pricingUnavailable: boolean;
  manualViewMode?: RhythmViewMode | null;
  onManualViewModeChange?: (mode: RhythmViewMode | null) => void;
  yearSelection?: RhythmYearSelection;
  onYearSelectionChange?: (value: RhythmYearSelection) => void;
  extendedMetricOverride?: RhythmExtendedMetricKey | null;
  onExtendedMetricOverrideChange?: (metric: RhythmExtendedMetricKey | null) => void;
  enhancementsCache?: RhythmEnhancementsCache;
}

export function HeatmapTab({
  usage,
  pricingUnavailable,
  manualViewMode: controlledManualViewMode,
  onManualViewModeChange,
  yearSelection: controlledYearSelection,
  onYearSelectionChange,
  extendedMetricOverride: controlledExtendedMetricOverride,
  onExtendedMetricOverrideChange,
  enhancementsCache,
}: HeatmapTabProps) {
  const { t, i18n } = useTranslation();
  const [dismissedSparseKey, setDismissedSparseKey] = useState<string | null>(null);
  const lastInspectorTriggerRef = useRef<HTMLElement | null>(null);
  const inspectorColRef = useRef<HTMLElement | null>(null);
  const moreMetricMenuRef = useRef<HTMLDivElement | null>(null);
  const moreMetricTriggerRef = useRef<HTMLButtonElement | null>(null);
  const [moreMetricOpen, setMoreMetricOpen] = useState(false);
  const [localManualViewMode, setLocalManualViewMode] = useState<RhythmViewMode | null>(null);
  const [localExtendedMetricOverride, setLocalExtendedMetricOverride] =
    useState<RhythmExtendedMetricKey | null>(null);
  const manualViewMode =
    controlledManualViewMode !== undefined ? controlledManualViewMode : localManualViewMode;
  const setManualViewMode = onManualViewModeChange ?? setLocalManualViewMode;
  const extendedMetricOverride =
    controlledExtendedMetricOverride !== undefined
      ? controlledExtendedMetricOverride
      : localExtendedMetricOverride;
  const setExtendedMetricOverride =
    onExtendedMetricOverrideChange ?? setLocalExtendedMetricOverride;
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

  const rangeKey = `${usage.filters.timeRange}:${JSON.stringify(usage.filters.customRange ?? null)}`;
  const [prevRangeKey, setPrevRangeKey] = useState(rangeKey);
  if (prevRangeKey !== rangeKey) {
    setPrevRangeKey(rangeKey);
    if (controlledManualViewMode === undefined && localManualViewMode !== null) {
      setLocalManualViewMode(null);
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

  const displayTimeZone =
    usage.cube?.window.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

  const activeSessionsSupported =
    viewMode !== 'year' &&
    activeGranularity !== 'week' &&
    Boolean(
      rhythmWindowBounds &&
        rhythmWindowBounds.toMs > rhythmWindowBounds.fromMs &&
        rhythmWindowBounds.toMs - rhythmWindowBounds.fromMs <= MAX_RHYTHM_ACTIVE_SESSIONS_SPAN_MS
    );

  const requestedActiveSessions =
    activeSessionsSupported && (extendedMetricOverride ?? usage.heatmapMetric) === 'activeSessions';

  const enhancements = useRhythmEnhancements(
    usage,
    viewMode,
    requestedActiveSessions,
    displayTimeZone,
    rhythmWindowBounds,
    activeGranularity,
    {
      cache: enhancementsCache,
      yearSelection: controlledYearSelection,
      onYearSelectionChange,
    }
  );
  const yearPricingUnavailable = Boolean(
    enhancements.yearResponse?.pricing?.pricing_unavailable
  );
  const effectivePricingUnavailable =
    viewMode === 'year' ? yearPricingUnavailable : pricingUnavailable;

  const effectiveMetric: RhythmExtendedMetricKey = useMemo(() => {
    const raw = extendedMetricOverride ?? usage.heatmapMetric;
    if (effectivePricingUnavailable && isCostMetric(raw)) {
      return 'requestCount';
    }
    if (raw === 'activeSessions' && !activeSessionsSupported) {
      return effectivePricingUnavailable && isCostMetric(usage.heatmapMetric)
        ? 'requestCount'
        : usage.heatmapMetric;
    }
    if (viewMode === 'weekdayHour' && activeGranularity !== 'hour' && !isLegacyHeatmapMetric(raw)) {
      return effectivePricingUnavailable && isCostMetric(usage.heatmapMetric)
        ? 'requestCount'
        : usage.heatmapMetric;
    }
    return raw;
  }, [
    activeGranularity,
    activeSessionsSupported,
    effectivePricingUnavailable,
    extendedMetricOverride,
    usage.heatmapMetric,
    viewMode,
  ]);

  const selectionResetKey = [
    viewMode,
    ...(viewMode === 'year'
      ? [
          String(enhancements.yearSelection),
          enhancements.yearBounds.fromMs,
          enhancements.yearBounds.toMs,
        ]
      : [
          usage.filters.granularity,
          usage.filters.timeRange,
          usage.bounds?.fromMs ?? 0,
          usage.bounds?.toMs ?? 0,
        ]),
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
      { id: 'year', label: t('usage_analytics.rhythm_view_year') },
    ],
    [t, usage.rhythmDateGrid?.mode]
  );

  const yearSelectorItems = useMemo<ReadonlyArray<SegmentedTabItem<string>>>(() => {
    const nowYearStr = new Intl.DateTimeFormat('en-US', {
      timeZone: displayTimeZone,
      year: 'numeric',
    }).format(new Date());
    const currentYear = Number(nowYearStr) || new Date().getUTCFullYear();
    const earliestMs =
      enhancements.yearResponse?.first_stored_ms ?? usage.heatmapFirstStoredMs ?? null;
    let earliestYear = currentYear;
    if (earliestMs && Number.isFinite(earliestMs) && earliestMs > 0) {
      const earliestYearStr = new Intl.DateTimeFormat('en-US', {
        timeZone: displayTimeZone,
        year: 'numeric',
      }).format(new Date(earliestMs));
      const parsed = Number(earliestYearStr);
      if (Number.isFinite(parsed) && parsed <= currentYear) {
        earliestYear = Math.max(currentYear - 4, parsed);
      }
    }
    const items: SegmentedTabItem<string>[] = [
      { id: 'rolling365', label: t('usage_analytics.rhythm_year_rolling_365') },
    ];
    for (let y = currentYear; y >= earliestYear; y -= 1) {
      items.push({ id: String(y), label: String(y) });
    }
    return items;
  }, [displayTimeZone, enhancements.yearResponse?.first_stored_ms, t, usage.heatmapFirstStoredMs]);
  const primaryMetricItems = useMemo<ReadonlyArray<SegmentedTabItem<RhythmExtendedMetricKey>>>(
    () =>
      PRIMARY_RHYTHM_METRICS.map((key) => ({
        id: key,
        label: t(`usage_analytics.rhythm_metric_${key}`),
        disabled: effectivePricingUnavailable && isCostMetric(key),
      })),
    [effectivePricingUnavailable, t]
  );

  const secondaryMetricOptions = useMemo(
    () =>
      SECONDARY_RHYTHM_METRICS.filter(
        (key) =>
          !(effectivePricingUnavailable && isCostMetric(key)) &&
          !(key === 'activeSessions' && !activeSessionsSupported)
      ).map((key) => ({
        value: key,
        label: t(`usage_analytics.rhythm_metric_${key}`),
      })),
    [activeSessionsSupported, effectivePricingUnavailable, t]
  );
  const isSecondaryMetricActive = SECONDARY_RHYTHM_METRICS.includes(effectiveMetric);

  const handleMetricChange = useCallback(
    (metric: RhythmExtendedMetricKey) => {
      if (effectivePricingUnavailable && isCostMetric(metric)) return;
      if (metric === 'activeSessions' && !activeSessionsSupported) return;
      if (isLegacyHeatmapMetric(metric)) {
        setExtendedMetricOverride(null);
        usage.setHeatmapMetric(metric);
      } else {
        setExtendedMetricOverride(metric);
        // When Cube granularity is daily/weekly, hourly weekday grid cannot render Cube-only metrics;
        // switch cleanly to the Daily Calendar view where daily extended metrics are exact.
        if (viewMode === 'weekdayHour' && activeGranularity !== 'hour' && usage.rhythmDateGrid) {
          setManualViewMode('dateHour');
        }
      }
    },
    [
      activeGranularity,
      activeSessionsSupported,
      effectivePricingUnavailable,
      setExtendedMetricOverride,
      setManualViewMode,
      usage,
      viewMode,
    ]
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
  const legacyWeekdayCells = useMemo(() => {
    if (!usage.heatmapLoaded || usage.error) return [];
    return adaptLegacyHeatmapToWeekdayCells(usage.heatmap, {
      rangeContext: usage.heatmapRangeContext,
      firstStoredMs: usage.heatmapFirstStoredMs,
      pricingUnavailable,
    });
  }, [
    pricingUnavailable,
    usage.error,
    usage.heatmap,
    usage.heatmapFirstStoredMs,
    usage.heatmapLoaded,
    usage.heatmapRangeContext,
  ]);
  const activeSessionCounts =
    effectiveMetric === 'activeSessions' ? enhancements.sessionCounts : null;
  const activeSessionCoverage =
    effectiveMetric === 'activeSessions'
      ? (enhancements.sessionResponse?.session_coverage ?? null)
      : null;
  const effectiveYearCoverageStartMs =
    enhancements.yearResponse?.coverage_start_ms ??
    enhancements.yearResponse?.first_stored_ms ??
    usage.heatmapFirstStoredMs ??
    null;

  const yearGrid = useMemo(() => {
    if (
      viewMode !== 'year' ||
      !enhancements.yearResponse ||
      enhancements.yearResponse.degraded_reason
    ) {
      return null;
    }
    return buildRhythmYearGrid(enhancements.yearResponse.days ?? [], enhancements.yearBounds, {
      timeZone: displayTimeZone,
      firstStoredMs: effectiveYearCoverageStartMs,
      preCubeDeletedHistory: Boolean(enhancements.yearResponse.pre_cube_deleted_history),
      pricingUnavailable: yearPricingUnavailable,
      tokenScope: usage.anatomyScope,
      sessionCounts: null,
    });
  }, [
    displayTimeZone,
    effectiveYearCoverageStartMs,
    enhancements.yearBounds,
    enhancements.yearResponse,
    usage.anatomyScope,
    viewMode,
    yearPricingUnavailable,
  ]);

  const coaxialBuckets = useMemo(() => {
    if (viewMode === 'year') {
      return yearGrid?.coaxialBuckets ?? [];
    }
    return mergeRhythmActiveSessionsIntoBuckets(
      usage.rhythmCoaxialBuckets ?? [],
      activeSessionCounts,
      activeSessionCoverage
    );
  }, [activeSessionCounts, activeSessionCoverage, usage.rhythmCoaxialBuckets, viewMode, yearGrid]);

  const mergedDateGrid = useMemo(
    () =>
      mergeRhythmActiveSessionsIntoDateGrid(
        usage.rhythmDateGrid ?? null,
        activeSessionCounts,
        activeSessionCoverage
      ),
    [activeSessionCounts, activeSessionCoverage, usage.rhythmDateGrid]
  );

  const mergedWeekdayExtended = useMemo(
    () =>
      mergeRhythmActiveSessionsIntoWeekdayGrid(
        usage.rhythmWeekdayExtended ?? [],
        usage.rhythmCoaxialBuckets ?? [],
        activeSessionCounts,
        activeSessionCoverage
      ),
    [
      activeSessionCounts,
      activeSessionCoverage,
      usage.rhythmCoaxialBuckets,
      usage.rhythmWeekdayExtended,
    ]
  );
  const effectiveWeekdayCells = useMemo(() => {
    if (activeGranularity === 'hour' && mergedWeekdayExtended.length > 0) {
      if (hasCubeWeekdayActive || legacyWeekdayCells.length === 0) {
        return mergedWeekdayExtended;
      }
    }
    if (legacyWeekdayCells.length > 0 && isLegacyHeatmapMetric(effectiveMetric)) {
      return legacyWeekdayCells;
    }
    return mergedWeekdayExtended;
  }, [
    activeGranularity,
    effectiveMetric,
    hasCubeWeekdayActive,
    legacyWeekdayCells,
    mergedWeekdayExtended,
  ]);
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
    () =>
      computeRhythmHighlightsForMetric(
        coaxialBuckets,
        effectiveMetric,
        effectivePricingUnavailable
      ),
    [coaxialBuckets, effectiveMetric, effectivePricingUnavailable]
  );
  const hasCubeActivity = useMemo(
    () => coaxialBuckets.some((b) => b.calls > 0),
    [coaxialBuckets]
  );

  const isInitialLoading = Boolean(
    usage.loading &&
      !usage.heatmapLoaded &&
      !rhythmCubeLoaded &&
      !usage.error &&
      !rhythmCubeError &&
      !usage.isTransitioning
  );

  const formatNoticeTime = useCallback(
    (ms: number) =>
      new Intl.DateTimeFormat(i18n.language || 'en-US', {
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      }).format(new Date(ms)),
    [i18n.language]
  );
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
        legacySummary={viewMode !== 'year' && heatmapFresh ? usage.summary : null}
        legacyHeatmap={viewMode !== 'year' && heatmapFresh ? usage.heatmap : []}
        granularity={viewMode === 'year' ? 'day' : activeGranularity}
        pricingUnavailable={effectivePricingUnavailable}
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
              {viewMode === 'weekdayHour' ? (
                <>
                  <span className={styles.rhythmBarDivider} aria-hidden="true" />
                  <div className={styles.rhythmYearSelector} data-testid="rhythm-scale-selector">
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
                  </div>
                </>
              ) : null}
              {viewMode === 'year' ? (
                <>
                  <span className={styles.rhythmBarDivider} aria-hidden="true" />
                  <div className={styles.rhythmYearSelector} data-testid="rhythm-year-selector">
                    <SegmentedTabs<string>
                      ariaLabel={t('usage_analytics.rhythm_year_selector_aria')}
                      items={yearSelectorItems}
                      activeTab={String(enhancements.yearSelection)}
                      onChange={(next) => {
                        const parsed: RhythmYearSelection =
                          next === 'rolling365' ? 'rolling365' : Number(next);
                        enhancements.setYearSelection(parsed);
                      }}
                      variant="joined"
                      roleMode="group"
                      size="sm"
                      responsiveFullWidth={false}
                    />
                  </div>
                </>
              ) : null}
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

          {viewMode !== 'year' &&
          usage.heatmapFirstStoredMs &&
          usage.bounds &&
          usage.heatmapFirstStoredMs > usage.bounds.fromMs ? (
            <p className={styles.heatmapStorageNotice} data-testid="heatmap-first-stored-notice">
              {t('usage_analytics.heatmap_first_stored_notice', {
                time: formatNoticeTime(usage.heatmapFirstStoredMs),
              })}
            </p>
          ) : null}

          {viewMode === 'year' &&
          enhancements.yearResponse?.degraded_reason === 'unsupported_event_filters' ? (
            <div
              className={`${styles.rhythmNoticeBanner} ${styles.rhythmNoticeWarn}`}
              data-testid="rhythm-year-unsupported-filters-notice"
            >
              <span className={styles.rhythmNoticeLead}>
                <IconInfo size={14} aria-hidden="true" />
                <span>{t('usage_analytics.rhythm_year_unsupported_filters')}</span>
              </span>
              <Button
                type="button"
                variant="secondary"
                size="xs"
                data-testid="rhythm-year-clear-filters-btn"
                onClick={() => {
                  const unsupported = new Set(
                    enhancements.yearResponse?.unsupported_filters ?? []
                  );
                  const patch: Partial<typeof usage.filters> = {};
                  if (unsupported.size === 0 || unsupported.has('search_query')) {
                    patch.searchQuery = '';
                  }
                  if (unsupported.size === 0 || unsupported.has('client_categories')) {
                    patch.clientCategory = 'all';
                  }
                  if (unsupported.size === 0 || unsupported.has('min_latency_ms')) {
                    patch.minLatencyMs = 'all';
                  }
                  if (unsupported.size === 0 || unsupported.has('cache_status')) {
                    patch.cacheStatus = 'all';
                  }
                  if (unsupported.size === 0 || unsupported.has('credential_scope')) {
                    patch.credential = 'all';
                  }
                  usage.setFilters(patch);
                }}
              >
                {t('usage_analytics.rhythm_year_clear_filters')}
              </Button>
            </div>
          ) : null}

          {viewMode === 'year' &&
          enhancements.yearResponse?.degraded_reason === 'unsupported_timezone_offset' ? (
            <div
              className={`${styles.rhythmNoticeBanner} ${styles.rhythmNoticeWarn}`}
              data-testid="rhythm-year-unsupported-timezone-notice"
            >
              <span className={styles.rhythmNoticeLead}>
                <IconInfo size={14} aria-hidden="true" />
                <span>{t('usage_analytics.rhythm_year_unsupported_timezone')}</span>
              </span>
            </div>
          ) : null}

          {viewMode === 'year' &&
          enhancements.yearResponse?.degraded_reason === 'cube_not_ready' ? (
            <div
              className={styles.rhythmNoticeBanner}
              data-testid="rhythm-year-cube-not-ready-notice"
            >
              <span className={styles.rhythmNoticeLead}>
                <IconInfo size={14} aria-hidden="true" />
                <span>{t('usage_analytics.rhythm_year_cube_not_ready')}</span>
              </span>
              <Button type="button" variant="secondary" size="xs" onClick={enhancements.retryYear}>
                {t('common.retry')}
              </Button>
            </div>
          ) : null}

          {viewMode === 'year' &&
          enhancements.yearResponse &&
          !enhancements.yearResponse.degraded_reason &&
          enhancements.yearResponse.pre_cube_deleted_history ? (
            <div
              className={styles.rhythmNoticeBanner}
              data-testid="rhythm-year-partial-coverage-notice"
            >
              <span className={styles.rhythmNoticeLead}>
                <IconInfo size={14} aria-hidden="true" />
                <span>
                  {t('usage_analytics.rhythm_year_partial_coverage_note', {
                    time: effectiveYearCoverageStartMs
                      ? formatNoticeTime(effectiveYearCoverageStartMs)
                      : '—',
                  })}
                </span>
              </span>
            </div>
          ) : null}
          {viewMode === 'year' && enhancements.yearFailure && yearGrid ? (
            <div
              className={`${styles.rhythmNoticeBanner} ${styles.rhythmNoticeWarn}`}
              data-testid="rhythm-year-refresh-error"
            >
              <span className={styles.rhythmNoticeLead}>
                <IconInfo size={14} aria-hidden="true" />
                <span>{t('usage_analytics.error_title')}</span>
              </span>
              <Button type="button" variant="secondary" size="xs" onClick={enhancements.retryYear}>
                {t('common.retry')}
              </Button>
            </div>
          ) : null}
          {effectiveMetric === 'activeSessions' && enhancements.sessionsLoading ? (
            <div className={styles.rhythmNoticeBanner} data-testid="rhythm-sessions-loading">
              <span>{t('usage_analytics.rhythm_sessions_loading')}</span>
            </div>
          ) : effectiveMetric === 'activeSessions' && enhancements.sessionsFailure ? (
            <div
              className={`${styles.rhythmNoticeBanner} ${styles.rhythmNoticeWarn}`}
              data-testid="rhythm-sessions-error"
            >
              <span className={styles.rhythmNoticeLead}>
                <IconInfo size={14} aria-hidden="true" />
                <span>
                  {enhancements.sessionsFailure === 'preparing'
                    ? t('usage_analytics.rhythm_sessions_error_preparing')
                    : enhancements.sessionsFailure === 'budget'
                      ? t('usage_analytics.rhythm_sessions_error_budget')
                      : t('usage_analytics.rhythm_sessions_error_generic')}
                </span>
              </span>
              {enhancements.sessionsFailure !== 'budget' ? (
                <Button
                  type="button"
                  variant="secondary"
                  size="xs"
                  onClick={enhancements.retrySessions}
                >
                  {t('common.retry')}
                </Button>
              ) : null}
            </div>
          ) : effectiveMetric === 'activeSessions' &&
            enhancements.sessionResponse?.session_coverage?.is_truncated_by_retention ? (
            <div
              className={styles.rhythmNoticeBanner}
              data-testid="rhythm-sessions-coverage-notice"
            >
              <span className={styles.rhythmNoticeLead}>
                <IconInfo size={14} aria-hidden="true" />
                <span>
                  {t('usage_analytics.rhythm_sessions_truncated_note', {
                    time: enhancements.sessionResponse.session_coverage.retention_start_ms
                      ? formatNoticeTime(
                          enhancements.sessionResponse.session_coverage.retention_start_ms
                        )
                      : '—',
                  })}
                </span>
              </span>
            </div>
          ) : effectiveMetric === 'activeSessions' &&
            (enhancements.sessionResponse?.session_coverage?.unattributed_requests ?? 0) > 0 ? (
            <div
              className={styles.rhythmNoticeBanner}
              data-testid="rhythm-sessions-coverage-notice"
            >
              <span className={styles.rhythmNoticeLead}>
                <IconInfo size={14} aria-hidden="true" />
                <span>
                  {t('usage_analytics.rhythm_sessions_unattributed_note', {
                    count: enhancements.sessionResponse?.session_coverage?.unattributed_requests ?? 0,
                  })}
                </span>
              </span>
            </div>
          ) : null}

          {viewMode === 'year' ? (
            enhancements.yearLoading && !yearGrid ? (
              <ChartCardSkeleton
                variant="matrix"
                height={220}
                label={t('common.loading')}
                testId="rhythm-year-grid-skeleton"
              />
            ) : enhancements.yearFailure && !yearGrid ? (
              <div className={styles.chartEmptyInline} data-testid="rhythm-year-error">
                <span>{t('usage_analytics.error_title')}</span>
                <Button type="button" variant="secondary" size="xs" onClick={enhancements.retryYear}>
                  {t('common.retry')}
                </Button>
              </div>
            ) : yearGrid ? (
              <RhythmYearGridChart
                grid={yearGrid}
                metric={effectiveMetric}
                pricingUnavailable={yearPricingUnavailable}
                selectedBucketMs={selectedBucketMs}
                onSelectBucketMs={handleSelectBucketMs}
              />
            ) : null
          ) : viewMode === 'dateHour' ? (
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
            ) : mergedDateGrid ? (
              <RhythmDateGridChart
                grid={mergedDateGrid}
                metric={effectiveMetric}
                pricingUnavailable={pricingUnavailable}
                selectedBucketMs={selectedBucketMs}
                onSelectBucketMs={handleSelectBucketMs}
              />
            ) : null
          ) : rhythmCubeError && !rhythmCubeLoaded && effectiveWeekdayCells.length === 0 ? (
            <div className={styles.chartEmptyInline} data-testid="rhythm-cube-error">
              <span>{t('usage_analytics.error_title')}</span>
              <span>{rhythmCubeError}</span>
              <Button type="button" variant="secondary" size="xs" onClick={usage.refresh}>
                {t('common.retry')}
              </Button>
            </div>
          ) : (rhythmCubeLoading && !rhythmCubeLoaded && effectiveWeekdayCells.length === 0) ||
            (effectiveWeekdayCells.length === 0 && usage.loading && !usage.heatmapLoaded) ? (
            <ChartCardSkeleton
              variant="matrix"
              height={344}
              label={t('common.loading')}
              testId="rhythm-weekday-skeleton"
            />
          ) : (
            <RhythmWeekdayExtendedChart
              cells={effectiveWeekdayCells}
              metric={effectiveMetric}
              scaleMode={usage.heatmapScaleMode}
              pricingUnavailable={pricingUnavailable}
              selectedCell={
                usage.heatmapDataStale && !hasCubeWeekdayActive
                  ? null
                  : usage.selectedHeatmapCell ??
                    (selectedBucket
                      ? { weekday: selectedBucket.weekday, hour: selectedBucket.hour }
                      : null)
              }
              onSelect={
                usage.heatmapDataStale && !hasCubeWeekdayActive
                  ? () => undefined
                  : handleSelectWeekdayCell
              }
            />
          )}

          {viewMode === 'year' ? (
            enhancements.yearLoading && !yearGrid ? (
              <div className={styles.rhythmEmbeddedSection}>
                <ChartCardSkeleton
                  variant="chart"
                  height={200}
                  label={t('common.loading')}
                  testId="rhythm-coaxial-skeleton"
                />
              </div>
            ) : yearGrid && coaxialBuckets.length > 0 ? (
              <RhythmCoaxialChart
                embedded
                buckets={coaxialBuckets}
                tokenScope={usage.anatomyScope}
                pricingUnavailable={effectivePricingUnavailable}
                selectedBucketMs={selectedBucketMs}
                onSelectBucketMs={handleSelectBucketMs}
              />
            ) : null
          ) : rhythmCubeError && !rhythmCubeLoaded ? (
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
              cubeRows={viewMode === 'year' ? [] : usage.filteredCubeRows}
              cubeDims={usage.cube?.dims}
              windowBounds={viewMode === 'year' ? enhancements.yearBounds : rhythmWindowBounds}
              activeFilters={usage.filters}
              credentialDisplayContext={usage.credentialDisplayContext}
              pricingUnavailable={effectivePricingUnavailable}
              tokenScope={usage.anatomyScope}
              fromTimelineSlot={viewMode === 'weekdayHour'}
              hideContributors={viewMode === 'year'}
              siblingBuckets={matchingSiblingBuckets}
              onSelectSiblingBucket={(ms) => handleSelectBucketMs(ms)}
              onClear={() => handleSelectBucketMs(null)}
            />
          ) : viewMode !== 'year' && heatmapFresh && usage.selectedHeatmapCell ? (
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
                viewMode !== 'year' && heatmapFresh
                  ? usage.heatmapHighlights
                  : { requestPeaks: [], costPeaks: [], failureRisks: [] }
              }
              cubeItems={activeFocusItems}
              hasCubeActivity={hasCubeActivity}
              selectedCell={viewMode !== 'year' && heatmapFresh ? usage.selectedHeatmapCell : null}
              selectedBucketMs={selectedBucketMs}
              timeZone={displayTimeZone}
              onSelect={viewMode !== 'year' && heatmapFresh ? handleSelectWeekdayCell : () => undefined}
              onSelectBucketMs={(ms) => handleSelectBucketMs(ms)}
            />
          )}
        </aside>
      </div>
    </div>
  );
}
