import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { ComposeOption } from 'echarts/core';
import type { BarSeriesOption, LineSeriesOption, ScatterSeriesOption } from 'echarts/charts';
import type {
  AxisPointerComponentOption,
  GridComponentOption,
  LegendComponentOption,
  MarkLineComponentOption,
  TitleComponentOption,
  TooltipComponentOption,
} from 'echarts/components';
import { EChartsView } from '@/components/charts/EChartsView';
import { EmptyState } from '@/components/ui/EmptyState';
import { SegmentedTabs, type SegmentedTabItem } from '@/components/ui/SegmentedTabs';
import type {
  AnalyticsTelemetryBucket,
  AnalyticsTelemetryResponse,
  AnalyticsTelemetryScatterPoint,
  AnalyticsTpsMode,
} from '@/services/api/usageService';
import { useThemeStore } from '@/stores';
import { getDataPalette, hexToRgba } from '@/utils/dataPalette';
import { formatCompactNumber, formatDurationMs, UNAVAILABLE_COST_DISPLAY } from '@/utils/usage';
import { formatLocalBucketLabel } from '../model/filters';
import type { UsageAnalyticsResolvedGranularity, UsagePerformanceView } from '../model/types';
import {
  escapeHtml,
  getTooltipOption,
  tooltipHtml,
  tooltipRowHtml,
  useUsageChartTheme,
} from './chartTheme';
import styles from '../UsageAnalyticsPage.module.scss';
import panelStyles from '../components/PerformancePanels.module.scss';

type PerformanceChartOption = ComposeOption<
  | BarSeriesOption
  | LineSeriesOption
  | ScatterSeriesOption
  | AxisPointerComponentOption
  | GridComponentOption
  | TitleComponentOption
  | TooltipComponentOption
  | LegendComponentOption
  | MarkLineComponentOption
>;

type ChartPanelMode = 'timeline' | 'scatter';
type ScatterScaleMode = 'p99' | 'all' | 'log';

interface ScatterDatum {
  value: [number, number];
  point: AnalyticsTelemetryScatterPoint;
}

interface TimelineSlot {
  bucketMs: number;
  bucket: AnalyticsTelemetryBucket | null;
}

interface BucketMetricValues {
  min: number | null;
  avg: number | null;
  max: number | null;
}

interface TrendAnomalySummary {
  tone: 'steady' | 'warn';
  text: string;
}

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
const MAX_HOUR_GAP_SLOTS = 744;
const MAX_DAY_GAP_SLOTS = 366;

const isFiniteNumber = (value: number | null | undefined): value is number =>
  typeof value === 'number' && Number.isFinite(value);

const computePercentile = (values: number[], p: number): number => {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.ceil((p / 100) * sorted.length) - 1;
  const idx = Math.max(0, Math.min(sorted.length - 1, rank));
  return sorted[idx];
};

const readScatterPoint = (raw: unknown): AnalyticsTelemetryScatterPoint | null => {
  if (!raw || typeof raw !== 'object' || !('data' in raw)) return null;
  const data = raw.data;
  if (!data || typeof data !== 'object' || !('point' in data)) return null;
  const pt = data.point;
  if (!pt || typeof pt !== 'object' || !('ttft_ms' in pt) || !('latency_ms' in pt)) return null;
  return pt as AnalyticsTelemetryScatterPoint;
};

const readAxisDatum = (
  raw: unknown
): { axisValueLabel?: string; dataIndex?: number; seriesName?: string; value?: number | null } => {
  if (!raw || typeof raw !== 'object') return {};
  return {
    axisValueLabel:
      'axisValueLabel' in raw && typeof raw.axisValueLabel === 'string'
        ? raw.axisValueLabel
        : undefined,
    dataIndex:
      'dataIndex' in raw && typeof raw.dataIndex === 'number' ? raw.dataIndex : undefined,
    seriesName:
      'seriesName' in raw && typeof raw.seriesName === 'string' ? raw.seriesName : undefined,
    value: 'value' in raw && typeof raw.value === 'number' ? raw.value : null,
  };
};

const readBucketMetric = (
  bucket: AnalyticsTelemetryBucket,
  metric: 'ttft' | 'latency' | 'tps',
  useLegacyP50: boolean
): BucketMetricValues => {
  if (metric === 'ttft') {
    return {
      min: isFiniteNumber(bucket.ttft_min_ms) ? bucket.ttft_min_ms : null,
      avg: useLegacyP50
        ? isFiniteNumber(bucket.ttft_p50_ms)
          ? bucket.ttft_p50_ms
          : null
        : isFiniteNumber(bucket.ttft_avg_ms)
          ? bucket.ttft_avg_ms
          : null,
      max: useLegacyP50
        ? isFiniteNumber(bucket.ttft_p95_ms)
          ? bucket.ttft_p95_ms
          : null
        : isFiniteNumber(bucket.ttft_max_ms)
          ? bucket.ttft_max_ms
          : null,
    };
  }
  if (metric === 'latency') {
    return {
      min: isFiniteNumber(bucket.latency_min_ms) ? bucket.latency_min_ms : null,
      avg: useLegacyP50
        ? isFiniteNumber(bucket.latency_p50_ms)
          ? bucket.latency_p50_ms
          : null
        : isFiniteNumber(bucket.latency_avg_ms)
          ? bucket.latency_avg_ms
          : null,
      max: useLegacyP50
        ? isFiniteNumber(bucket.latency_p95_ms)
          ? bucket.latency_p95_ms
          : null
        : isFiniteNumber(bucket.latency_max_ms)
          ? bucket.latency_max_ms
          : null,
    };
  }
  return {
    min: isFiniteNumber(bucket.tps_min) ? bucket.tps_min : null,
    avg: useLegacyP50
      ? isFiniteNumber(bucket.tps_p50)
        ? bucket.tps_p50
        : null
      : isFiniteNumber(bucket.tps_avg)
        ? bucket.tps_avg
        : null,
    max: useLegacyP50
      ? isFiniteNumber(bucket.tps_p95)
        ? bucket.tps_p95
        : null
      : isFiniteNumber(bucket.tps_max)
        ? bucket.tps_max
        : null,
  };
};

const expandBucketSlots = (
  buckets: AnalyticsTelemetryBucket[],
  granularity: 'hour' | 'day'
): TimelineSlot[] => {
  if (buckets.length === 0) return [];
  const sorted = [...buckets].sort((a, b) => a.bucket_ms - b.bucket_ms);
  const step = granularity === 'day' ? DAY_MS : HOUR_MS;
  const maxSlots = granularity === 'day' ? MAX_DAY_GAP_SLOTS : MAX_HOUR_GAP_SLOTS;
  const slots: TimelineSlot[] = [];

  for (let i = 0; i < sorted.length; i += 1) {
    const current = sorted[i];
    if (i > 0) {
      const prevMs = sorted[i - 1].bucket_ms;
      const delta = current.bucket_ms - prevMs;
      if (delta > step * 1.5) {
        const missingSteps = Math.floor(delta / step) - 1;
        if (missingSteps > 0 && slots.length + missingSteps + (sorted.length - i) <= maxSlots) {
          for (let s = 1; s <= missingSteps; s += 1) {
            const gapMs = prevMs + s * step;
            if (gapMs + step * 0.5 < current.bucket_ms) {
              slots.push({ bucketMs: gapMs, bucket: null });
            }
          }
        } else if (missingSteps > 0) {
          slots.push({ bucketMs: prevMs + step, bucket: null });
        }
      }
    }
    slots.push({ bucketMs: current.bucket_ms, bucket: current });
  }

  return slots;
};

const formatShortSlotTime = (bucketMs: number, granularity: 'hour' | 'day'): string => {
  const full = formatLocalBucketLabel(bucketMs, granularity);
  if (granularity === 'hour') {
    const parts = full.split(' ');
    return parts.length > 1 ? parts[parts.length - 1] : full;
  }
  return full;
};

export interface PerformanceChartProps {
  buckets: AnalyticsTelemetryBucket[];
  scatter: AnalyticsTelemetryScatterPoint[];
  summary?: AnalyticsTelemetryResponse['summary'];
  granularity: UsageAnalyticsResolvedGranularity;
  view: UsagePerformanceView;
  onViewChange: (view: UsagePerformanceView) => void;
  tpsMode: AnalyticsTpsMode;
  onTpsModeChange: (mode: AnalyticsTpsMode) => void;
  loading?: boolean;
}

export function PerformanceChart({
  buckets,
  scatter,
  summary,
  granularity,
  view,
  onViewChange,
  tpsMode,
  onTpsModeChange,
  loading = false,
}: PerformanceChartProps) {
  const { t } = useTranslation();
  const resolvedTheme = useThemeStore((state) => state.resolvedTheme);
  const chartTheme = useUsageChartTheme();
  const palette = useMemo(() => getDataPalette(resolvedTheme), [resolvedTheme]);
  const [scatterScale, setScatterScale] = useState<ScatterScaleMode>('p99');

  const panelMode: ChartPanelMode = view === 'scatter' ? 'scatter' : 'timeline';
  const resolvedGranularity: 'hour' | 'day' = granularity === 'day' ? 'day' : 'hour';

  const modeTabs = useMemo<SegmentedTabItem<ChartPanelMode>[]>(
    () => [
      { id: 'timeline', label: t('usage_analytics.telemetry_view_timeline') },
      { id: 'scatter', label: t('usage_analytics.telemetry_view_outliers') },
    ],
    [t]
  );

  const tpsModeTabs = useMemo<SegmentedTabItem<AnalyticsTpsMode>[]>(
    () => [
      { id: 'exclude_ttft', label: t('usage_analytics.telemetry_tps_exclude_ttft') },
      { id: 'include_ttft', label: t('usage_analytics.telemetry_tps_include_ttft') },
    ],
    [t]
  );

  const scatterScaleTabs = useMemo<SegmentedTabItem<ScatterScaleMode>[]>(
    () => [
      { id: 'p99', label: t('usage_analytics.telemetry_scatter_scale_p99'), testId: 'scatter-scale-p99' },
      { id: 'all', label: t('usage_analytics.telemetry_scatter_scale_all'), testId: 'scatter-scale-all' },
      { id: 'log', label: t('usage_analytics.telemetry_scatter_scale_log'), testId: 'scatter-scale-log' },
    ],
    [t]
  );

  const hasAnyAvg = useMemo(
    () =>
      buckets.some(
        (b) =>
          isFiniteNumber(b.latency_avg_ms) ||
          isFiniteNumber(b.ttft_avg_ms) ||
          isFiniteNumber(b.tps_avg)
      ),
    [buckets]
  );

  const hasAnyLegacyP50 = useMemo(
    () =>
      buckets.some(
        (b) =>
          isFiniteNumber(b.latency_p50_ms) ||
          isFiniteNumber(b.ttft_p50_ms) ||
          isFiniteNumber(b.tps_p50)
      ),
    [buckets]
  );

  const useLegacyP50 = !hasAnyAvg && hasAnyLegacyP50;

  const isEmpty = useMemo(() => {
    if (panelMode === 'scatter') return scatter.length === 0;
    if (buckets.length === 0) return true;
    return !hasAnyAvg && !hasAnyLegacyP50 && !buckets.some((b) => b.calls > 0);
  }, [buckets, hasAnyAvg, hasAnyLegacyP50, panelMode, scatter.length]);

  const isElevatedFailureBucket = (bucket: AnalyticsTelemetryBucket): boolean => {
    if (bucket.failed_calls <= 0) return false;
    if (bucket.calls > 0 && bucket.failed_calls >= bucket.calls) return true;
    const rate = bucket.calls > 0 ? bucket.failed_calls / bucket.calls : 0;
    return bucket.failed_calls >= 3 && rate >= 0.03;
  };

  const anomalySummary = useMemo<TrendAnomalySummary | null>(() => {
    if (isEmpty) return null;

    if (panelMode === 'scatter') {
      const valid = scatter.filter(
        (pt) =>
          Number.isFinite(pt.ttft_ms) &&
          Number.isFinite(pt.latency_ms) &&
          pt.ttft_ms >= 0 &&
          pt.latency_ms >= 0
      );
      if (valid.length === 0) return null;
      let failedCount = 0;
      let maxLatency = 0;
      let maxTtft = 0;
      for (const pt of valid) {
        if (pt.failed) failedCount += 1;
        if (pt.latency_ms > maxLatency) maxLatency = pt.latency_ms;
        if (pt.ttft_ms > maxTtft) maxTtft = pt.ttft_ms;
      }
      const text =
        failedCount > 0
          ? t('usage_analytics.telemetry_scatter_summary', {
              total: formatCompactNumber(valid.length),
              failed: formatCompactNumber(failedCount),
              maxLatency: formatDurationMs(maxLatency),
              maxTtft: formatDurationMs(maxTtft),
            })
          : t('usage_analytics.telemetry_scatter_summary_clean', {
              total: formatCompactNumber(valid.length),
              maxLatency: formatDurationMs(maxLatency),
              maxTtft: formatDurationMs(maxTtft),
            });
      return {
        tone: failedCount > 0 ? 'warn' : 'steady',
        text,
      };
    }

    if (buckets.length === 0) return null;

    let latSum = 0;
    let latCount = 0;
    let tpsSum = 0;
    let tpsCount = 0;
    let worstLatBucket: AnalyticsTelemetryBucket | null = null;
    let worstLatVal = -1;
    let lowestTpsBucket: AnalyticsTelemetryBucket | null = null;
    let lowestTpsVal = Number.POSITIVE_INFINITY;
    let worstFailBucket: AnalyticsTelemetryBucket | null = null;
    let worstFailScore = 0;

    for (const bucket of buckets) {
      const lat = readBucketMetric(bucket, 'latency', useLegacyP50).avg;
      const tps = readBucketMetric(bucket, 'tps', useLegacyP50).avg;

      if (lat !== null) {
        latSum += lat;
        latCount += 1;
        if (
          lat > worstLatVal ||
          (lat === worstLatVal &&
            worstLatBucket &&
            bucket.failed_calls > worstLatBucket.failed_calls)
        ) {
          worstLatVal = lat;
          worstLatBucket = bucket;
        }
      }
      if (tps !== null && tps > 0) {
        tpsSum += tps;
        tpsCount += 1;
        if (tps < lowestTpsVal) {
          lowestTpsVal = tps;
          lowestTpsBucket = bucket;
        }
      }
      if (isElevatedFailureBucket(bucket)) {
        const rate = bucket.calls > 0 ? bucket.failed_calls / bucket.calls : 1;
        const score = bucket.failed_calls * (1 + rate * 10);
        if (score > worstFailScore) {
          worstFailScore = score;
          worstFailBucket = bucket;
        }
      }
    }

    const baselineLat =
      summary && isFiniteNumber(summary.latency.avg) && !useLegacyP50
        ? summary.latency.avg
        : latCount > 0
          ? latSum / latCount
          : null;
    const baselineTps =
      summary && isFiniteNumber(summary.tps.avg) && !useLegacyP50
        ? summary.tps.avg
        : tpsCount > 0
          ? tpsSum / tpsCount
          : null;

    const parts: string[] = [];

    const hasNotableLatPeak =
      worstLatBucket !== null &&
      worstLatVal > 0 &&
      ((baselineLat !== null && baselineLat > 0 && worstLatVal >= baselineLat * 1.15) ||
        worstLatVal >= 2500 ||
        isElevatedFailureBucket(worstLatBucket));

    if (hasNotableLatPeak && worstLatBucket) {
      const slotLabel = formatShortSlotTime(worstLatBucket.bucket_ms, resolvedGranularity);
      const ttftAvg = readBucketMetric(worstLatBucket, 'ttft', useLegacyP50).avg;
      const ttftShare =
        ttftAvg !== null && worstLatVal > 0
          ? Math.round(Math.min(1, Math.max(0, ttftAvg / worstLatVal)) * 100)
          : null;
      const details: string[] = [];
      if (ttftShare !== null) {
        details.push(
          t('usage_analytics.telemetry_trend_summary_ttft_share', { pct: ttftShare })
        );
      }
      if (
        worstFailBucket &&
        worstFailBucket.bucket_ms === worstLatBucket.bucket_ms
      ) {
        details.push(
          t('usage_analytics.telemetry_trend_summary_failed', {
            count: formatCompactNumber(worstLatBucket.failed_calls),
          })
        );
      }
      const headline = t('usage_analytics.telemetry_trend_summary_latency_peak', {
        time: slotLabel,
        value: formatDurationMs(worstLatVal),
      });
      parts.push(details.length > 0 ? `${headline}（${details.join('，')}）` : headline);
    }

    if (
      worstFailBucket !== null &&
      (!hasNotableLatPeak ||
        !worstLatBucket ||
        worstFailBucket.bucket_ms !== worstLatBucket.bucket_ms)
    ) {
      const slotLabel = formatShortSlotTime(worstFailBucket.bucket_ms, resolvedGranularity);
      const ratePct =
        worstFailBucket.calls > 0
          ? ((worstFailBucket.failed_calls / worstFailBucket.calls) * 100).toFixed(1)
          : '100.0';
      parts.push(
        t('usage_analytics.telemetry_trend_summary_failed_rate', {
          time: slotLabel,
          count: formatCompactNumber(worstFailBucket.failed_calls),
          rate: ratePct,
        })
      );
    }

    const hasNotableTpsDip =
      lowestTpsBucket !== null &&
      Number.isFinite(lowestTpsVal) &&
      tpsCount >= 2 &&
      baselineTps !== null &&
      baselineTps > 0 &&
      lowestTpsVal <= baselineTps * 0.88;

    if (hasNotableTpsDip && lowestTpsBucket) {
      const slotLabel = formatShortSlotTime(lowestTpsBucket.bucket_ms, resolvedGranularity);
      parts.push(
        t('usage_analytics.telemetry_trend_summary_tps_low', {
          time: slotLabel,
          value: `${lowestTpsVal.toFixed(1)} tok/s`,
        })
      );
    }

    if (parts.length === 0) {
      return {
        tone: 'steady',
        text: t('usage_analytics.telemetry_trend_summary_steady'),
      };
    }

    return {
      tone: 'warn',
      text: parts.join(' · '),
    };
  }, [buckets, isEmpty, panelMode, resolvedGranularity, scatter, summary, t, useLegacyP50]);

  const { option, clippedOutliersCount } = useMemo<{
    option: PerformanceChartOption;
    clippedOutliersCount: number;
  }>(() => {
    if (panelMode === 'scatter') {
      const validPoints = scatter.filter(
        (point) =>
          Number.isFinite(point.ttft_ms) &&
          Number.isFinite(point.latency_ms) &&
          point.ttft_ms >= 0 &&
          point.latency_ms >= 0
      );

      let xMaxBound: number | undefined;
      let yMaxBound: number | undefined;
      let clippedCount = 0;
      let plottedPoints = validPoints;

      if (scatterScale === 'p99' && validPoints.length > 0) {
        const p99Ttft = Math.max(
          500,
          computePercentile(
            validPoints.map((pt) => pt.ttft_ms),
            99
          )
        );
        const p99Latency = Math.max(
          500,
          computePercentile(
            validPoints.map((pt) => pt.latency_ms),
            99
          )
        );
        xMaxBound = Math.ceil(p99Ttft * 1.15);
        yMaxBound = Math.ceil(p99Latency * 1.15);
        plottedPoints = validPoints.filter(
          (pt) => pt.ttft_ms <= xMaxBound! && pt.latency_ms <= yMaxBound!
        );
        clippedCount = validPoints.length - plottedPoints.length;
      }

      const successPoints: ScatterDatum[] = [];
      const failedPoints: ScatterDatum[] = [];
      let maxX = 0;
      let maxY = 0;

      for (const point of plottedPoints) {
        const xVal = scatterScale === 'log' ? Math.max(1, point.ttft_ms) : point.ttft_ms;
        const yVal = scatterScale === 'log' ? Math.max(1, point.latency_ms) : point.latency_ms;
        if (xVal > maxX) maxX = xVal;
        if (yVal > maxY) maxY = yVal;
        const datum: ScatterDatum = { value: [xVal, yVal], point };
        if (point.failed) {
          failedPoints.push(datum);
        } else {
          successPoints.push(datum);
        }
      }

      const refMin = scatterScale === 'log' ? 1 : 0;
      const refXBound =
        scatterScale === 'p99' && xMaxBound !== undefined ? xMaxBound : Math.max(maxX, 500);
      const refYBound =
        scatterScale === 'p99' && yMaxBound !== undefined ? yMaxBound : Math.max(maxY, 500);
      const refMax = Math.max(refMin + 1, Math.min(refXBound, refYBound));

      return {
        clippedOutliersCount: clippedCount,
        option: {
          animationDuration: 220,
          grid: { top: 40, right: 28, bottom: 28, left: 16, containLabel: true },
          legend: {
            top: 0,
            textStyle: { color: chartTheme.surface.axisLabel, fontSize: 12 },
          },
          tooltip: {
            ...getTooltipOption(chartTheme),
            trigger: 'item',
            formatter: (params: unknown) => {
              const pt = readScatterPoint(params);
              if (!pt) return '';
              const modelText = escapeHtml(pt.model || UNAVAILABLE_COST_DISPLAY);
              const providerText = escapeHtml(pt.provider || UNAVAILABLE_COST_DISPLAY);
              const statusText = pt.failed
                ? t('usage_analytics.status_failed')
                : t('usage_analytics.status_success');
              const rows = [
                tooltipRowHtml(
                  chartTheme,
                  escapeHtml(t('usage_analytics.dimension_provider')),
                  providerText
                ),
                tooltipRowHtml(
                  chartTheme,
                  escapeHtml(t('usage_analytics.filter_status')),
                  escapeHtml(statusText)
                ),
                tooltipRowHtml(
                  chartTheme,
                  escapeHtml(t('usage_analytics.ttft_short')),
                  escapeHtml(formatDurationMs(pt.ttft_ms))
                ),
                tooltipRowHtml(
                  chartTheme,
                  escapeHtml(t('usage_analytics.filter_latency')),
                  escapeHtml(formatDurationMs(pt.latency_ms))
                ),
                tooltipRowHtml(
                  chartTheme,
                  escapeHtml(t('usage_analytics.telemetry_tps_label')),
                  escapeHtml(
                    pt.tps !== null && Number.isFinite(pt.tps)
                      ? `${pt.tps.toFixed(1)} tok/s`
                      : UNAVAILABLE_COST_DISPLAY
                  )
                ),
              ].join('');
              return tooltipHtml(chartTheme, rows, modelText);
            },
          },
          xAxis: {
            type: scatterScale === 'log' ? 'log' : 'value',
            min: scatterScale === 'log' ? 1 : 0,
            max: scatterScale === 'p99' ? xMaxBound : undefined,
            name: t('usage_analytics.ttft_short'),
            nameLocation: 'middle',
            nameGap: 22,
            nameTextStyle: { color: chartTheme.surface.axisLabel, fontSize: 11 },
            axisLine: { lineStyle: { color: chartTheme.surface.axisLine } },
            splitLine: { lineStyle: { color: chartTheme.surface.splitLine } },
            axisLabel: {
              color: chartTheme.surface.axisLabel,
              fontSize: 11,
              formatter: (val: number) => formatDurationMs(val),
            },
          },
          yAxis: {
            type: scatterScale === 'log' ? 'log' : 'value',
            min: scatterScale === 'log' ? 1 : 0,
            max: scatterScale === 'p99' ? yMaxBound : undefined,
            name: t('usage_analytics.filter_latency'),
            nameTextStyle: { color: chartTheme.surface.axisLabel, fontSize: 11 },
            axisLine: { lineStyle: { color: chartTheme.surface.axisLine } },
            splitLine: { lineStyle: { color: chartTheme.surface.splitLine } },
            axisLabel: {
              color: chartTheme.surface.axisLabel,
              fontSize: 11,
              formatter: (val: number) => formatDurationMs(val),
            },
          },
          series: [
            {
              name: t('usage_analytics.status_success'),
              type: 'scatter',
              symbolSize: 8,
              itemStyle: { color: palette.teal, opacity: 0.78 },
              data: successPoints,
            },
            {
              name: t('usage_analytics.status_failed'),
              type: 'scatter',
              symbolSize: 9,
              itemStyle: { color: palette.red, opacity: 0.88 },
              data: failedPoints,
            },
            {
              name: t('usage_analytics.telemetry_scatter_ref_line'),
              type: 'line',
              silent: true,
              symbol: 'none',
              tooltip: { show: false },
              lineStyle: {
                color: chartTheme.surface.axisLabel,
                width: 1.25,
                type: 'dashed',
                opacity: 0.4,
              },
              data: [
                [refMin, refMin],
                [refMax, refMax],
              ],
            },
          ],
        },
      };
    }

    // Dual-track synchronized timeline
    const slots = expandBucketSlots(buckets, resolvedGranularity);
    const bucketLabels = slots.map((slot) =>
      formatLocalBucketLabel(slot.bucketMs, resolvedGranularity)
    );

    const ttftAvgSeries: Array<number | null> = [];
    const genAvgSeries: Array<number | null> = [];
    const totalAvgSeries: Array<number | null> = [];
    const tpsAvgSeries: Array<number | null> = [];
    const callsSeries: Array<number | null> = [];

    let maxAvgBar = 0;
    let maxAvgBarIndex = -1;
    let validLatCount = 0;
    let minTpsVal = Number.POSITIVE_INFINITY;
    let minTpsIndex = -1;
    let validTpsCount = 0;
    let maxCalls = 0;
    let hasElevatedFailures = false;

    for (let idx = 0; idx < slots.length; idx += 1) {
      const slot = slots[idx];
      if (!slot.bucket) {
        ttftAvgSeries.push(null);
        genAvgSeries.push(null);
        totalAvgSeries.push(null);
        tpsAvgSeries.push(null);
        callsSeries.push(null);
        continue;
      }

      const ttft = readBucketMetric(slot.bucket, 'ttft', useLegacyP50);
      const lat = readBucketMetric(slot.bucket, 'latency', useLegacyP50);
      const tps = readBucketMetric(slot.bucket, 'tps', useLegacyP50);

      let ttftPart: number | null = null;
      let genPart: number | null = null;
      let totalBar: number | null = null;

      if (lat.avg !== null && ttft.avg !== null) {
        ttftPart = Math.min(ttft.avg, lat.avg);
        genPart = Math.max(0, lat.avg - ttftPart);
        totalBar = lat.avg;
      } else if (lat.avg !== null) {
        ttftPart = 0;
        genPart = lat.avg;
        totalBar = lat.avg;
      } else if (ttft.avg !== null) {
        ttftPart = ttft.avg;
        genPart = 0;
        totalBar = ttft.avg;
      }

      if (totalBar !== null && totalBar > 0) {
        validLatCount += 1;
        if (totalBar > maxAvgBar) {
          maxAvgBar = totalBar;
          maxAvgBarIndex = idx;
        }
      }
      if (tps.avg !== null && tps.avg > 0) {
        validTpsCount += 1;
        if (tps.avg < minTpsVal) {
          minTpsVal = tps.avg;
          minTpsIndex = idx;
        }
      }
      if (slot.bucket.calls > maxCalls) maxCalls = slot.bucket.calls;
      if (isElevatedFailureBucket(slot.bucket)) hasElevatedFailures = true;

      ttftAvgSeries.push(ttftPart);
      genAvgSeries.push(genPart);
      totalAvgSeries.push(totalBar);
      tpsAvgSeries.push(tps.avg);
      callsSeries.push(slot.bucket.calls);
    }

    // Scale Track 1 tightly to average stacked bars so TTFT vs Generation proportions stay tall & readable
    const roundUpNiceMs = (ms: number): number => {
      const step =
        ms <= 500 ? 100 : ms <= 2000 ? 250 : ms <= 5000 ? 500 : ms <= 20000 ? 1000 : 5000;
      return Math.ceil(ms / step) * step;
    };
    const latencyCeiling = maxAvgBar > 0 ? roundUpNiceMs(maxAvgBar * 1.28) : undefined;

    const avgLatencyBaseline =
      !useLegacyP50 && summary && isFiniteNumber(summary.latency.avg) ? summary.latency.avg : null;
    const avgTpsBaseline =
      !useLegacyP50 && summary && isFiniteNumber(summary.tps.avg) ? summary.tps.avg : null;

    // Put a single quiet peak value callout on the tallest bar when there are >= 3 valid buckets
    const showPeakBarCallout = validLatCount >= 3 && maxAvgBarIndex >= 0;
    const genBarData = genAvgSeries.map((val, idx) => {
      if (val === null) return null;
      const isPeakBar = showPeakBarCallout && idx === maxAvgBarIndex;
      const hasSpikeHere = slots[idx]?.bucket ? isElevatedFailureBucket(slots[idx].bucket!) : false;
      if (!isPeakBar || hasSpikeHere) return val;
      return {
        value: val,
        label: {
          show: true,
          position: 'top' as const,
          distance: 5,
          formatter: formatDurationMs(totalAvgSeries[idx] ?? val),
          fontSize: 11,
          fontWeight: 600,
          color: chartTheme.surface.tooltipText,
        },
      };
    });

    // Only mark buckets with genuinely elevated failure rate (calm by default; no cry-wolf red dots)
    const failureMarkerPoints = slots.map((slot, idx) => {
      if (!slot.bucket || !isElevatedFailureBucket(slot.bucket)) return null;
      const barHeight = totalAvgSeries[idx] ?? 0;
      const yPos =
        barHeight > 0
          ? latencyCeiling !== undefined
            ? Math.min(barHeight + latencyCeiling * 0.055, latencyCeiling * 0.92)
            : barHeight * 1.08
          : 0;
      return {
        value: yPos,
        failed: slot.bucket.failed_calls,
        label: {
          show: true,
          position: 'top' as const,
          distance: 4,
          formatter: t('usage_analytics.telemetry_trend_summary_failed', {
            count: formatCompactNumber(slot.bucket.failed_calls),
          }),
          fontSize: 10,
          fontWeight: 600,
          color: palette.red,
        },
      };
    });

    const isolatedTpsFlags = tpsAvgSeries.map(
      (val, idx) =>
        val !== null &&
        (idx === 0 || tpsAvgSeries[idx - 1] === null) &&
        (idx === tpsAvgSeries.length - 1 || tpsAvgSeries[idx + 1] === null)
    );
    const hasIsolatedTps = isolatedTpsFlags.some(Boolean);
    const showMinTpsCallout =
      validTpsCount >= 3 &&
      minTpsIndex >= 0 &&
      Number.isFinite(minTpsVal) &&
      (avgTpsBaseline === null || minTpsVal <= avgTpsBaseline * 0.94);

    const tpsSeriesData = tpsAvgSeries.map((val, idx) => {
      if (val === null) return null;
      if (isolatedTpsFlags[idx]) {
        return { value: val, symbolSize: 7 };
      }
      if (showMinTpsCallout && idx === minTpsIndex) {
        return {
          value: val,
          symbol: 'circle',
          symbolSize: 7,
          itemStyle: {
            color: palette.teal,
            borderColor: chartTheme.surface.tooltipBackground,
            borderWidth: 2,
          },
          label: {
            show: true,
            position: 'bottom' as const,
            distance: 5,
            formatter: `${val.toFixed(1)}`,
            fontSize: 10,
            fontWeight: 600,
            color: palette.teal,
          },
        };
      }
      return { value: val, symbolSize: 0 };
    });

    const ttftWaitLabel = useLegacyP50
      ? `${t('usage_analytics.telemetry_series_ttft_wait')} (P50)`
      : t('usage_analytics.telemetry_series_ttft_wait');
    const genLabel = useLegacyP50
      ? `${t('usage_analytics.telemetry_series_generation')} (P50)`
      : t('usage_analytics.telemetry_series_generation');
    const failedLabel = t('usage_analytics.telemetry_series_failed_spike');
    const tpsLineLabel = useLegacyP50
      ? `${t('usage_analytics.telemetry_series_tps_line')} (P50)`
      : tpsMode === 'include_ttft'
        ? t('usage_analytics.telemetry_col_tps_all')
        : t('usage_analytics.telemetry_series_tps_line');
    const callsLoadLabel = t('usage_analytics.telemetry_series_calls_load');

    const topLegendItems = [
      ttftWaitLabel,
      genLabel,
      ...(hasElevatedFailures ? [failedLabel] : []),
    ];
    const bottomLegendItems = [tpsLineLabel, callsLoadLabel];
    const tpsTrackTitle =
      tpsMode === 'include_ttft'
        ? t('usage_analytics.telemetry_track_tps_all')
        : t('usage_analytics.telemetry_track_tps');

    const latFastLabel = t('usage_analytics.telemetry_bound_latency_fast');
    const latSlowLabel = t('usage_analytics.telemetry_bound_latency_slow');
    const tpsLowLabel = t('usage_analytics.telemetry_bound_tps_low');
    const tpsHighLabel = t('usage_analytics.telemetry_bound_tps_high');
    const avgWord = useLegacyP50 ? 'P50' : t('usage_analytics.telemetry_series_avg');

    return {
      clippedOutliersCount: 0,
      option: {
        animationDuration: 220,
        axisPointer: {
          link: [{ xAxisIndex: 'all' }],
          lineStyle: { color: chartTheme.surface.axisPointer, width: 1 },
        },
        title: [
          {
            text: t('usage_analytics.telemetry_track_latency'),
            left: 10,
            top: 4,
            textStyle: {
              color: chartTheme.surface.tooltipText,
              fontSize: 12,
              fontWeight: 600,
            },
          },
          {
            text: tpsTrackTitle,
            left: 10,
            top: 230,
            textStyle: {
              color: chartTheme.surface.tooltipText,
              fontSize: 12,
              fontWeight: 600,
            },
          },
        ],
        legend: [
          {
            top: 4,
            right: 20,
            itemWidth: 11,
            itemHeight: 8,
            itemGap: 14,
            data: topLegendItems,
            textStyle: { color: chartTheme.surface.axisLabel, fontSize: 11 },
          },
          {
            top: 230,
            right: 20,
            itemWidth: 11,
            itemHeight: 8,
            itemGap: 14,
            data: bottomLegendItems,
            textStyle: { color: chartTheme.surface.axisLabel, fontSize: 11 },
          },
        ],
        grid: [
          { top: 38, left: 60, right: 24, height: 170 },
          { top: 262, left: 60, right: 24, bottom: 26 },
        ],
        tooltip: {
          ...getTooltipOption(chartTheme),
          trigger: 'axis',
          axisPointer: {
            type: 'line',
            lineStyle: { color: chartTheme.surface.axisPointer, width: 1 },
          },
          formatter: (params: unknown) => {
            const list = Array.isArray(params) ? params : params ? [params] : [];
            if (list.length === 0) return '';
            const first = readAxisDatum(list[0]);
            const slot =
              typeof first.dataIndex === 'number' ? slots[first.dataIndex] : undefined;
            if (!slot) return '';

            const b = slot.bucket;
            const ttft = b
              ? readBucketMetric(b, 'ttft', useLegacyP50)
              : { min: null, avg: null, max: null };
            const lat = b
              ? readBucketMetric(b, 'latency', useLegacyP50)
              : { min: null, avg: null, max: null };
            const tps = b
              ? readBucketMetric(b, 'tps', useLegacyP50)
              : { min: null, avg: null, max: null };

            const genAvg =
              lat.avg !== null && ttft.avg !== null
                ? Math.max(0, lat.avg - Math.min(ttft.avg, lat.avg))
                : null;

            const reqText =
              b && b.failed_calls > 0
                ? `${formatCompactNumber(b.calls)}（${t('usage_analytics.telemetry_trend_summary_failed', { count: formatCompactNumber(b.failed_calls) })}）`
                : formatCompactNumber(b?.calls ?? 0);

            const ttftRange =
              !useLegacyP50 && ttft.min !== null && ttft.max !== null
                ? ` · ${latFastLabel} ${formatDurationMs(ttft.min)} · ${latSlowLabel} ${formatDurationMs(ttft.max)}`
                : useLegacyP50 && ttft.max !== null
                  ? ` · P95 ${formatDurationMs(ttft.max)}`
                  : '';
            const ttftValue =
              ttft.avg !== null
                ? `${avgWord} ${formatDurationMs(ttft.avg)}${ttftRange}`
                : UNAVAILABLE_COST_DISPLAY;

            const latRange =
              !useLegacyP50 && lat.min !== null && lat.max !== null
                ? ` · ${latFastLabel} ${formatDurationMs(lat.min)} · ${latSlowLabel} ${formatDurationMs(lat.max)}`
                : useLegacyP50 && lat.max !== null
                  ? ` · P95 ${formatDurationMs(lat.max)}`
                  : '';
            const latValue =
              lat.avg !== null
                ? `${avgWord} ${formatDurationMs(lat.avg)}${genAvg !== null ? ` (${t('usage_analytics.telemetry_series_generation')} ${formatDurationMs(genAvg)})` : ''}${latRange}`
                : UNAVAILABLE_COST_DISPLAY;

            const tpsRange =
              !useLegacyP50 && tps.min !== null && tps.max !== null
                ? ` · ${tpsLowLabel} ${tps.min.toFixed(1)} · ${tpsHighLabel} ${tps.max.toFixed(1)}`
                : useLegacyP50 && tps.max !== null
                  ? ` · P95 ${tps.max.toFixed(1)}`
                  : '';
            const tpsValue =
              tps.avg !== null
                ? `${avgWord} ${tps.avg.toFixed(1)} tok/s${tpsRange}`
                : UNAVAILABLE_COST_DISPLAY;

            const rows = [
              tooltipRowHtml(
                chartTheme,
                escapeHtml(t('usage_analytics.col_requests')),
                escapeHtml(reqText)
              ),
              tooltipRowHtml(
                chartTheme,
                escapeHtml(t('usage_analytics.telemetry_view_ttft')),
                escapeHtml(ttftValue)
              ),
              tooltipRowHtml(
                chartTheme,
                escapeHtml(t('usage_analytics.telemetry_view_latency')),
                escapeHtml(latValue)
              ),
              tooltipRowHtml(
                chartTheme,
                escapeHtml(tpsLineLabel),
                escapeHtml(tpsValue)
              ),
            ].join('');
            return tooltipHtml(chartTheme, rows, escapeHtml(first.axisValueLabel ?? ''));
          },
        },
        xAxis: [
          {
            type: 'category',
            gridIndex: 0,
            boundaryGap: true,
            data: bucketLabels,
            axisLine: { lineStyle: { color: chartTheme.surface.axisLine } },
            axisTick: { show: false },
            axisLabel: { show: false },
          },
          {
            type: 'category',
            gridIndex: 1,
            boundaryGap: true,
            data: bucketLabels,
            axisLine: { lineStyle: { color: chartTheme.surface.axisLine } },
            axisTick: { alignWithLabel: true },
            axisLabel: { color: chartTheme.surface.axisLabel, fontSize: 11 },
          },
        ],
        yAxis: [
          {
            type: 'value',
            gridIndex: 0,
            min: 0,
            max: latencyCeiling,
            splitNumber: 3,
            splitLine: { lineStyle: { color: chartTheme.surface.splitLine } },
            axisLabel: {
              color: chartTheme.surface.axisLabel,
              fontSize: 11,
              formatter: (val: number) => formatDurationMs(val),
            },
          },
          {
            type: 'value',
            gridIndex: 1,
            min: 0,
            splitNumber: 3,
            splitLine: { lineStyle: { color: chartTheme.surface.splitLine } },
            axisLabel: {
              color: chartTheme.surface.axisLabel,
              fontSize: 11,
              formatter: (val: number) => `${val.toFixed(0)}`,
            },
          },
          {
            type: 'value',
            gridIndex: 1,
            min: 0,
            max: maxCalls > 0 ? Math.ceil(maxCalls * 2.8) : 10,
            show: false,
            splitLine: { show: false },
          },
        ],
        series: [
          {
            name: ttftWaitLabel,
            type: 'bar',
            xAxisIndex: 0,
            yAxisIndex: 0,
            stack: 'latency-breakdown',
            barMaxWidth: 34,
            barCategoryGap: '38%',
            itemStyle: { color: palette.cyan, opacity: 0.92 },
            data: ttftAvgSeries,
          },
          {
            name: genLabel,
            type: 'bar',
            xAxisIndex: 0,
            yAxisIndex: 0,
            stack: 'latency-breakdown',
            barMaxWidth: 34,
            barCategoryGap: '38%',
            itemStyle: { color: palette.blue, opacity: 0.82, borderRadius: [4, 4, 0, 0] },
            data: genBarData,
            ...(avgLatencyBaseline !== null &&
            (latencyCeiling === undefined || avgLatencyBaseline <= latencyCeiling)
              ? {
                  markLine: {
                    silent: true,
                    symbol: ['none', 'none'],
                    label: {
                      show: true,
                      position: 'insideEndTop',
                      formatter: `${t('usage_analytics.telemetry_series_avg')} ${formatDurationMs(avgLatencyBaseline)}`,
                      fontSize: 10,
                      color: chartTheme.surface.axisLabel,
                    },
                    lineStyle: {
                      type: 'dashed',
                      width: 1,
                      color: palette.blue,
                      opacity: 0.5,
                    },
                    data: [{ yAxis: avgLatencyBaseline }],
                  },
                }
              : {}),
          },
          ...(hasElevatedFailures
            ? [
                {
                  name: failedLabel,
                  type: 'scatter' as const,
                  xAxisIndex: 0,
                  yAxisIndex: 0,
                  symbol: 'circle',
                  symbolSize: 8,
                  itemStyle: { color: palette.red, opacity: 0.95 },
                  z: 5,
                  data: failureMarkerPoints,
                },
              ]
            : []),
          {
            name: callsLoadLabel,
            type: 'bar',
            xAxisIndex: 1,
            yAxisIndex: 2,
            barMaxWidth: 34,
            barCategoryGap: '38%',
            itemStyle: { color: palette.slate, opacity: 0.14, borderRadius: [2, 2, 0, 0] },
            z: 1,
            data: callsSeries,
          },
          {
            name: tpsLineLabel,
            type: 'line',
            xAxisIndex: 1,
            yAxisIndex: 1,
            smooth: 0.25,
            smoothMonotone: 'x',
            connectNulls: false,
            showSymbol: hasIsolatedTps || showMinTpsCallout,
            symbolSize: 6,
            lineStyle: { width: 2.5, color: palette.teal },
            itemStyle: { color: palette.teal },
            areaStyle: {
              color: {
                type: 'linear',
                x: 0,
                y: 0,
                x2: 0,
                y2: 1,
                colorStops: [
                  { offset: 0, color: hexToRgba(palette.teal, 0.18) },
                  { offset: 1, color: hexToRgba(palette.teal, 0.01) },
                ],
              },
            },
            z: 3,
            data: tpsSeriesData,
            ...(avgTpsBaseline !== null
              ? {
                  markLine: {
                    silent: true,
                    symbol: ['none', 'none'],
                    label: {
                      show: true,
                      position: 'insideEndTop',
                      formatter: `${t('usage_analytics.telemetry_series_avg')} ${avgTpsBaseline.toFixed(1)}`,
                      fontSize: 10,
                      color: chartTheme.surface.axisLabel,
                    },
                    lineStyle: {
                      type: 'dashed',
                      width: 1,
                      color: palette.teal,
                      opacity: 0.5,
                    },
                    data: [{ yAxis: avgTpsBaseline }],
                  },
                }
              : {}),
          },
        ],
      },
    };
  }, [
    buckets,
    chartTheme,
    palette.blue,
    palette.red,
    palette.cyan,
    palette.slate,
    palette.teal,
    panelMode,
    resolvedGranularity,
    scatter,
    scatterScale,
    summary,
    t,
    tpsMode,
    useLegacyP50,
  ]);

  const handlePanelModeChange = (nextMode: ChartPanelMode) => {
    if (nextMode === 'scatter') {
      onViewChange('scatter');
      return;
    }
    onViewChange(view === 'scatter' ? 'tps' : view);
  };

  return (
    <section className={styles.panelCard} data-testid="performance-telemetry-chart-panel">
      <div className={styles.panelHeader}>
        <div className={styles.panelTitleGroup}>
          <h3 className={styles.panelTitle}>{t('usage_analytics.telemetry_chart_title')}</h3>
        </div>
        <div className={styles.telemetryControlRow}>
          <SegmentedTabs
            items={modeTabs}
            activeTab={panelMode}
            ariaLabel={t('usage_analytics.telemetry_view_label')}
            onChange={handlePanelModeChange}
            size="sm"
            variant="joined"
            responsiveFullWidth={false}
            roleMode="group"
            idBase="perf-view"
          />
          {panelMode === 'timeline' ? (
            <SegmentedTabs
              items={tpsModeTabs}
              activeTab={tpsMode}
              ariaLabel={t('usage_analytics.telemetry_tps_mode_label')}
              onChange={onTpsModeChange}
              size="sm"
              variant="joined"
              responsiveFullWidth={false}
              roleMode="group"
              idBase="perf-tps-mode"
            />
          ) : (
            <div className={panelStyles.scatterControlGroup} data-testid="scatter-scale-tabs">
              <SegmentedTabs
                items={scatterScaleTabs}
                activeTab={scatterScale}
                ariaLabel={t('usage_analytics.telemetry_view_scatter')}
                onChange={setScatterScale}
                size="sm"
                variant="joined"
                responsiveFullWidth={false}
                roleMode="group"
                idBase="perf-scatter-scale"
              />
              {clippedOutliersCount > 0 ? (
                <span
                  className={panelStyles.scatterOutliersBadge}
                  data-testid="scatter-outliers-hidden-badge"
                >
                  {t('usage_analytics.telemetry_scatter_outliers_hidden', {
                    count: formatCompactNumber(clippedOutliersCount),
                  })}
                </span>
              ) : null}
            </div>
          )}
        </div>
      </div>

      {anomalySummary ? (
        <div className={panelStyles.trendSummaryBar} data-testid="telemetry-trend-summary">
          <span
            className={[
              panelStyles.trendSummaryDot,
              anomalySummary.tone === 'warn'
                ? panelStyles.trendSummaryDotWarn
                : panelStyles.trendSummaryDotSteady,
            ].join(' ')}
            aria-hidden="true"
          />
          <span className={panelStyles.trendSummaryText}>{anomalySummary.text}</span>
        </div>
      ) : null}

      {isEmpty ? (
        <EmptyState
          variant="canvas"
          title={loading ? t('common.loading') : t('usage_analytics.telemetry_chart_empty_title')}
          description={
            loading ? '' : t('usage_analytics.telemetry_chart_empty_description')
          }
        />
      ) : (
        <div
          className={panelStyles.dualTrackChartWrap}
          data-testid={`performance-chart-${view}`}
        >
          <EChartsView
            option={option}
            ariaLabel={t('usage_analytics.telemetry_chart_title')}
            className={panelStyles.dualTrackCanvas}
          />
        </div>
      )}
    </section>
  );
}
