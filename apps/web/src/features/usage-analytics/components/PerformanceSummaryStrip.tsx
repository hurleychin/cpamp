import { useTranslation } from 'react-i18next';
import type {
  AnalyticsDistributionStats,
  AnalyticsTelemetryResponse,
  AnalyticsTpsMode,
} from '@/services/api/usageService';
import { formatCompactNumber, formatDurationMs, UNAVAILABLE_COST_DISPLAY } from '@/utils/usage';
import type { UsagePerformanceView } from '../model/types';
import panelStyles from './PerformancePanels.module.scss';

export interface PerformanceSummaryStripProps {
  summary: AnalyticsTelemetryResponse['summary'] | undefined;
  tpsMode: AnalyticsTpsMode;
  activeView: UsagePerformanceView;
  onSelectView?: (view: UsagePerformanceView) => void;
}

const isFiniteStat = (value: number | null | undefined): value is number =>
  typeof value === 'number' && Number.isFinite(value);

const formatTpsStat = (value: number): string => `${value.toFixed(1)} tok/s`;

const computeMarkerPct = (min: number, avg: number, max: number): number => {
  if (max <= min) return 50;
  const raw = ((avg - min) / (max - min)) * 100;
  return Math.min(96, Math.max(4, raw));
};

const ACCENT_CLASSES: Record<
  MetricAccent,
  { dot: string; fill: string; marker: string; activeCell: string }
> = {
  teal: {
    dot: panelStyles.stripDotTeal,
    fill: panelStyles.stripGaugeFillTeal,
    marker: panelStyles.stripGaugeMarkerTeal,
    activeCell: panelStyles.stripCellActiveTeal,
  },
  cyan: {
    dot: panelStyles.stripDotCyan,
    fill: panelStyles.stripGaugeFillCyan,
    marker: panelStyles.stripGaugeMarkerCyan,
    activeCell: panelStyles.stripCellActiveCyan,
  },
  blue: {
    dot: panelStyles.stripDotBlue,
    fill: panelStyles.stripGaugeFillBlue,
    marker: panelStyles.stripGaugeMarkerBlue,
    activeCell: panelStyles.stripCellActiveBlue,
  },
};

type MetricAccent = 'teal' | 'cyan' | 'blue';

interface DistributionCellConfig {
  id: 'tps' | 'ttft' | 'latency';
  title: string;
  lowLabel: string;
  highLabel: string;
  accent: MetricAccent;
  stats: AnalyticsDistributionStats | undefined;
  formatter: (value: number) => string;
}

export function PerformanceSummaryStrip({
  summary,
  tpsMode,
  activeView,
  onSelectView,
}: PerformanceSummaryStripProps) {
  const { t } = useTranslation();

  const totalCalls = summary?.total_calls ?? 0;
  const failedCalls = summary?.failed_calls ?? 0;
  const successCalls = Math.max(0, totalCalls - failedCalls);
  const hasCalls = totalCalls > 0;
  const successRate = hasCalls && summary ? summary.success_rate : null;
  const clampedSuccessPct =
    successRate === null ? 0 : Math.min(100, Math.max(0, successRate));
  const successTone =
    !hasCalls || successRate === null
      ? 'neutral'
      : failedCalls > 0 && successRate < 80
        ? 'danger'
        : failedCalls > 0 && successRate < 95
          ? 'warn'
          : 'good';

  const distributionCells: DistributionCellConfig[] = [
    {
      id: 'tps',
      title: t(
        tpsMode === 'include_ttft'
          ? 'usage_analytics.telemetry_strip_tps_title_all'
          : 'usage_analytics.telemetry_strip_tps_title'
      ),
      lowLabel: t('usage_analytics.telemetry_bound_tps_low'),
      highLabel: t('usage_analytics.telemetry_bound_tps_high'),
      accent: 'teal',
      stats: summary?.tps,
      formatter: formatTpsStat,
    },
    {
      id: 'ttft',
      title: t('usage_analytics.telemetry_strip_ttft_title'),
      lowLabel: t('usage_analytics.telemetry_bound_latency_fast'),
      highLabel: t('usage_analytics.telemetry_bound_latency_slow'),
      accent: 'cyan',
      stats: summary?.ttft,
      formatter: formatDurationMs,
    },
    {
      id: 'latency',
      title: t('usage_analytics.telemetry_strip_latency_title'),
      lowLabel: t('usage_analytics.telemetry_bound_latency_fast'),
      highLabel: t('usage_analytics.telemetry_bound_latency_slow'),
      accent: 'blue',
      stats: summary?.latency,
      formatter: formatDurationMs,
    },
  ];

  return (
    <section
      className={panelStyles.summaryStrip}
      aria-label={t('usage_analytics.telemetry_strip_aria')}
      data-testid="telemetry-kpi-grid"
    >
      {/* Zone 1: Success Rate */}
      <div className={panelStyles.stripCell} data-testid="telemetry-summary-success">
        <div className={panelStyles.stripHeader}>
          <span className={panelStyles.stripTitleGroup}>
            <span
              className={[
                panelStyles.stripDot,
                successTone === 'danger'
                  ? panelStyles.stripDotDanger
                  : successTone === 'warn'
                    ? panelStyles.stripDotWarning
                    : successTone === 'good'
                      ? panelStyles.stripDotSuccess
                      : panelStyles.stripDotNeutral,
              ].join(' ')}
              aria-hidden="true"
            />
            <span className={panelStyles.stripTitle}>{t('usage_analytics.col_success_rate')}</span>
          </span>
          <span className={panelStyles.stripMetaCount}>
            {hasCalls
              ? t('usage_analytics.telemetry_strip_total_calls', {
                  total: formatCompactNumber(totalCalls),
                })
              : UNAVAILABLE_COST_DISPLAY}
          </span>
        </div>

        <div className={panelStyles.stripHeroRow}>
          <strong
            className={[
              panelStyles.stripHeroValue,
              successTone === 'danger'
                ? panelStyles.stripHeroDanger
                : successTone === 'warn'
                  ? panelStyles.stripHeroWarning
                  : '',
            ]
              .filter(Boolean)
              .join(' ')}
          >
            {successRate !== null ? `${successRate.toFixed(1)}%` : UNAVAILABLE_COST_DISPLAY}
          </strong>
        </div>

        <div className={panelStyles.stripGaugeTrack} aria-hidden="true">
          {hasCalls ? (
            <>
              <div
                className={panelStyles.stripRatioSuccess}
                style={{ width: `${clampedSuccessPct.toFixed(2)}%` }}
              />
              {failedCalls > 0 ? (
                <div
                  className={
                    successTone === 'danger'
                      ? panelStyles.stripRatioDanger
                      : panelStyles.stripRatioWarning
                  }
                  style={{ width: `${Math.max(1.5, 100 - clampedSuccessPct).toFixed(2)}%` }}
                />
              ) : null}
            </>
          ) : null}
        </div>

        <div className={panelStyles.stripFooter}>
          {hasCalls ? (
            <>
              <span>
                {t('usage_analytics.telemetry_strip_success_count', {
                  count: formatCompactNumber(successCalls),
                })}
              </span>
              <span
                className={
                  failedCalls > 0 && successRate !== null && successRate < 95
                    ? successTone === 'danger'
                      ? panelStyles.stripFooterDanger
                      : panelStyles.stripFooterWarning
                    : undefined
                }
              >
                {t('usage_analytics.telemetry_strip_failed_count', {
                  count: formatCompactNumber(failedCalls),
                })}
              </span>
            </>
          ) : (
            <span>{t('usage_analytics.telemetry_kpi_no_samples')}</span>
          )}
        </div>
      </div>

      {/* Zones 2–4: TPS / TTFT / Total Latency */}
      {distributionCells.map((cell) => {
        const stats = cell.stats;
        const hasSamples = Boolean(stats && stats.samples > 0);
        const avgVal = hasSamples && stats && isFiniteStat(stats.avg) ? stats.avg : null;
        const minVal = hasSamples && stats && isFiniteStat(stats.min) ? stats.min : null;
        const maxVal = hasSamples && stats && isFiniteStat(stats.max) ? stats.max : null;
        const hasRange = avgVal !== null && minVal !== null && maxVal !== null;
        const markerPct = hasRange ? computeMarkerPct(minVal, avgVal, maxVal) : null;
        const isActive = activeView === cell.id;

        const tooltipText =
          hasSamples && stats
            ? `${cell.title} · ${t('usage_analytics.telemetry_series_avg')} ${avgVal !== null ? cell.formatter(avgVal) : UNAVAILABLE_COST_DISPLAY} · ${cell.lowLabel} ${minVal !== null ? cell.formatter(minVal) : UNAVAILABLE_COST_DISPLAY} · ${cell.highLabel} ${maxVal !== null ? cell.formatter(maxVal) : UNAVAILABLE_COST_DISPLAY} · ${t('usage_analytics.telemetry_samples_inline', { count: formatCompactNumber(stats.samples) })}`
            : t('usage_analytics.telemetry_kpi_no_samples');
        const accentClasses = ACCENT_CLASSES[cell.accent];
        const content = (
          <>
            <div className={panelStyles.stripHeader}>
              <span className={panelStyles.stripTitleGroup}>
                <span
                  className={`${panelStyles.stripDot} ${accentClasses.dot}`}
                  aria-hidden="true"
                />
                <span className={panelStyles.stripTitle}>{cell.title}</span>
              </span>
              <span className={panelStyles.stripMetaCount}>
                {hasSamples && stats
                  ? t('usage_analytics.telemetry_samples_inline', {
                      count: formatCompactNumber(stats.samples),
                    })
                  : t('usage_analytics.telemetry_kpi_no_samples')}
              </span>
            </div>

            <div className={panelStyles.stripHeroRow}>
              <strong className={panelStyles.stripHeroValue}>
                {avgVal !== null ? cell.formatter(avgVal) : UNAVAILABLE_COST_DISPLAY}
              </strong>
              {avgVal !== null ? (
                <span className={panelStyles.stripAvgTag}>
                  {t('usage_analytics.telemetry_series_avg')}
                </span>
              ) : null}
            </div>

            <div className={panelStyles.stripGaugeTrack} aria-hidden="true">
              {markerPct !== null ? (
                <>
                  <div
                    className={`${panelStyles.stripGaugeFill} ${accentClasses.fill}`}
                    style={{ width: `${markerPct.toFixed(1)}%` }}
                  />
                  <span
                    className={`${panelStyles.stripGaugeMarker} ${accentClasses.marker}`}
                    style={{ left: `${markerPct.toFixed(1)}%` }}
                    data-testid={`telemetry-gauge-marker-${cell.id}`}
                  />
                </>
              ) : null}
            </div>

            <div className={panelStyles.stripFooter}>
              {hasRange ? (
                <>
                  <span>
                    {cell.lowLabel} {cell.formatter(minVal)}
                  </span>
                  <span>
                    {cell.highLabel} {cell.formatter(maxVal)}
                  </span>
                </>
              ) : hasSamples && stats ? (
                <span>
                  {t('usage_analytics.telemetry_samples_inline', {
                    count: formatCompactNumber(stats.samples),
                  })}
                </span>
              ) : (
                <span>{t('usage_analytics.telemetry_kpi_no_samples')}</span>
              )}
            </div>
          </>
        );

        if (onSelectView) {
          return (
            <button
              key={cell.id}
              type="button"
              className={[
                panelStyles.stripCell,
                panelStyles.stripCellInteractive,
                isActive ? accentClasses.activeCell : '',
              ]
                .filter(Boolean)
                .join(' ')}
              aria-pressed={isActive}
              title={tooltipText}
              data-testid={`telemetry-summary-${cell.id}`}
              onClick={() => onSelectView(cell.id)}
            >
              {content}
            </button>
          );
        }

        return (
          <div
            key={cell.id}
            className={panelStyles.stripCell}
            title={tooltipText}
            data-testid={`telemetry-summary-${cell.id}`}
          >
            {content}
          </div>
        );
      })}
    </section>
  );
}
