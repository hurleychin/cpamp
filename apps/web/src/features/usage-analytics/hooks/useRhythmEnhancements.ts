import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useRequestMonitoringAvailability } from '@/hooks/useRequestMonitoringAvailability';
import { useIsRouteActive } from '@/router/routeActivity';
import {
  monitoringAnalyticsApi,
  type AnalyticsRhythmResponse,
  type UsageServiceApiError,
} from '@/services/api/usageService';
import { trackSwrActivity } from '@/services/cache/swrCache';
import { useAuthStore } from '@/stores';
import { buildUsageAnalyticsTelemetryFilters } from '../model/filters';
import {
  resolveRhythmYearBounds,
  type RhythmViewMode,
  type RhythmYearSelection,
} from '../model/rhythmModel';
import type { UseUsageAnalyticsReturn } from './useUsageAnalytics';

export type RhythmEnhancementFailure = 'unavailable' | 'preparing' | 'budget' | 'generic';

export interface RhythmEnhancementsState {
  yearSelection: RhythmYearSelection;
  setYearSelection: (value: RhythmYearSelection) => void;
  yearBounds: { fromMs: number; toMs: number };
  yearResponse: AnalyticsRhythmResponse | null;
  yearLoading: boolean;
  yearFailure: RhythmEnhancementFailure | null;
  retryYear: () => void;
  sessionCounts: ReadonlyMap<number, number> | null;
  sessionResponse: AnalyticsRhythmResponse | null;
  sessionsLoading: boolean;
  sessionsFailure: RhythmEnhancementFailure | null;
  retrySessions: () => void;
}

const classifyRhythmFailure = (error: unknown): RhythmEnhancementFailure => {
  const apiError = error as UsageServiceApiError | undefined;
  const code = apiError?.code ?? '';
  if (apiError?.status === 503 || code === 'session_index_preparing') return 'preparing';
  if (apiError?.status === 400 && code === 'session_query_budget_exceeded') return 'budget';
  if (apiError?.status === 404 || apiError?.status === 405 || apiError?.status === 501) {
    return 'unavailable';
  }
  return 'generic';
};

export const MAX_RHYTHM_ACTIVE_SESSIONS_SPAN_MS = 32 * 24 * 60 * 60 * 1000;

export function useRhythmEnhancements(
  usage: UseUsageAnalyticsReturn,
  viewMode: RhythmViewMode,
  requestActiveSessions: boolean,
  displayTimeZone: string,
  windowBounds: { fromMs: number; toMs: number } | null,
  activeGranularity: 'hour' | 'day' | 'week'
): RhythmEnhancementsState {
  const routeActive = useIsRouteActive();
  const availability = useRequestMonitoringAvailability();
  const apiBase = useAuthStore((state) => state.apiBase);
  const managementKey = useAuthStore((state) => state.managementKey) || undefined;
  const serviceBase = availability.serviceBase || '';
  const readable =
    availability.available ||
    (availability.managerServiceAvailable && availability.reason === 'monitoring_disabled');
  const managerReady = Boolean(serviceBase) && readable;
  const canFetchScoped = usage.sessionsCanFetch !== false;
  const refreshNonce = usage.sessionsRefreshNonce ?? 0;
  const [yearSelection, setYearSelection] = useState<RhythmYearSelection>('rolling365');
  const [yearRevision, setYearRevision] = useState(0);
  const [sessionRevision, setSessionRevision] = useState(0);

  const [yearState, setYearState] = useState<{
    identity: string;
    requestKey: string;
    data: AnalyticsRhythmResponse | null;
    failure: RhythmEnhancementFailure | null;
  }>({ identity: '', requestKey: '', data: null, failure: null });

  const [sessionState, setSessionState] = useState<{
    identity: string;
    requestKey: string;
    data: AnalyticsRhythmResponse | null;
    failure: RhythmEnhancementFailure | null;
  }>({ identity: '', requestKey: '', data: null, failure: null });
  const filters = useMemo(
    () => buildUsageAnalyticsTelemetryFilters(usage.filters, usage.credentialDisplayContext),
    [usage.filters, usage.credentialDisplayContext]
  );
  const filtersJson = useMemo(() => JSON.stringify(filters ?? {}), [filters]);
  const searchQuery =
    (usage.debouncedSearchQuery ?? usage.filters.searchQuery ?? '').trim() || undefined;

  const yearBounds = useMemo(() => {
    // Re-evaluate on refresh so a Rolling 365 tab kept open past local midnight advances cleanly
    // while keeping identical fromMs/toMs (and thus yearDataIdentity) within the same civil day.
    void refreshNonce;
    return resolveRhythmYearBounds(yearSelection, displayTimeZone);
  }, [yearSelection, displayTimeZone, refreshNonce]);

  const logicalKeyScope =
    usage.analyticsSecurityScopeKey ??
    `${usage.filters.apiKeyId ?? ''}|${usage.filters.apiKeyHash}|${(usage.filters.apiKeyHashes ?? []).join(',')}`;
  const securityScope = `${apiBase}|${serviceBase}|${managementKey ?? ''}|${logicalKeyScope}`;
  const needYearGrid =
    routeActive && managerReady && canFetchScoped && usage.activeTab === 'rhythm' && viewMode === 'year';

  const yearDataIdentity = useMemo(
    () =>
      [
        securityScope,
        'year',
        yearBounds.fromMs,
        yearBounds.toMs,
        displayTimeZone,
        filtersJson,
        searchQuery ?? '',
      ].join('|'),
    [
      securityScope,
      yearBounds.fromMs,
      yearBounds.toMs,
      displayTimeZone,
      filtersJson,
      searchQuery,
    ]
  );
  const yearKey = `${yearDataIdentity}|${refreshNonce}|${yearRevision}`;

  const currentYearKeyRef = useRef(yearKey);
  useLayoutEffect(() => {
    currentYearKeyRef.current = yearKey;
  }, [yearKey]);
  useEffect(() => {
    if (!needYearGrid) return;
    const controller = new AbortController();
    let live = true;
    const activeKey = yearKey;
    const activeIdentity = yearDataIdentity;
    void trackSwrActivity(
      monitoringAnalyticsApi.getAnalyticsRhythm(
        serviceBase,
        managementKey,
        {
          mode: 'year_grid',
          from_ms: yearBounds.fromMs,
          to_ms: yearBounds.toMs,
          timezone: displayTimeZone,
          filters,
          search_query: searchQuery,
        },
        controller.signal
      )
    )
      .then((response) => {
        if (!live || controller.signal.aborted || currentYearKeyRef.current !== activeKey) return;
        setYearState({ identity: activeIdentity, requestKey: activeKey, data: response, failure: null });
      })
      .catch((error: unknown) => {
        if (!live || controller.signal.aborted || currentYearKeyRef.current !== activeKey) return;
        const status = (error as UsageServiceApiError | undefined)?.status;
        const isAuthError = status === 401 || status === 403;
        setYearState((prev) => ({
          identity: activeIdentity,
          requestKey: activeKey,
          data: !isAuthError && prev.identity === activeIdentity ? prev.data : null,
          failure: classifyRhythmFailure(error),
        }));
      });
    return () => {
      live = false;
      controller.abort();
    };
  }, [
    needYearGrid,
    yearDataIdentity,
    yearKey,
    serviceBase,
    managementKey,
    yearBounds.fromMs,
    yearBounds.toMs,
    displayTimeZone,
    filters,
    searchQuery,
  ]);

  const sessionBounds = viewMode === 'year' ? null : windowBounds;
  const sessionSpanMs =
    sessionBounds && sessionBounds.toMs > sessionBounds.fromMs
      ? sessionBounds.toMs - sessionBounds.fromMs
      : null;
  const sessionGranularity: 'hour' | 'day' = activeGranularity === 'hour' ? 'hour' : 'day';
  const needActiveSessions =
    routeActive &&
    managerReady &&
    canFetchScoped &&
    usage.activeTab === 'rhythm' &&
    requestActiveSessions &&
    viewMode !== 'year' &&
    activeGranularity !== 'week' &&
    sessionSpanMs !== null &&
    sessionSpanMs <= MAX_RHYTHM_ACTIVE_SESSIONS_SPAN_MS;

  const sessionDataIdentity = useMemo(
    () =>
      [
        securityScope,
        'sessions',
        sessionBounds?.fromMs ?? 0,
        sessionBounds?.toMs ?? 0,
        sessionGranularity,
        displayTimeZone,
        filtersJson,
        searchQuery ?? '',
      ].join('|'),
    [
      securityScope,
      sessionBounds?.fromMs,
      sessionBounds?.toMs,
      sessionGranularity,
      displayTimeZone,
      filtersJson,
      searchQuery,
    ]
  );
  const sessionKey = `${sessionDataIdentity}|${refreshNonce}|${sessionRevision}`;

  const currentSessionKeyRef = useRef(sessionKey);
  useLayoutEffect(() => {
    currentSessionKeyRef.current = sessionKey;
  }, [sessionKey]);
  useEffect(() => {
    if (!needActiveSessions || !sessionBounds) return;
    const controller = new AbortController();
    let live = true;
    const activeKey = sessionKey;
    const activeIdentity = sessionDataIdentity;
    void trackSwrActivity(
      monitoringAnalyticsApi.getAnalyticsRhythm(
        serviceBase,
        managementKey,
        {
          mode: 'active_sessions',
          from_ms: sessionBounds.fromMs,
          to_ms: sessionBounds.toMs,
          granularity: sessionGranularity,
          timezone: displayTimeZone,
          filters,
          search_query: searchQuery,
        },
        controller.signal
      )
    )
      .then((response) => {
        if (!live || controller.signal.aborted || currentSessionKeyRef.current !== activeKey) {
          return;
        }
        setSessionState({ identity: activeIdentity, requestKey: activeKey, data: response, failure: null });
      })
      .catch((error: unknown) => {
        if (!live || controller.signal.aborted || currentSessionKeyRef.current !== activeKey) {
          return;
        }
        const status = (error as UsageServiceApiError | undefined)?.status;
        const isAuthError = status === 401 || status === 403;
        setSessionState((prev) => ({
          identity: activeIdentity,
          requestKey: activeKey,
          data: !isAuthError && prev.identity === activeIdentity ? prev.data : null,
          failure: classifyRhythmFailure(error),
        }));
      });
    return () => {
      live = false;
      controller.abort();
    };
  }, [
    needActiveSessions,
    sessionDataIdentity,
    sessionKey,
    serviceBase,
    managementKey,
    sessionBounds,
    sessionGranularity,
    displayTimeZone,
    filters,
    searchQuery,
  ]);

  const activeYearData =
    canFetchScoped && yearState.identity === yearDataIdentity ? yearState.data : null;
  const activeSessionData =
    canFetchScoped && needActiveSessions && sessionState.identity === sessionDataIdentity
      ? sessionState.data
      : null;
  const sessionCounts = useMemo<ReadonlyMap<number, number> | null>(() => {
    if (!activeSessionData) return null;
    const map = new Map<number, number>();
    for (const item of activeSessionData.session_buckets ?? []) {
      map.set(item.bucket_ms, item.active_sessions);
    }
    return map;
  }, [activeSessionData]);

  const retryYear = useCallback(() => setYearRevision((n) => n + 1), []);
  const retrySessions = useCallback(() => setSessionRevision((n) => n + 1), []);

  return {
    yearSelection,
    setYearSelection,
    yearBounds,
    yearResponse: activeYearData,
    yearLoading: needYearGrid && yearState.requestKey !== yearKey,
    yearFailure: needYearGrid && yearState.requestKey === yearKey ? yearState.failure : null,
    retryYear,
    sessionCounts,
    sessionResponse: activeSessionData,
    sessionsLoading: needActiveSessions && sessionState.requestKey !== sessionKey,
    sessionsFailure:
      needActiveSessions && sessionState.requestKey === sessionKey ? sessionState.failure : null,
    retrySessions,
  };
}
