import { useTranslation } from 'react-i18next';
import { IconInfo, IconTriangleAlert } from '@/components/ui/icons';
import {
  ChartCardSkeleton,
  MetricSummaryGridSkeleton,
  WorkspaceTableSkeleton,
} from '@/components/ui/Skeleton';
import { formatCompactNumber } from '@/utils/usage';
import { PerformanceChart } from '../charts/PerformanceChart';
import type { UseUsageAnalyticsReturn } from '../hooks/useUsageAnalytics';
import { formatLocalDateTime } from '../model/filters';
import type { EntityDrawerTarget } from './EntityDetailDrawer';
import { ModelProviderMatrixPanel } from './ModelProviderMatrixPanel';
import { MoversPanel } from './MoversPanel';
import { PerformanceSummaryStrip } from './PerformanceSummaryStrip';
import { StabilityLanesPanel } from './StabilityLanesPanel';
import { SubstitutionPairsPanel } from './SubstitutionPairsPanel';
import styles from '../UsageAnalyticsPage.module.scss';
import panelStyles from './PerformancePanels.module.scss';

export interface PerformanceTabProps {
  usage: UseUsageAnalyticsReturn;
  onInspectEntity?: (target: EntityDrawerTarget) => void;
  matrixViewMode?: 'cross_provider' | 'dimension';
  onMatrixViewModeChange?: (mode: 'cross_provider' | 'dimension') => void;
  suppressErrorBanner?: boolean;
}

export function PerformanceTab({
  usage,
  onInspectEntity,
  matrixViewMode,
  onMatrixViewModeChange,
  suppressErrorBanner = false,
}: PerformanceTabProps) {
  const { t, i18n } = useTranslation();
  const telemetry = usage.telemetryData;
  const summary = telemetry?.summary;
  const displayedDimension = telemetry?.dimension ?? usage.perfDimension;
  const effectiveSelectedDimension = usage.isTransitioning
    ? usage.perfDimension
    : displayedDimension;
  const effectiveTpsMode = telemetry?.tps_mode ?? usage.tpsMode;
  const displayedBounds = telemetry?.window
    ? { fromMs: telemetry.window.from_ms, toMs: telemetry.window.to_ms }
    : usage.bounds;
  const drilldownsDisabled = Boolean(usage.telemetryDataStale || usage.isTransitioning);
  const isInitialLoading = Boolean(
    usage.telemetryLoading && !telemetry && !usage.telemetryError && !usage.isTransitioning
  );
  const anySampled = Boolean(
    summary && (summary.latency.sampled || summary.ttft.sampled || summary.tps.sampled)
  );
  const isRetentionTruncated = Boolean(telemetry?.coverage.is_truncated_by_retention);
  const telemetryGranularity: 'hour' | 'day' =
    telemetry?.window.granularity === 'day'
      ? 'day'
      : telemetry?.window.granularity === 'hour'
        ? 'hour'
        : usage.resolvedGranularity;
  return (
    <div
      className={styles.tabContent}
      aria-busy={usage.isTransitioning || isInitialLoading || undefined}
      data-testid="performance-tab"
    >
      {!suppressErrorBanner && usage.telemetryError ? (
        <div className={styles.alertPanel} role="alert" data-testid="telemetry-error-banner">
          <IconTriangleAlert size={18} />
          <div>
            <strong>{t('usage_analytics.telemetry_error_title')}</strong>
            <span>{usage.telemetryError}</span>
          </div>
        </div>
      ) : null}

      {isInitialLoading ? (
        <>
          <MetricSummaryGridSkeleton
            count={4}
            columns={4}
            label={t('common.loading')}
            testId="telemetry-kpi-skeleton"
          />
          <ChartCardSkeleton
            height={300}
            label={t('common.loading')}
            testId="telemetry-chart-skeleton"
          />
          <WorkspaceTableSkeleton
            rows={5}
            columns={6}
            label={t('common.loading')}
            testId="telemetry-table-skeleton"
          />
        </>
      ) : (
        <>
      {telemetry && isRetentionTruncated ? (
        <div className={styles.telemetryStatusBanner} data-testid="telemetry-coverage-banner">
          <div className={styles.telemetryBannerLead}>
            <span
              className={`status-pill ${anySampled ? 'is-warning' : 'is-info'}`}
              data-testid="telemetry-sampling-badge"
            >
              {anySampled
                ? t('usage_analytics.telemetry_sampled_badge')
                : t('usage_analytics.telemetry_exact_badge')}
            </span>

            <span className={styles.telemetryBannerNote} data-testid="telemetry-retention-notice">
              <IconInfo size={14} />
              <span>
                {t('usage_analytics.telemetry_retention_truncated_notice', {
                  retained: formatCompactNumber(telemetry.coverage.retained_requests),
                  fact: formatCompactNumber(telemetry.coverage.fact_requests),
                })}
                {telemetry.coverage.retention_start_ms
                  ? ` (${formatLocalDateTime(
                      telemetry.coverage.retention_start_ms,
                      i18n.language || 'en-US'
                    )})`
                  : ''}
              </span>
            </span>
          </div>
        </div>
      ) : telemetry && anySampled ? (
        <div className={panelStyles.compactCoverageRow} data-testid="telemetry-coverage-banner">
          <span className="status-pill is-warning" data-testid="telemetry-sampling-badge">
            {t('usage_analytics.telemetry_sampled_badge')}
          </span>
        </div>
      ) : null}
      <PerformanceSummaryStrip
        summary={summary}
        tpsMode={effectiveTpsMode}
        activeView={usage.perfView}
        onSelectView={usage.perfView === 'scatter' ? usage.setPerfView : undefined}
      />

      <PerformanceChart
        buckets={telemetry?.buckets ?? []}
        scatter={telemetry?.scatter ?? []}
        summary={summary}
        granularity={telemetryGranularity}
        view={usage.perfView}
        onViewChange={usage.setPerfView}
        tpsMode={usage.tpsMode}
        onTpsModeChange={usage.setTpsMode}
        loading={usage.telemetryLoading}
      />
      <ModelProviderMatrixPanel
        matrixRows={telemetry?.model_provider_matrix ?? []}
        dimensionRows={telemetry?.by_dimension ?? []}
        dimension={displayedDimension}
        selectedDimension={effectiveSelectedDimension}
        onDimensionChange={usage.setPerfDimension}
        viewMode={matrixViewMode}
        onViewModeChange={onMatrixViewModeChange}
        tpsMode={effectiveTpsMode}
        isTransitioning={usage.isTransitioning}
        bounds={displayedBounds}
        activeFilters={usage.filters}
        credentialDisplayContext={usage.credentialDisplayContext}
        rankings={usage.cubeDataStale ? undefined : usage.rankings}
        onInspectEntity={onInspectEntity}
        drilldownsDisabled={drilldownsDisabled}
      />

      <MoversPanel
        movers={
          telemetry?.movers ?? {
            risers: [],
            fallers: [],
            baseline_mode: 'unavailable',
          }
        }
        dimension={displayedDimension}
        selectedDimension={effectiveSelectedDimension}
        onDimensionChange={usage.setPerfDimension}
        isTransitioning={usage.isTransitioning}
        credentialDisplayContext={usage.credentialDisplayContext}
      />

      <StabilityLanesPanel
        buckets={telemetry?.buckets ?? []}
        failureGroups={telemetry?.failure_groups ?? []}
        granularity={telemetryGranularity}
        bounds={displayedBounds}
        activeFilters={usage.filters}
        credentialDisplayContext={usage.credentialDisplayContext}
        drilldownsDisabled={drilldownsDisabled}
      />

      <SubstitutionPairsPanel
        pairs={telemetry?.substitution_pairs ?? []}
        missingResponseModelCalls={telemetry?.coverage.missing_response_model_calls ?? 0}
        bounds={displayedBounds}
        activeFilters={usage.filters}
        credentialDisplayContext={usage.credentialDisplayContext}
        drilldownsDisabled={drilldownsDisabled}
      />
        </>
      )}
    </div>
  );
}
