import { act } from 'react';
import { create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  monitoringAnalyticsApi,
  type AnalyticsRhythmResponse,
} from '@/services/api/usageService';
import type { UseUsageAnalyticsReturn } from '../hooks/useUsageAnalytics';
import { HeatmapTab } from './HeatmapTab';

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => {} },
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      opts ? `${key}:${JSON.stringify(opts)}` : key,
    i18n: { language: 'zh-CN' },
  }),
}));

vi.mock('react-router-dom', () => ({
  useNavigate: () => vi.fn(),
}));

vi.mock('@/hooks/useRequestMonitoringAvailability', () => ({
  useRequestMonitoringAvailability: () => ({
    available: true,
    managerServiceAvailable: true,
    reason: null,
    serviceBase: 'http://127.0.0.1:18575',
  }),
}));

vi.mock('@/router/routeActivity', () => ({
  useIsRouteActive: () => true,
}));

vi.mock('@/stores', () => ({
  useAuthStore: (selector: (state: { apiBase: string; managementKey: string }) => unknown) =>
    selector({ apiBase: 'http://127.0.0.1:18575', managementKey: 'test-key' }),
  useThemeStore: (selector: (state: { resolvedTheme: 'light' | 'dark' }) => unknown) =>
    selector({ resolvedTheme: 'light' }),
}));

vi.mock('../charts/RhythmYearGridChart', () => ({
  RhythmYearGridChart: ({
    grid,
    metric,
  }: {
    grid: { dailyCells: unknown[] };
    metric: string;
  }) => (
    <div data-testid="mock-year-grid" data-metric={metric} data-days={grid.dailyCells.length} />
  ),
}));

vi.mock('../charts/RhythmDateGridChart', () => ({
  RhythmDateGridChart: ({ metric }: { metric: string }) => (
    <div data-testid="mock-date-grid" data-metric={metric} />
  ),
  RhythmWeekdayExtendedChart: ({ metric }: { metric: string }) => (
    <div data-testid="mock-weekday-grid" data-metric={metric} />
  ),
}));

vi.mock('../charts/RhythmCoaxialChart', () => ({
  RhythmCoaxialChart: () => <div data-testid="mock-coaxial" />,
}));

const getText = (node: ReactTestInstance): string =>
  node.children
    .map((child) => {
      if (typeof child === 'string' || typeof child === 'number') return String(child);
      return getText(child);
    })
    .join('');

const makeUsage = (overrides: Partial<UseUsageAnalyticsReturn> = {}): UseUsageAnalyticsReturn => {
  const fromMs = Date.UTC(2026, 11, 21, 0, 0, 0);
  const toMs = Date.UTC(2026, 11, 28, 0, 0, 0);
  return {
    activeTab: 'rhythm',
    filters: {
      timeRange: '7d',
      customFrom: '',
      customTo: '',
      granularity: 'auto',
      model: 'all',
      provider: 'all',
      apiKeyHash: '',
      apiKeyHashes: [],
      apiKeyId: '',
      apiKeyKeyword: '',
      credential: 'all',
      authFile: 'all',
      clientCategory: 'all',
      status: 'all',
      searchQuery: '',
      minLatencyMs: '',
      cacheStatus: 'all',
    },
    debouncedSearchQuery: '',
    bounds: { fromMs, toMs },
    resolvedGranularity: 'hour',
    cube: {
      window: { from_ms: fromMs, to_ms: toMs, granularity: 'hour', timezone: 'UTC' },
      dims: { models: ['gpt-5.2'], providers: ['openai'] },
      rows: [],
      pricing: { unavailable: false, partial: false, priced_calls: 0, total_calls: 0 },
    },
    filteredCubeRows: [],
    rhythmCubeLoaded: true,
    rhythmCubeLoading: false,
    rhythmCubeError: '',
    rhythmCoaxialBuckets: [
      {
        bucketMs: fromMs,
        bucketStartMs: fromMs,
        bucketEndMs: fromMs + 3_600_000,
        label: '12-21 00:00',
        dateKey: '2026-12-21',
        shortDate: '12-21',
        weekday: 1,
        hour: 0,
        tzOffset: 'UTC',
        isDstDuplicate: false,
        status: 'active',
        healthBand: 'healthy',
        calls: 10,
        successCalls: 10,
        failedCalls: 0,
        failureRate: 0,
        totalTokens: 5000,
        inputTokens: 3000,
        outputTokens: 2000,
        cacheReadTokens: 0,
        costUsd: 0.5,
        costUsdRaw: 0.5,
        pricedCalls: 10,
        costPerCall: 0.05,
        cacheHitRate: 0,
        avgLatencyMs: 200,
        latencySamples: 10,
        avgTtftMs: 100,
        ttftSamples: 10,
        avgTps: 40,
        streamCalls: 10,
      },
    ],
    rhythmDateGrid: {
      mode: 'dateHour',
      granularity: 'hour',
      granularityCoarsened: false,
      dates: ['2026-12-21'],
      dateLabels: ['12-21'],
      hours: ['00:00'],
      hasDstDuplicate: false,
      cells: [],
      dailyCells: [],
      weekCount: 1,
      truncatedDaysCount: 0,
    },
    rhythmWeekdayExtended: [],
    heatmap: [],
    heatmapLoaded: true,
    heatmapDataStale: false,
    heatmapMetric: 'requestCount',
    heatmapScaleMode: 'global',
    heatmapHighlights: { requestPeaks: [], costPeaks: [], failureRisks: [] },
    heatmapFirstStoredMs: Date.UTC(2025, 0, 1, 0, 0, 0),
    heatmapRangeContext: null,
    selectedHeatmapCell: null,
    selectedHeatmapDateKey: null,
    heatmapDateCoverage: null,
    heatmapDateError: '',
    heatmapDateLoading: false,
    heatmapDateLoaded: false,
    heatmapDateOptions: [],
    heatmapDetail: null,
    heatmapDetailPricingUnavailable: false,
    summary: null,
    loading: false,
    error: '',
    isTransitioning: false,
    anatomyScope: 'all',
    credentialDisplayContext: {
      credentialNames: {},
      authFileLabels: {},
      authFileToAccount: {},
      accountToAuthFiles: {},
    },
    setFilters: vi.fn(),
    setHeatmapMetric: vi.fn(),
    setHeatmapScaleMode: vi.fn(),
    selectHeatmapCell: vi.fn(),
    selectHeatmapDate: vi.fn(),
    refresh: vi.fn(),
    ...overrides,
  } as unknown as UseUsageAnalyticsReturn;
};

describe('HeatmapTab (UA-07 year grid & activeSessions)', () => {
  let renderer: ReactTestRenderer | null = null;
  let rhythmSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    rhythmSpy = vi.spyOn(monitoringAnalyticsApi, 'getAnalyticsRhythm');
  });

  afterEach(() => {
    if (renderer) {
      act(() => {
        renderer?.unmount();
      });
      renderer = null;
    }
    vi.restoreAllMocks();
  });

  it('does not fetch year_grid or active_sessions until explicitly activated', async () => {
    const usage = makeUsage();
    await act(async () => {
      renderer = create(<HeatmapTab usage={usage} pricingUnavailable={false} />);
    });
    expect(rhythmSpy).not.toHaveBeenCalled();

    const yearResponse: AnalyticsRhythmResponse = {
      mode: 'year_grid',
      generated_at_ms: Date.UTC(2026, 11, 28, 12, 0, 0),
      window: {
        from_ms: Date.UTC(2025, 11, 29, 0, 0, 0),
        to_ms: Date.UTC(2026, 11, 29, 0, 0, 0),
        granularity: 'day',
        timezone: 'UTC',
      },
      first_stored_ms: Date.UTC(2025, 5, 1, 0, 0, 0),
      days: [],
    };
    rhythmSpy.mockResolvedValueOnce(yearResponse);

    const yearButton = renderer!.root.findAllByType('button').find((btn) =>
      getText(btn).includes('usage_analytics.rhythm_view_year')
    );
    expect(yearButton).toBeDefined();

    await act(async () => {
      yearButton!.props.onClick();
    });

    expect(rhythmSpy).toHaveBeenCalledTimes(1);
    expect(rhythmSpy.mock.calls[0][2]).toMatchObject({ mode: 'year_grid', timezone: 'UTC' });
    expect(renderer!.root.findAllByProps({ 'data-testid': 'rhythm-year-selector' })).toHaveLength(1);
    expect(renderer!.root.findAllByProps({ 'data-testid': 'mock-year-grid' })).toHaveLength(1);
    // Year mode renders daily coaxial activity & health strip symmetrically with Date/Weekday views.
    expect(renderer!.root.findAllByProps({ 'data-testid': 'mock-coaxial' })).toHaveLength(1);
  });
  it('shows unsupported filter notice with 1-click clear button in year view', async () => {
    const setFilters = vi.fn();
    const usage = makeUsage({ setFilters });
    rhythmSpy.mockResolvedValueOnce({
      mode: 'year_grid',
      generated_at_ms: Date.UTC(2026, 11, 28, 12, 0, 0),
      window: {
        from_ms: Date.UTC(2025, 11, 29, 0, 0, 0),
        to_ms: Date.UTC(2026, 11, 29, 0, 0, 0),
        granularity: 'day',
        timezone: 'UTC',
      },
      degraded_reason: 'unsupported_event_filters',
      unsupported_filters: ['search_query'],
      days: [],
    });

    await act(async () => {
      renderer = create(<HeatmapTab usage={usage} pricingUnavailable={false} />);
    });

    const yearButton = renderer!.root.findAllByType('button').find((btn) =>
      getText(btn).includes('usage_analytics.rhythm_view_year')
    );
    await act(async () => {
      yearButton!.props.onClick();
    });

    expect(
      renderer!.root.findAllByProps({ 'data-testid': 'rhythm-year-unsupported-filters-notice' })
    ).toHaveLength(1);
    const clearBtn = renderer!.root.findByProps({ 'data-testid': 'rhythm-year-clear-filters-btn' });
    await act(async () => {
      clearBtn.props.onClick();
    });
    // Clears only the unsupported filter reported by backend, preserving authFile & other filters.
    expect(setFilters).toHaveBeenCalledWith({
      searchQuery: '',
    });
  });

  it('blocks Rhythm requests while API-key resolution is pending (sessionsCanFetch=false)', async () => {
    const usage = makeUsage({ sessionsCanFetch: false } as Partial<UseUsageAnalyticsReturn>);
    await act(async () => {
      renderer = create(<HeatmapTab usage={usage} pricingUnavailable={false} />);
    });
    const yearButton = renderer!.root.findAllByType('button').find((btn) =>
      getText(btn).includes('usage_analytics.rhythm_view_year')
    );
    await act(async () => {
      yearButton!.props.onClick();
    });
    expect(rhythmSpy).not.toHaveBeenCalled();
  });

  it('fetches active_sessions on demand when selected from more metrics menu', async () => {
    const usage = makeUsage();
    rhythmSpy.mockResolvedValueOnce({
      mode: 'active_sessions',
      generated_at_ms: Date.UTC(2026, 11, 28, 12, 0, 0),
      window: {
        from_ms: usage.bounds!.fromMs,
        to_ms: usage.bounds!.toMs,
        granularity: 'hour',
        timezone: 'UTC',
      },
      session_buckets: [{ bucket_ms: usage.bounds!.fromMs, active_sessions: 3, attributed_requests: 10 }],
      session_coverage: {
        retained_requests: 10,
        attributed_requests: 10,
        unattributed_requests: 0,
        is_truncated_by_retention: false,
      },
    });

    await act(async () => {
      renderer = create(<HeatmapTab usage={usage} pricingUnavailable={false} />);
    });

    const moreTrigger = renderer!.root.findByProps({ 'data-testid': 'rhythm-more-metrics-trigger' });
    await act(async () => {
      moreTrigger.props.onClick();
    });
    const activeSessionsOpt = renderer!.root
      .findAllByProps({ role: 'option' })
      .find((opt) => getText(opt).includes('usage_analytics.rhythm_metric_activeSessions'));
    expect(activeSessionsOpt).toBeDefined();

    await act(async () => {
      activeSessionsOpt!.props.onClick();
    });

    expect(rhythmSpy).toHaveBeenCalledTimes(1);
    expect(rhythmSpy.mock.calls[0][2]).toMatchObject({
      mode: 'active_sessions',
      granularity: 'hour',
      timezone: 'UTC',
    });
  });

  it('evicts cached year data when active_sessions receives 403 and when sessionsCanFetch drops', async () => {
    const usage = makeUsage();
    const yearPayload: AnalyticsRhythmResponse = {
      mode: 'year_grid',
      generated_at_ms: Date.UTC(2026, 11, 28, 12, 0, 0),
      window: { from_ms: Date.UTC(2026, 0, 1), to_ms: Date.UTC(2026, 11, 29), granularity: 'day', timezone: 'UTC' },
      first_stored_ms: Date.UTC(2026, 0, 1),
      coverage_start_ms: Date.UTC(2026, 0, 1),
      days: [
        {
          day_ms: Date.UTC(2026, 11, 28),
          calls: 10,
          failed_calls: 0,
          total_tokens: 1000,
          input_tokens: 800,
          output_tokens: 200,
          reasoning_tokens: 0,
          cached_tokens: 0,
          cache_read_tokens: 0,
          cache_creation_tokens: 0,
          cost_usd: 0.2,
          priced_calls: 10,
          latency_sum_ms: 1000,
          latency_samples: 10,
          ttft_sum_ms: 200,
          ttft_samples: 10,
          stream_calls: 0,
          stream_output_tokens: 0,
          stream_decode_ms_sum: 0,
        },
      ],
    };
    const authErr = Object.assign(new Error('forbidden'), { status: 403 });
    rhythmSpy
      .mockResolvedValueOnce(yearPayload)
      .mockRejectedValueOnce(authErr)
      .mockResolvedValueOnce(yearPayload)
      .mockResolvedValueOnce(yearPayload);

    await act(async () => {
      renderer = create(<HeatmapTab usage={usage} pricingUnavailable={false} />);
    });

    // 1. Load Year view.
    const yearBtn = renderer!.root
      .findAllByType('button')
      .find((b) => getText(b).includes('usage_analytics.rhythm_view_year'));
    await act(async () => { yearBtn!.props.onClick(); });
    expect(rhythmSpy).toHaveBeenCalledTimes(1);

    // 2. Switch to Date view and trigger active_sessions -> 403 must evict Year state + cache.
    const dateBtn = renderer!.root
      .findAllByType('button')
      .find((b) => getText(b).includes('usage_analytics.rhythm_view_dateHour'));
    await act(async () => { dateBtn!.props.onClick(); });
    const moreTrigger = renderer!.root.findByProps({ 'data-testid': 'rhythm-more-metrics-trigger' });
    await act(async () => { moreTrigger.props.onClick(); });
    const activeSessionsOpt = renderer!.root
      .findAllByProps({ role: 'option' })
      .find((opt) => getText(opt).includes('usage_analytics.rhythm_metric_activeSessions'));
    await act(async () => { activeSessionsOpt!.props.onClick(); });
    expect(rhythmSpy).toHaveBeenCalledTimes(2);

    // 3. Returning to Year view must re-fetch (NOT replay evicted authorized Year data).
    const yearBtnAgain = renderer!.root
      .findAllByType('button')
      .find((b) => getText(b).includes('usage_analytics.rhythm_view_year'));
    await act(async () => { yearBtnAgain!.props.onClick(); });
    expect(rhythmSpy).toHaveBeenCalledTimes(3);

    // 4. Temporary loss of sessionsCanFetch (true -> false -> true) must evict and re-fetch.
    await act(async () => {
      renderer!.update(<HeatmapTab usage={{ ...usage, sessionsCanFetch: false }} pricingUnavailable={false} />);
    });
    await act(async () => {
      renderer!.update(<HeatmapTab usage={{ ...usage, sessionsCanFetch: true }} pricingUnavailable={false} />);
    });
    expect(rhythmSpy).toHaveBeenCalledTimes(4);
  });

  it('revalidates stale Year data after a transient refresh failure when leaving and returning to Year view', async () => {
    const usage = makeUsage({ sessionsRefreshNonce: 0 });
    const dayBase = {
      day_ms: Date.UTC(2026, 11, 28),
      calls: 10,
      failed_calls: 0,
      total_tokens: 1000,
      input_tokens: 800,
      output_tokens: 200,
      reasoning_tokens: 0,
      cached_tokens: 0,
      cache_read_tokens: 0,
      cache_creation_tokens: 0,
      cost_usd: 0.2,
      priced_calls: 10,
      latency_sum_ms: 1000,
      latency_samples: 10,
      ttft_sum_ms: 200,
      ttft_samples: 10,
      stream_calls: 0,
      stream_output_tokens: 0,
      stream_decode_ms_sum: 0,
    };
    const yearPayload1: AnalyticsRhythmResponse = {
      mode: 'year_grid',
      generated_at_ms: Date.UTC(2026, 11, 28, 12, 0, 0),
      window: { from_ms: Date.UTC(2026, 0, 1), to_ms: Date.UTC(2026, 11, 29), granularity: 'day', timezone: 'UTC' },
      first_stored_ms: Date.UTC(2026, 0, 1),
      coverage_start_ms: Date.UTC(2026, 0, 1),
      days: [dayBase],
    };
    const yearPayload2: AnalyticsRhythmResponse = {
      ...yearPayload1,
      days: [{ ...dayBase, calls: 42 }],
    };
    rhythmSpy
      .mockResolvedValueOnce(yearPayload1)
      .mockRejectedValueOnce(Object.assign(new Error('transient'), { status: 500 }))
      .mockResolvedValueOnce(yearPayload2);

    await act(async () => {
      renderer = create(<HeatmapTab usage={usage} pricingUnavailable={false} />);
    });
    const yearBtn = renderer!.root
      .findAllByType('button')
      .find((b) => getText(b).includes('usage_analytics.rhythm_view_year'));
    await act(async () => { yearBtn!.props.onClick(); });
    expect(rhythmSpy).toHaveBeenCalledTimes(1);

    // Refresh fails with transient 500: previous data remains visible alongside error.
    await act(async () => {
      renderer!.update(
        <HeatmapTab usage={makeUsage({ sessionsRefreshNonce: 1 })} pricingUnavailable={false} />
      );
    });
    expect(rhythmSpy).toHaveBeenCalledTimes(2);
    expect(renderer!.root.findAllByProps({ 'data-testid': 'mock-year-grid' })).toHaveLength(1);

    // Leaving Year and returning must revalidate (not treat stale fallback as current for nonce=1).
    const dateBtn = renderer!.root
      .findAllByType('button')
      .find((b) => getText(b).includes('usage_analytics.rhythm_view_dateHour'));
    await act(async () => { dateBtn!.props.onClick(); });
    const yearBtnAgain = renderer!.root
      .findAllByType('button')
      .find((b) => getText(b).includes('usage_analytics.rhythm_view_year'));
    await act(async () => { yearBtnAgain!.props.onClick(); });
    expect(rhythmSpy).toHaveBeenCalledTimes(3);
  });
});
