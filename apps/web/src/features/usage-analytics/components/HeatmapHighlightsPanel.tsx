import { useContext } from 'react';
import { useTranslation } from 'react-i18next';
import { IconChevronRight } from '@/components/ui/icons';
import { formatUsageUsd } from '../model/cubePivot';
import {
  PricingUnavailableContext,
  compactNumber,
  formatHeatmapMetricDisplay,
  formatHeatmapWindowLabel,
  weekdayLabelKeys,
} from '../model/displayHelpers';
import type {
  RhythmCubeHighlightItem,
  RhythmExtendedMetricKey,
} from '../model/rhythmModel';
import type { UsageHeatmapCellSelection, UsageHeatmapHighlights } from '../model/types';
import styles from '../UsageAnalyticsPage.module.scss';

function formatCompactTtft(ms: number): string {
  if (ms >= 1000) return `${(ms / 1000).toFixed(1)}s`;
  return `${Math.round(ms)}ms`;
}

function CubeFocusList({
  metric,
  items,
  selectedBucketMs,
  onSelectBucketMs,
  pricingUnavailable,
  emptyLabel,
  calmHealthyLabel,
}: {
  metric: RhythmExtendedMetricKey;
  items: ReadonlyArray<RhythmCubeHighlightItem>;
  selectedBucketMs: number | null;
  onSelectBucketMs: (bucketMs: number) => void;
  pricingUnavailable: boolean;
  emptyLabel: string;
  calmHealthyLabel?: string;
}) {
  const { t } = useTranslation();
  const weekdays = weekdayLabelKeys.map((k) => t(k));

  if (items.length === 0) {
    if (calmHealthyLabel) {
      return (
        <div className={styles.rhythmCalmHealthyNote} data-testid="rhythm-highlights-all-healthy">
          <i className={styles.rhythmDotHealthy} aria-hidden="true" />
          <span>{calmHealthyLabel}</span>
        </div>
      );
    }
    return <span className={styles.shortcutEmpty}>{emptyLabel}</span>;
  }

  return (
    <div className={styles.rhythmFocusList} role="list">
      {items.map((item, index) => {
        const selected = selectedBucketMs === item.bucketMs;
        const weekdayLabel = weekdays[item.weekday] ?? '';
        const isFailureMetric = metric === 'failureRate' || metric === 'failureCount';
        const isSevereFailure = isFailureMetric && item.failureRate >= 0.05;

        const callsText = `${compactNumber(item.calls)} ${t('usage_analytics.calls_unit_short')}`;

        let primaryValue = callsText;
        let secondaryStat = `${item.sharePct.toFixed(1)}%`;
        switch (metric) {
          case 'requestCount':
            primaryValue = callsText;
            secondaryStat = `${item.sharePct.toFixed(1)}%`;
            break;
          case 'totalTokens':
            primaryValue = compactNumber(item.totalTokens);
            secondaryStat = `${item.sharePct.toFixed(1)}%`;
            break;
          case 'estimatedCost':
            primaryValue = formatUsageUsd(item.value);
            secondaryStat = `${item.sharePct.toFixed(1)}%`;
            break;
          case 'costPerCall':
            primaryValue = formatUsageUsd(item.value);
            secondaryStat = callsText;
            break;
          case 'failureRate':
            primaryValue = `${(item.failureRate * 100).toFixed(1)}%`;
            secondaryStat = `${compactNumber(item.failedCalls)}/${compactNumber(item.calls)}`;
            break;
          case 'failureCount':
            primaryValue = `${compactNumber(item.failedCalls)} ${t('usage_analytics.calls_unit_short')}`;
            secondaryStat = `${(item.failureRate * 100).toFixed(1)}%`;
            break;
          case 'cacheHitRate':
            primaryValue = `${(item.value * 100).toFixed(1)}%`;
            secondaryStat = callsText;
            break;
          case 'avgTtftMs':
            primaryValue = formatCompactTtft(item.value);
            secondaryStat = callsText;
            break;
          case 'avgTps':
            primaryValue = `${item.value.toFixed(1)} tok/s`;
            secondaryStat = callsText;
            break;
          case 'activeSessions':
            primaryValue = compactNumber(item.value);
            secondaryStat = callsText;
            break;
        }
        const volumeParts: string[] = [];
        const qualityParts: string[] = [];
        const successRatePct =
          item.calls > 0
            ? Math.max(0, Math.min(100, ((item.calls - item.failedCalls) / item.calls) * 100))
            : null;

        if (
          metric !== 'requestCount' &&
          metric !== 'costPerCall' &&
          metric !== 'cacheHitRate' &&
          metric !== 'avgTtftMs' &&
          metric !== 'avgTps' &&
          metric !== 'activeSessions' &&
          metric !== 'failureRate'
        ) {
          volumeParts.push(callsText);
        }
        if (metric !== 'totalTokens') {
          volumeParts.push(`${compactNumber(item.totalTokens)} Token`);
        }
        if (
          metric !== 'estimatedCost' &&
          !pricingUnavailable &&
          item.costUsd !== null &&
          item.costUsd > 0
        ) {
          volumeParts.push(formatUsageUsd(item.costUsd));
        }

        if (!isFailureMetric && successRatePct !== null) {
          qualityParts.push(`${t('usage_analytics.success_rate')} ${successRatePct.toFixed(1)}%`);
        }
        if (metric !== 'avgTtftMs' && item.avgTtftMs !== null && Number.isFinite(item.avgTtftMs)) {
          qualityParts.push(`TTFT ${formatCompactTtft(item.avgTtftMs)}`);
        } else if (
          metric !== 'cacheHitRate' &&
          item.cacheHitRate !== null &&
          Number.isFinite(item.cacheHitRate)
        ) {
          qualityParts.push(
            `${t('usage_analytics.col_cache_hit')} ${(item.cacheHitRate * 100).toFixed(0)}%`
          );
        }

        const valueToneClass = isFailureMetric
          ? isSevereFailure
            ? styles.rhythmFocusValDanger
            : styles.rhythmFocusValWarn
          : '';

        return (
          <button
            key={`${metric}-${item.bucketMs}`}
            type="button"
            role="listitem"
            className={[
              styles.rhythmFocusRow,
              selected ? styles.rhythmFocusRowSelected : '',
            ]
              .filter(Boolean)
              .join(' ')}
            onClick={() => onSelectBucketMs(item.bucketMs)}
          >
            <span
              className={[
                styles.rhythmFocusRank,
                index === 0 ? styles.rhythmFocusRankTop : '',
              ]
                .filter(Boolean)
                .join(' ')}
            >
              {String(index + 1).padStart(2, '0')}
            </span>
            <span className={styles.rhythmFocusMain}>
              <span className={styles.rhythmFocusTop}>
                <span className={styles.rhythmFocusWindow}>
                  <strong>{item.label}</strong>
                  {weekdayLabel ? (
                    <span className={styles.rhythmFocusWeekday}>{weekdayLabel}</span>
                  ) : null}
                </span>
                <span className={styles.rhythmFocusMetricGroup}>
                  <b className={valueToneClass}>{primaryValue}</b>
                  <span className={styles.rhythmFocusShare}>{secondaryStat}</span>
                  <IconChevronRight size={13} className={styles.rhythmFocusChevron} aria-hidden="true" />
                </span>
              </span>

              <span className={styles.rhythmFocusMeta}>
                <span className={styles.rhythmFocusVolumeStats}>{volumeParts.join(' · ')}</span>
                {qualityParts.length > 0 ? (
                  <span className={styles.rhythmFocusCrossStats}>{qualityParts.join(' · ')}</span>
                ) : null}
              </span>
            </span>
          </button>
        );
      })}
    </div>
  );
}

function HeatmapHighlightGroup({
  emptyLabel,
  onSelect,
  rows,
  selectedCell,
  title,
  tone,
}: {
  emptyLabel: string;
  onSelect: (cell: UsageHeatmapCellSelection) => void;
  rows: UsageHeatmapHighlights['requestPeaks'];
  selectedCell: UsageHeatmapCellSelection | null;
  title: string;
  tone: 'request' | 'cost' | 'failure';
}) {
  const { t } = useTranslation();
  const pricingUnavailable = useContext(PricingUnavailableContext);
  const weekdays = weekdayLabelKeys.map((key) => t(key));
  const toneClass = {
    request: styles.heatmapHighlightCardRequest,
    cost: styles.heatmapHighlightCardCost,
    failure: styles.heatmapHighlightCardFailure,
  }[tone];
  const effectiveRows = pricingUnavailable && tone === 'cost' ? [] : rows;
  const effectiveEmptyLabel =
    pricingUnavailable && tone === 'cost'
      ? t('usage_analytics.pricing_unavailable_short')
      : emptyLabel;
  return (
    <div className={styles.heatmapHighlightGroup}>
      <h3>{title}</h3>
      {effectiveRows.length === 0 ? (
        <span className={styles.shortcutEmpty}>{effectiveEmptyLabel}</span>
      ) : (
        effectiveRows.map((row, index) => {
          const selected =
            selectedCell?.weekday === row.point.weekday && selectedCell.hour === row.point.hour;
          return (
            <button
              key={row.id}
              type="button"
              className={`${styles.heatmapHighlightCard} ${toneClass} ${
                selected ? styles.heatmapHighlightCardSelected : ''
              }`}
              onClick={() => onSelect({ weekday: row.point.weekday, hour: row.point.hour })}
            >
              <span className={styles.heatmapHighlightRank}>#{index + 1}</span>
              <span className={styles.heatmapHighlightMain}>
                <strong>{formatHeatmapWindowLabel(row.point, weekdays)}</strong>
                <em>
                  {t('usage_analytics.heatmap_highlight_meta', {
                    requests: compactNumber(row.point.requestCount),
                    failures: compactNumber(row.point.failureCount),
                  })}
                </em>
              </span>
              <b>{formatHeatmapMetricDisplay(row.metric, row.value, pricingUnavailable)}</b>
            </button>
          );
        })
      )}
    </div>
  );
}

export function HeatmapHighlightsPanel({
  activeMetric = 'requestCount',
  highlights,
  cubeItems,
  hasCubeActivity = false,
  onSelect,
  onSelectBucketMs,
  selectedCell,
  selectedBucketMs = null,
  compact = false,
}: {
  activeMetric?: RhythmExtendedMetricKey;
  highlights: UsageHeatmapHighlights;
  cubeItems?: ReadonlyArray<RhythmCubeHighlightItem>;
  hasCubeActivity?: boolean;
  onSelect: (cell: UsageHeatmapCellSelection) => void;
  onSelectBucketMs?: (bucketMs: number) => void;
  selectedCell: UsageHeatmapCellSelection | null;
  selectedBucketMs?: number | null;
  timeZone?: string;
  compact?: boolean;
}) {
  const { t } = useTranslation();
  const pricingUnavailable = useContext(PricingUnavailableContext);

  const useCube = Boolean(
    onSelectBucketMs && (hasCubeActivity || (cubeItems && cubeItems.length > 0))
  );
  const isFailureMetric = activeMetric === 'failureRate' || activeMetric === 'failureCount';
  const activeMetricLabel = t(`usage_analytics.rhythm_metric_${activeMetric}`);

  return (
    <div
      className={`${styles.panelCard} ${styles.insightsPanelCard} ${
        compact ? styles.rhythmInspectorPanel : ''
      }`}
      data-testid="rhythm-highlights-panel"
    >
      <div className={styles.panelHeader}>
        <div className={styles.panelTitleGroup}>
          <h2 className={styles.panelTitle}>{t('usage_analytics.heatmap_focus_title')}</h2>
        </div>
        {useCube ? (
          <span className={styles.rhythmFocusSortBadge} data-testid="rhythm-focus-sort-badge">
            {t('usage_analytics.rhythm_focus_sorted_by', { metric: activeMetricLabel })}
          </span>
        ) : null}
      </div>

      {useCube && onSelectBucketMs ? (
        <CubeFocusList
          metric={activeMetric}
          items={cubeItems ?? []}
          selectedBucketMs={selectedBucketMs}
          onSelectBucketMs={onSelectBucketMs}
          pricingUnavailable={pricingUnavailable}
          emptyLabel={
            isFailureMetric
              ? t('usage_analytics.heatmap_failure_sample_empty')
              : t('usage_analytics.empty_title')
          }
          calmHealthyLabel={
            isFailureMetric ? t('usage_analytics.rhythm_highlights_all_healthy') : undefined
          }
        />
      ) : (
        <div
          className={
            compact ? styles.rhythmInspectorHighlightStack : styles.heatmapHighlightGrid
          }
        >
          <HeatmapHighlightGroup
            title={t('usage_analytics.heatmap_peak_requests')}
            rows={highlights.requestPeaks}
            emptyLabel={t('usage_analytics.empty_title')}
            onSelect={onSelect}
            selectedCell={selectedCell}
            tone="request"
          />
          <HeatmapHighlightGroup
            title={t('usage_analytics.heatmap_peak_cost')}
            rows={pricingUnavailable ? [] : highlights.costPeaks}
            emptyLabel={
              pricingUnavailable
                ? t('usage_analytics.pricing_unavailable_short')
                : t('usage_analytics.empty_title')
            }
            onSelect={onSelect}
            selectedCell={selectedCell}
            tone="cost"
          />
          <HeatmapHighlightGroup
            title={t('usage_analytics.heatmap_peak_failure')}
            rows={highlights.failureRisks}
            emptyLabel={t('usage_analytics.heatmap_failure_sample_empty')}
            onSelect={onSelect}
            selectedCell={selectedCell}
            tone="failure"
          />
        </div>
      )}
    </div>
  );
}
