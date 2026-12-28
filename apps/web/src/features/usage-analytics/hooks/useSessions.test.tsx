import { useEffect } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { USAGE_ANALYTICS_DEFAULT_FILTERS } from '../model/filters';
import type { UseUsageAnalyticsReturn } from './useUsageAnalytics';
import { useSessions, type SessionsState } from './useSessions';

const mocks = vi.hoisted(() => ({
  auth: { apiBase: 'cpa', managementKey: 'key-a' },
  list: vi.fn(), detail: vi.fn(),
}));
vi.mock('@/stores', () => ({ useAuthStore: (selector: (value: typeof mocks.auth) => unknown) => selector(mocks.auth) }));
vi.mock('@/hooks/useRequestMonitoringAvailability', () => ({ useRequestMonitoringAvailability: () => ({ available: true, managerServiceAvailable: true, serviceBase: 'manager', reason: '' }) }));
vi.mock('@/services/api/usageService', () => ({ monitoringAnalyticsApi: { getAnalyticsSessions: mocks.list, getAnalyticsSessionDetail: mocks.detail } }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const metrics = { requests: 1, failed_requests: 0, total_tokens: 10, cost_usd: null, priced_requests: 0, cache_hit_rate: null };
const row = { ref: 'opaque', reconcile_key: 'opaque-reconciliation-key', label: 'masked', first_ms: 1, last_ms: 2, child_count: 0, client_categories: [], models: [], own: metrics, inclusive: metrics, anomalies: [] };
const response = { generated_at_ms: 5, window: { from_ms: 1, to_ms: 4 }, coverage: { retained_requests: 1, attributed_requests: 1, is_truncated_by_retention: false }, summary: { active_roots: 1, unattributed_requests: 0, root_metrics: metrics, child_metrics: metrics, anomalies: {} }, total: 1, rows: [row], next_cursor: null };
const usage = { activeTab: 'sessions', filters: USAGE_ANALYTICS_DEFAULT_FILTERS, browserTimeZone: 'UTC', bounds: { fromMs: 1, toMs: 4 }, sessionsCanFetch: true, sessionsRefreshNonce: 0, debouncedSearchQuery: '' } as unknown as UseUsageAnalyticsReturn;

describe('useSessions', () => {
  let renderer: ReactTestRenderer | undefined;
  let current: SessionsState;
  function Harness({ value }: { value: UseUsageAnalyticsReturn }) {
    const state = useSessions(value);
    useEffect(() => { current = state; }, [state]);
    return null;
  }
  afterEach(() => { renderer?.unmount(); renderer = undefined; vi.resetAllMocks(); mocks.auth.managementKey = 'key-a'; });

  it('uses manager service, picks requests for standalone and tree for multi-child sessions, and loads exact detail on selection', async () => {
    const treeRow = { ...row, ref: 'opaque-tree', child_count: 2 };
    mocks.list.mockResolvedValue({ ...response, rows: [row, treeRow] });
    mocks.detail.mockImplementation((_base, _key, req) => Promise.resolve({
      session: req.session_ref === treeRow.ref ? treeRow : row,
      section: req.section,
      total: 0,
      nodes: [],
      timeline: [],
      composition: [],
      requests: [],
      next_cursor: null,
    }));
    await act(async () => { renderer = create(<Harness value={usage} />); });
    expect(mocks.list).toHaveBeenCalledWith('manager', 'key-a', expect.objectContaining({ from_ms: 1, to_ms: 4, sort: 'recent', limit: 25 }), expect.any(AbortSignal));
    expect(mocks.detail).not.toHaveBeenCalled();
    // Standalone row (0 children) defaults to requests instead of a redundant 1-row tree.
    await act(async () => current.select(row));
    expect(current.section).toBe('requests');
    expect(mocks.detail).toHaveBeenCalledWith('manager', 'key-a', { session_ref: 'opaque', section: 'requests', limit: 25 }, expect.any(AbortSignal));
    // Multi-child row defaults to tree.
    await act(async () => current.select(treeRow));
    expect(current.section).toBe('tree');
    expect(mocks.detail).toHaveBeenLastCalledWith('manager', 'key-a', { session_ref: 'opaque-tree', section: 'tree', limit: 25 }, expect.any(AbortSignal));
    await act(async () => current.setSection('requests'));
    expect(mocks.detail).toHaveBeenLastCalledWith('manager', 'key-a', { session_ref: 'opaque-tree', section: 'requests', limit: 25 }, expect.any(AbortSignal));
    await act(async () => current.setDetailScopeMode('full_retention'));
    expect(mocks.detail).toHaveBeenLastCalledWith('manager', 'key-a', { session_ref: 'opaque-tree', section: 'requests', scope_mode: 'full_retention', limit: 25 }, expect.any(AbortSignal));
    // Selecting a new session resets detailScopeMode back to window.
    await act(async () => current.select(row));
    expect(current.detailScopeMode).toBe('window');
  });

  it('keeps same-scope data while refreshing but rejects a late response after an auth change', async () => {
    let resolveLate!: (value: typeof response) => void;
    mocks.list.mockResolvedValueOnce(response).mockImplementationOnce(() => new Promise((resolve) => { resolveLate = resolve; })).mockResolvedValue(response);
    await act(async () => { renderer = create(<Harness value={usage} />); });
    await act(async () => { renderer!.update(<Harness value={{ ...usage, sessionsRefreshNonce: 1 }} />); });
    expect(current.snapshot?.pages[0].rows[0].label).toBe('masked');
    mocks.auth.managementKey = 'key-b';
    await act(async () => { renderer!.update(<Harness value={{ ...usage, sessionsRefreshNonce: 1 }} />); });
    await act(async () => { resolveLate({ ...response, rows: [{ ...row, label: 'old' }] }); });
    expect(current.snapshot?.pages[0].rows[0].label).toBe('masked');
    expect(mocks.list).toHaveBeenLastCalledWith('manager', 'key-b', expect.anything(), expect.any(AbortSignal));
  });

  it('retains the page, selection and active detail section across a failed and successful refresh', async () => {
    const freshRow = { ...row, ref: 'fresh' };
    const pageOne = { ...response, total: 26, next_cursor: 'next' };
    const pageTwo = { ...response, total: 26, page: 2, previous_cursor: 'previous' };
    mocks.list.mockResolvedValueOnce(pageOne).mockResolvedValueOnce(pageTwo).mockRejectedValueOnce({ status: 500 })
      .mockResolvedValueOnce({ ...pageTwo, rows: [freshRow], selected_session: freshRow })
      .mockResolvedValueOnce(pageOne);
    mocks.detail.mockImplementation((_base, _key, request) => Promise.resolve({
      session: request.session_ref === row.ref ? row : freshRow,
      section: request.section, nodes: [], timeline: [], composition: [], requests: [], next_cursor: null,
    }));
    await act(async () => { renderer = create(<Harness value={usage} />); });
    await act(async () => current.movePage(1));
    await act(async () => current.select(row));
    await act(async () => current.setSection('requests'));
    await act(async () => { renderer!.update(<Harness value={{ ...usage, sessionsRefreshNonce: 1 }} />); });
    expect(current.row?.ref).toBe(row.ref);
    expect(current.detail?.pages[0].section).toBe('requests');
    await act(async () => { renderer!.update(<Harness value={{ ...usage, sessionsRefreshNonce: 2 }} />); });
    expect(mocks.list).toHaveBeenLastCalledWith('manager', 'key-a', expect.objectContaining({ page: 2, selected_key: row.reconcile_key }), expect.any(AbortSignal));
    expect(current.snapshot?.page).toBe(1);
    expect(current.row?.ref).toBe(freshRow.ref);
    expect(current.detail?.pages[0].session.ref).toBe(freshRow.ref);
    expect(current.section).toBe('requests');
    await act(async () => current.select(null));
    await act(async () => current.movePage(0));
    expect(mocks.list).toHaveBeenLastCalledWith('manager', 'key-a', { cursor: 'previous', limit: 25 }, expect.any(AbortSignal));
  });

  it('retries a failed detail read without closing the drawer or refreshing the list', async () => {
    mocks.list.mockResolvedValue(response);
    mocks.detail.mockRejectedValueOnce({ status: 500 }).mockResolvedValueOnce({
      session: row, section: 'requests', nodes: [], timeline: [], composition: [], requests: [], next_cursor: null,
    });
    await act(async () => { renderer = create(<Harness value={usage} />); });
    await act(async () => current.select(row));
    expect(current.detailFailure).toBe('other');
    await act(async () => current.retryDetail());
    expect(current.row?.ref).toBe(row.ref);
    expect(current.detail?.pages[0].session.ref).toBe(row.ref);
    expect(mocks.list).toHaveBeenCalledTimes(1);
  });

  it('revokes the snapshot on detail authorization failure and ignores a late list refresh', async () => {
    let resolveRefresh!: (value: typeof response) => void;
    let rejectDetail!: (error: unknown) => void;
    mocks.list.mockResolvedValueOnce(response).mockImplementationOnce(() => new Promise((resolve) => { resolveRefresh = resolve; }));
    mocks.detail.mockImplementationOnce(() => new Promise((_, reject) => { rejectDetail = reject; }));
    await act(async () => { renderer = create(<Harness value={usage} />); });
    await act(async () => current.select(row));
    await act(async () => { renderer!.update(<Harness value={{ ...usage, sessionsRefreshNonce: 1 }} />); });
    await act(async () => { rejectDetail({ status: 403 }); });
    expect(current.snapshot).toBeNull();
    await act(async () => { resolveRefresh(response); });
    expect(current.snapshot).toBeNull();
  });

  it('settles the current list refresh when a pending detail page loses authorization', async () => {
    let rejectPage!: (error: unknown) => void;
    mocks.list.mockResolvedValueOnce(response).mockImplementationOnce(() => new Promise(() => {}));
    mocks.detail.mockResolvedValueOnce({ session: row, section: 'requests', nodes: [], timeline: [], composition: [], requests: [], next_cursor: 'more' })
      .mockImplementationOnce(() => new Promise((_, reject) => { rejectPage = reject; }));
    await act(async () => { renderer = create(<Harness value={usage} />); });
    await act(async () => current.select(row));
    await act(async () => current.moveDetailPage(1));
    await act(async () => { renderer!.update(<Harness value={{ ...usage, sessionsRefreshNonce: 1 }} />); });
    await act(async () => rejectPage({ status: 403 }));
    expect(current.snapshot).toBeNull();
    expect(current.loading).toBe(false);
    expect(current.failure).toBe('other');
  });

  it('keeps Today data in the same period but hides it after midnight, even if the new read fails', async () => {
    const today = { ...usage, filters: { ...usage.filters, timeRange: 'today' as const } };
    mocks.list.mockResolvedValueOnce(response).mockRejectedValue({ status: 500 });
    await act(async () => { renderer = create(<Harness value={today} />); });
    await act(async () => { renderer!.update(<Harness value={{ ...today, bounds: { fromMs: 1, toMs: 5 } }} />); });
    expect(current.snapshot?.pages[0].rows[0].label).toBe('masked');
    await act(async () => { renderer!.update(<Harness value={{ ...today, bounds: { fromMs: 100, toMs: 110 } }} />); });
    expect(current.snapshot).toBeNull();
    expect(current.failure).toBe('other');
  });

  it('does not invalidate the list while search input is still being typed', async () => {
    mocks.list.mockResolvedValue(response);
    await act(async () => { renderer = create(<Harness value={usage} />); });
    const typing = { ...usage, filters: { ...usage.filters, searchQuery: 'model' } };
    await act(async () => { renderer!.update(<Harness value={typing} />); });
    expect(current.snapshot?.pages[0].rows[0].label).toBe('masked');
    expect(mocks.list).toHaveBeenCalledTimes(1);
    await act(async () => { renderer!.update(<Harness value={{ ...typing, debouncedSearchQuery: 'model' }} />); });
    expect(mocks.list).toHaveBeenCalledTimes(2);
    expect(mocks.list).toHaveBeenLastCalledWith('manager', 'key-a', expect.objectContaining({ search_query: 'model' }), expect.any(AbortSignal));
  });

  it('keeps the summary snapshot mounted when switching sort or page size and resets to page 1', async () => {
    let resolveCostSort!: (value: typeof response) => void;
    const pageOne = { ...response, total: 30, next_cursor: 'next' };
    const pageTwo = { ...response, total: 30, page: 2, previous_cursor: 'prev' };
    mocks.list
      .mockResolvedValueOnce(pageOne)
      .mockResolvedValueOnce(pageTwo)
      .mockImplementationOnce(() => new Promise((resolve) => { resolveCostSort = resolve; }));
    await act(async () => { renderer = create(<Harness value={usage} />); });
    await act(async () => current.movePage(1));
    expect(current.snapshot?.page).toBe(1);
    await act(async () => current.setSort('cost'));
    // Summary snapshot stays mounted while the sorted list loads, and request resets to page 1.
    expect(current.snapshot).not.toBeNull();
    expect(current.loading).toBe(true);
    expect(mocks.list).toHaveBeenLastCalledWith('manager', 'key-a', expect.objectContaining({ sort: 'cost', page: undefined }), expect.any(AbortSignal));
    await act(async () => { resolveCostSort({ ...response, rows: [{ ...row, ref: 'sorted-1', label: 'Session 1' }] }); });
    expect(current.snapshot?.page).toBe(0);
    expect(current.snapshot?.pages[0].rows[0].ref).toBe('sorted-1');
    expect(current.loading).toBe(false);
  });

  it('omits scope_mode on default window detail requests and clears cached detail pages on scope switch', async () => {
    mocks.list.mockResolvedValueOnce(response);
    mocks.detail
      .mockResolvedValueOnce({ session: row, section: 'requests', scope_mode: 'window', nodes: [], timeline: [], composition: [], requests: [], next_cursor: 'p2' })
      .mockResolvedValueOnce({ session: row, section: 'requests', scope_mode: 'full_retention', nodes: [], timeline: [], composition: [], requests: [], next_cursor: null })
      .mockResolvedValueOnce({ session: row, section: 'requests', scope_mode: 'window', nodes: [], timeline: [], composition: [], requests: [], next_cursor: null });
    await act(async () => { renderer = create(<Harness value={usage} />); });
    await act(async () => current.select(row));
    expect(mocks.detail).toHaveBeenCalledTimes(1);
    expect(mocks.detail.mock.calls[0][2]).not.toHaveProperty('scope_mode');

    await act(async () => current.setDetailScopeMode('full_retention'));
    expect(mocks.detail).toHaveBeenCalledTimes(2);
    expect(mocks.detail.mock.calls[1][2]).toMatchObject({ scope_mode: 'full_retention' });

    await act(async () => current.setDetailScopeMode('window'));
    expect(mocks.detail).toHaveBeenCalledTimes(3);
    expect(mocks.detail.mock.calls[2][2]).not.toHaveProperty('scope_mode');
    expect(current.detail?.page).toBe(0);
  });
});
