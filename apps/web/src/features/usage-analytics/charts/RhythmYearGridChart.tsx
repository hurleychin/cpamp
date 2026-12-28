import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import type { ComposeOption } from 'echarts/core';
import type { HeatmapSeriesOption } from 'echarts/charts';
import type {
  GridComponentOption,
  TooltipComponentOption,
  VisualMapComponentOption,
} from 'echarts/components';
import { EChartsView } from '@/components/charts/EChartsView';
import { EmptyState } from '@/components/ui/EmptyState';
import { useThemeStore } from '@/stores';
import {
  getDataPalette,
  hexToRgba,
  readThemeToken,
} from '@/utils/dataPalette';
import {
  formatCompactNumber,
  formatDurationMs,
  UNAVAILABLE_COST_DISPLAY,
} from '@/utils/usage';
import { formatUsageUsd } from '../model/cubePivot';
import { weekdayLabelKeys } from '../model/displayHelpers';
import {
  getRhythmMetricValue,
  type RhythmCellStatus,
  type RhythmExtendedMetricKey,
  type RhythmYearGridResult,
} from '../model/rhythmModel';
import {
  escapeHtml,
  getTooltipOption,
  tooltipHtml,
  tooltipRowHtml,
  useUsageChartTheme,
} from './chartTheme';
import styles from '../UsageAnalyticsPage.module.scss';

type HeatmapOption = ComposeOption<
  HeatmapSeriesOption | GridComponentOption | TooltipComponentOption | VisualMapComponentOption
>;

export interface RhythmYearGridChartProps {
  grid: RhythmYearGridResult;
  metric: RhythmExtendedMetricKey;
  pricingUnavailable: boolean;
  selectedBucketMs: number | null;
  onSelectBucketMs: (bucketMs: number | null) => void;
}

const appendHexAlpha = (hex: string, alphaHex: string): string =>
  hex.startsWith('#') && hex.length === 7 ? `${hex}${alphaHex}` : hex;

function formatYearMetricValue(
  metric: RhythmExtendedMetricKey,
  value: number | null,
  pricingUnavailable: boolean
): string {
  if (value === null || !Number.isFinite(value)) return UNAVAILABLE_COST_DISPLAY;
  if (metric === 'estimatedCost' || metric === 'costPerCall') {
    return pricingUnavailable ? UNAVAILABLE_COST_DISPLAY : formatUsageUsd(value);
  }
  if (metric === 'failureRate' || metric === 'cacheHitRate') {
    return `${(value * 100).toFixed(1)}%`;
  }
  if (metric === 'avgTtftMs') {
    return formatDurationMs(value);
  }
  if (metric === 'avgTps') {
    return `${value.toFixed(1)} tok/s`;
  }
  return formatCompactNumber(value);
}

export function RhythmYearGridChart({
  grid,
  metric,
  pricingUnavailable,
  selectedBucketMs,
  onSelectBucketMs,
}: RhythmYearGridChartProps) {
  const { t, i18n } = useTranslation();
  const resolvedTheme = useThemeStore((state) => state.resolvedTheme);
  const chartTheme = useUsageChartTheme();
  const palette = useMemo(() => getDataPalette(resolvedTheme), [resolvedTheme]);
  const weekdays = useMemo(() => weekdayLabelKeys.map((k) => t(k)), [t]);

  const statusLabelOf = useMemo(
    () => (status: RhythmCellStatus) => {
      if (status === 'all_failed') return t('usage_analytics.rhythm_state_all_failed');
      if (status === 'future') return t('usage_analytics.rhythm_state_future');
      if (status === 'before_storage') return t('usage_analytics.heatmap_before_first_stored');
      if (status === 'idle') return t('usage_analytics.heatmap_zero_traffic');
      return t('usage_analytics.rhythm_state_active');
    },
    [t]
  );

  const monthFormatter = useMemo(() => {
    try {
      return new Intl.DateTimeFormat(i18n.language || 'en-US', {
        month: 'short',
        timeZone: 'UTC',
      });
    } catch {
      return new Intl.DateTimeFormat('en-US', { month: 'short', timeZone: 'UTC' });
    }
  }, [i18n.language]);

  const xLabels = useMemo(
    () =>
      grid.weekMonthLabels.map((ym) => {
        if (!ym) return '';
        const [yStr, mStr] = ym.split('-');
        const y = Number(yStr);
        const m = Number(mStr);
        if (!Number.isFinite(y) || !Number.isFinite(m) || m < 1 || m > 12) return '';
        return monthFormatter.format(new Date(Date.UTC(y, m - 1, 1)));
      }),
    [grid.weekMonthLabels, monthFormatter]
  );

  const maxVal = useMemo(() => {
    let max = 0;
    for (const c of grid.dailyCells) {
      const v = getRhythmMetricValue(c, metric);
      if (v !== null && Number.isFinite(v) && v > max) max = v;
    }
    return max > 0 ? max : 1;
  }, [grid.dailyCells, metric]);

  const option = useMemo<HeatmapOption>(() => {
    const isFailure = metric === 'failureRate' || metric === 'failureCount';
    const isDark = resolvedTheme === 'dark';
    const hoverBorder = isFailure ? palette.red : palette.blue;
    const selectedBorder = isFailure
      ? palette.red
      : isDark
        ? readThemeToken('--primary-solid-hover', palette.blue, resolvedTheme)
        : readThemeToken('--primary-solid-active', palette.blue, resolvedTheme);

    const selectedItemStyle = {
      borderColor: selectedBorder,
      borderWidth: 2,
      borderRadius: 3,
      shadowBlur: isDark ? 8 : 5,
      shadowColor: hexToRgba(hoverBorder, isDark ? 0.52 : 0.36),
    };
    const emphasisItemStyle = {
      borderColor: hoverBorder,
      borderWidth: 1.5,
      borderRadius: 3,
    };

    const rawData = grid.dailyCells.map((cell, idx) => {
      const val = getRhythmMetricValue(cell, metric);
      const isSelected = selectedBucketMs === cell.bucketMs;
      const base = [cell.weekIndex, cell.weekday, val ?? 0, idx];

      if (isSelected) {
        return { selected: true, datum: { value: base, itemStyle: selectedItemStyle } };
      }
      if (cell.status === 'all_failed') {
        return {
          selected: false,
          datum: {
            value: base,
            itemStyle: {
              color: appendHexAlpha(palette.red, 'C8'),
              borderColor: palette.red,
              borderWidth: 1,
            },
          },
        };
      }
      if (cell.status === 'future' || cell.status === 'before_storage') {
        return {
          selected: false,
          datum: {
            value: base,
            itemStyle: {
              color: chartTheme.surface.barBackground,
              borderColor: chartTheme.surface.heatmapCellBorder,
              borderWidth: 2,
              opacity: isDark ? 0.28 : 0.42,
            },
          },
        };
      }
      if (cell.status === 'idle' || val === null || val <= 0) {
        return {
          selected: false,
          datum: {
            value: base,
            itemStyle: {
              color: chartTheme.surface.barBackground,
              borderColor: chartTheme.surface.heatmapCellBorder,
              opacity: 0.72,
            },
          },
        };
      }
      return { selected: false, datum: base };
    });

    const data = [
      ...rawData.filter((entry) => !entry.selected).map((entry) => entry.datum),
      ...rawData.filter((entry) => entry.selected).map((entry) => entry.datum),
    ];

    const ramp = isFailure
      ? [chartTheme.surface.barBackground, palette.amber, palette.red]
      : chartTheme.heatmapColors;

    return {
      animationDuration: 200,
      backgroundColor: 'transparent',
      grid: {
        top: 24,
        left: 8,
        right: 12,
        bottom: 46,
        containLabel: true,
      },
      tooltip: {
        appendToBody: true,
        ...getTooltipOption(chartTheme),
        confine: true,
        formatter: (params: unknown) => {
          const raw = params as { value?: number[] } | null;
          const idx = typeof raw?.value?.[3] === 'number' ? raw.value[3] : -1;
          const item = idx >= 0 ? grid.dailyCells[idx] : undefined;
          if (!item) return '';
          const rows = [
            tooltipRowHtml(
              chartTheme,
              escapeHtml(t('usage_analytics.heatmap_cell_status_label')),
              escapeHtml(statusLabelOf(item.status))
            ),
            tooltipRowHtml(
              chartTheme,
              escapeHtml(t(`usage_analytics.rhythm_metric_${metric}`)),
              escapeHtml(
                formatYearMetricValue(metric, getRhythmMetricValue(item, metric), pricingUnavailable)
              )
            ),
            tooltipRowHtml(
              chartTheme,
              escapeHtml(t('usage_analytics.metric_request_count')),
              escapeHtml(formatCompactNumber(item.calls))
            ),
            tooltipRowHtml(
              chartTheme,
              escapeHtml(t('usage_analytics.metric_total_tokens')),
              escapeHtml(formatCompactNumber(item.totalTokens))
            ),
            tooltipRowHtml(
              chartTheme,
              escapeHtml(t('usage_analytics.metric_estimated_cost')),
              escapeHtml(
                pricingUnavailable || item.costUsd === null
                  ? UNAVAILABLE_COST_DISPLAY
                  : formatUsageUsd(item.costUsd)
              )
            ),
            tooltipRowHtml(
              chartTheme,
              escapeHtml(t('usage_analytics.failure_rate')),
              escapeHtml(
                item.calls > 0
                  ? `${(item.failureRate * 100).toFixed(1)}%`
                  : UNAVAILABLE_COST_DISPLAY
              )
            ),
          ];
          if (metric !== 'activeSessions' && typeof item.activeSessions === 'number') {
            rows.push(
              tooltipRowHtml(
                chartTheme,
                escapeHtml(t('usage_analytics.rhythm_metric_activeSessions')),
                escapeHtml(formatCompactNumber(item.activeSessions))
              )
            );
          }
          return tooltipHtml(chartTheme, rows.join(''), escapeHtml(item.dateKey));
        },
      },
      visualMap: {
        type: 'continuous',
        min: 0,
        max: maxVal,
        dimension: 2,
        orient: 'horizontal',
        left: 'center',
        bottom: 2,
        itemWidth: 10,
        itemHeight: 112,
        inRange: { color: ramp },
        text: [
          formatYearMetricValue(metric, maxVal, pricingUnavailable),
          formatYearMetricValue(metric, 0, pricingUnavailable),
        ],
        textStyle: { color: chartTheme.surface.axisLabel, fontSize: 11 },
      },
      xAxis: {
        type: 'category',
        position: 'top',
        data: Array.from({ length: grid.weekCount }, (_, idx) => String(idx)),
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: {
          interval: 0,
          color: chartTheme.surface.axisLabel,
          fontSize: 10,
          formatter: (_value: string, index: number) => xLabels[index] ?? '',
        },
        splitArea: { show: false },
      },
      yAxis: {
        type: 'category',
        inverse: true,
        data: weekdays,
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: { color: chartTheme.surface.axisLabel, fontSize: 11, fontWeight: 500 },
        splitArea: { show: false },
      },
      series: [
        {
          type: 'heatmap',
          data,
          itemStyle: {
            borderColor: chartTheme.surface.heatmapCellBorder,
            borderWidth: 2,
            borderRadius: 3,
          },
          emphasis: {
            itemStyle: emphasisItemStyle,
          },
        },
      ],
    };
  }, [
    chartTheme,
    grid.dailyCells,
    grid.weekCount,
    maxVal,
    metric,
    palette,
    pricingUnavailable,
    resolvedTheme,
    selectedBucketMs,
    statusLabelOf,
    t,
    weekdays,
    xLabels,
  ]);

  if (grid.dailyCells.length === 0) {
    return (
      <EmptyState
        variant="canvas"
        title={t('usage_analytics.empty_title')}
        description={t('usage_analytics.empty_description')}
      />
    );
  }

  return (
    <div className={styles.rhythmYearScrollFrame} data-testid="rhythm-year-grid-chart">
      <div className={styles.rhythmYearCanvasWrap}>
        <EChartsView
          option={option}
          className={styles.echartsCanvas}
          style={{ height: 220 }}
          ariaLabel={t('usage_analytics.rhythm_view_year')}
          onClick={(event) => {
            const val = (event as { value?: number[] } | null)?.value;
            const idx = typeof val?.[3] === 'number' ? val[3] : -1;
            const item = idx >= 0 ? grid.dailyCells[idx] : undefined;
            if (!item) return;
            onSelectBucketMs(selectedBucketMs === item.bucketMs ? null : item.bucketMs);
          }}
        />
      </div>
    </div>
  );
}
