import { useTranslation } from 'react-i18next';
import { IconInfo } from '@/components/ui/icons';
import type { AnalyticsTelemetryResponse } from '@/services/api/usageService';
import { formatCompactNumber } from '@/utils/usage';
import { formatLocalDateTime } from '../model/filters';
import styles from '../UsageAnalyticsPage.module.scss';
import panelStyles from './PerformancePanels.module.scss';

export interface TelemetryCoverageBannerProps {
  telemetry: AnalyticsTelemetryResponse | null;
}

export function TelemetryCoverageBanner({ telemetry }: TelemetryCoverageBannerProps) {
  const { t, i18n } = useTranslation();
  if (!telemetry) return null;

  const summary = telemetry.summary;
  const anySampled = Boolean(
    summary && (summary.latency.sampled || summary.ttft.sampled || summary.tps.sampled)
  );
  const isRetentionTruncated = Boolean(telemetry.coverage.is_truncated_by_retention);

  if (isRetentionTruncated) {
    return (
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
    );
  }

  if (anySampled) {
    return (
      <div className={panelStyles.compactCoverageRow} data-testid="telemetry-coverage-banner">
        <span className="status-pill is-warning" data-testid="telemetry-sampling-badge">
          {t('usage_analytics.telemetry_sampled_badge')}
        </span>
      </div>
    );
  }

  return null;
}
