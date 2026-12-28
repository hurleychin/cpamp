import { act } from 'react';
import { create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import type {
  AnalyticsSessionCompositionRow,
  AnalyticsSessionDetailResponse,
  AnalyticsSessionRow,
} from '@/services/api/usageService';
import type { SessionsState } from '../hooks/useSessions';
import { SessionDetailDrawer } from './SessionDetailDrawer';

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => {} },
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      opts ? `${key}:${JSON.stringify(opts)}` : key,
    i18n: { language: 'zh-CN' },
  }),
}));

vi.mock('@/components/ui/Drawer', () => ({
  Drawer: ({ open, children }: { open: boolean; children: React.ReactNode }) =>
    open ? <div data-testid="mock-drawer">{children}</div> : null,
}));

vi.mock('../charts/SessionTimelineChart', () => ({
  SessionTimelineChart: () => null,
}));

const getText = (node: ReactTestInstance): string =>
  node.children
    .map(child => {
      if (typeof child === 'string' || typeof child === 'number') return String(child);
      return getText(child);
    })
    .join('');

const makeSessionRow = (): AnalyticsSessionRow => ({
  ref: 'sess-1',
  reconcile_key: 'rk-1',
  label: 'Session 1',
  first_ms: 1797206400000,
  last_ms: 1797210000000,
  child_count: 1,
  client_categories: ['omp'],
  models: ['deepseek-v4.1-flash'],
  own: {
    requests: 100,
    failed_requests: 0,
    total_tokens: 100_000,
    cost_usd: 0.5,
    priced_requests: 100,
    cache_hit_rate: 0.9,
  },
  inclusive: {
    requests: 636,
    failed_requests: 27,
    total_tokens: 132_200_000,
    cost_usd: 0.85,
    priced_requests: 636,
    cache_hit_rate: 0.98,
  },
  anomalies: [],
});

const makeState = (composition: AnalyticsSessionCompositionRow[]): SessionsState => {
  const row = makeSessionRow();
  const detailPage: AnalyticsSessionDetailResponse = {
    session: row,
    section: 'composition',
    total: composition.length,
    nodes: [],
    timeline: [],
    composition,
    requests: [],
    next_cursor: null,
  };
  const scope = { key: 'test' } as const;
  return {
    sort: 'recent',
    setSort: vi.fn(),
    pageSize: 25,
    setPageSize: vi.fn(),
    snapshot: null,
    row,
    section: 'composition',
    setSection: vi.fn(),
    detailScopeMode: 'window',
    setDetailScopeMode: vi.fn(),
    detail: {
      scope: { scope, ref: row.ref, selection: row.reconcile_key, section: 'composition', scopeMode: 'window', revision: 0 },
      section: 'composition',
      pages: [detailPage],
      page: 0,
    },
    failure: null,
    detailFailure: null,
    loading: false,
    detailLoading: false,
    movePage: vi.fn(),
    moveDetailPage: vi.fn(),
    select: vi.fn(),
    retry: vi.fn(),
    retryDetail: vi.fn(),
  };
};

describe('SessionDetailDrawer concrete credential composition', () => {
  it('renders strictly backend-projected credential metadata, disambiguates colliding prefixes, and preserves literal and anonymous fallbacks', () => {
    const composition: AnalyticsSessionCompositionRow[] = [
      {
        dimension: 'model',
        label: 'deepseek-v4.1-flash',
        metrics: { requests: 636, failed_requests: 27, total_tokens: 132_200_000, cost_usd: 0.85, priced_requests: 636, cache_hit_rate: 0.98 },
      },
      // 0. Index-only projected credential renders its projected auth_index and provider directly
      {
        dimension: 'credential',
        label: 'e37bdf478d1b4244',
        provider: 'codex',
        credential_id: 'e37bdf478d1b4244',
        auth_index: 'e37bdf478d1b4244',
        metrics: { requests: 284, failed_requests: 0, total_tokens: 60_000_000, cost_usd: 0.28, priced_requests: 284, cache_hit_rate: 0.988 },
      },
      // 1 & 2. Duplicate auth_label under same provider with colliding 8-char auth_index prefix extends disambiguator until unique
      {
        dimension: 'credential',
        label: 'seakee [CN]',
        provider: 'workbuddy-provider',
        credential_id: 'shared.json',
        auth_file: 'shared.json',
        auth_index: '7831f11b0001aaaa',
        auth_label: 'seakee [CN]',
        account: 'seakee-a@example.test',
        metrics: { requests: 150, failed_requests: 2, total_tokens: 30_000_000, cost_usd: 0.20, priced_requests: 150, cache_hit_rate: 0.974 },
      },
      {
        dimension: 'credential',
        label: 'seakee [CN]',
        provider: 'workbuddy-provider',
        credential_id: 'shared.json',
        auth_file: 'shared.json',
        auth_index: '7831f11b0002bbbb',
        auth_label: 'seakee [CN]',
        account: 'seakee-b@example.test',
        metrics: { requests: 70, failed_requests: 0, total_tokens: 15_000_000, cost_usd: 0.19, priced_requests: 70, cache_hit_rate: 0.979 },
      },
      // 3. File-only projected credential preserves projected filename
      {
        dimension: 'credential',
        label: 'codex-team.json',
        provider: 'codex',
        credential_id: 'codex-team.json',
        auth_file: 'codex-team.json',
        metrics: { requests: 40, failed_requests: 0, total_tokens: 8_000_000, cost_usd: 0.05, priced_requests: 40, cache_hit_rate: 0.95 },
      },
      // 4. Real credential literally named "Credential 1" is NOT treated as an anonymous placeholder
      {
        dimension: 'credential',
        label: 'Credential 1',
        provider: 'codex',
        auth_label: 'Credential 1',
        auth_index: 'real-cred-1-idx',
        metrics: { requests: 18, failed_requests: 0, total_tokens: 3_000_000, cost_usd: 0.02, priced_requests: 18, cache_hit_rate: 0.90 },
      },
      // 5. Backend-redacted anonymous fallback (no concrete identity fields) remains localized
      {
        dimension: 'credential',
        label: 'Credential 4',
        metrics: { requests: 54, failed_requests: 16, total_tokens: 12_200_000, cost_usd: 0.08, priced_requests: 54, cache_hit_rate: 0.962 },
      },
      // 6. Blank / missing credential row stays "—"
      {
        dimension: 'credential',
        label: '—',
        metrics: { requests: 20, failed_requests: 9, total_tokens: 4_000_000, cost_usd: 0.03, priced_requests: 20, cache_hit_rate: 0.88 },
      },
    ];

    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(<SessionDetailDrawer state={makeState(composition)} />);
    });

    const row0 = renderer.root.findByProps({ 'data-testid': 'composition-credential-row-0' });
    expect(getText(row0)).toContain('e37bdf478d1b4244');
    expect(getText(row0)).toContain('codex');

    const row1 = renderer.root.findByProps({ 'data-testid': 'composition-credential-row-1' });
    const row2 = renderer.root.findByProps({ 'data-testid': 'composition-credential-row-2' });
    expect(getText(row1)).toContain('seakee [CN]');
    expect(getText(row1)).toContain('workbuddy-provider · 7831f11b0001');
    const row1Tooltip = row1.find(n => typeof n.props.title === 'string' && n.props.title.includes('seakee-a@example.test')).props.title as string;
    expect(row1Tooltip).toBe('workbuddy-provider · seakee [CN] · seakee-a@example.test · shared.json · 7831f11b0001aaaa');
    expect(getText(row2)).toContain('seakee [CN]');
    expect(getText(row2)).toContain('workbuddy-provider · 7831f11b0002');

    const row3 = renderer.root.findByProps({ 'data-testid': 'composition-credential-row-3' });
    expect(getText(row3)).toContain('codex-team.json');
    expect(getText(row3)).toContain('codex');

    const row4 = renderer.root.findByProps({ 'data-testid': 'composition-credential-row-4' });
    expect(getText(row4)).toContain('Credential 1');
    expect(getText(row4)).not.toContain('sessions_label_credential');

    const row5 = renderer.root.findByProps({ 'data-testid': 'composition-credential-row-5' });
    expect(getText(row5)).toContain('usage_analytics.sessions_label_credential:{"ordinal":"4"}');

    const row6 = renderer.root.findByProps({ 'data-testid': 'composition-credential-row-6' });
    expect(getText(row6)).toContain('—');
  });
});

describe('SessionDetailDrawer full_retention scope toggle', () => {
  it('switches to full_retention totals and renders truncation notice when archived', () => {
    const setDetailScopeMode = vi.fn();
    const windowRow = makeSessionRow();
    const fullRow: AnalyticsSessionRow = {
      ...windowRow,
      first_ms: 1797100000000,
      last_ms: 1797250000000,
      child_count: 3,
      inclusive: {
        ...windowRow.inclusive,
        requests: 912,
        cost_usd: 2.45,
        priced_requests: 912,
      },
    };
    const detailPage: AnalyticsSessionDetailResponse = {
      session: fullRow,
      section: 'tree',
      scope_mode: 'full_retention',
      window: { from_ms: fullRow.first_ms, to_ms: fullRow.last_ms },
      coverage: {
        retained_requests: 912,
        attributed_requests: 912,
        is_truncated_by_retention: true,
        retention_start_ms: 1797000000000,
      },
      total: 4,
      nodes: [],
      timeline: [],
      composition: [],
      requests: [],
      next_cursor: null,
    };
    const scope = { key: 'test' } as const;
    const state: SessionsState = {
      ...makeState([]),
      row: windowRow,
      section: 'tree',
      detailScopeMode: 'full_retention',
      setDetailScopeMode,
      detail: {
        scope: { scope, ref: windowRow.ref, selection: windowRow.reconcile_key, section: 'tree', scopeMode: 'full_retention', revision: 0 },
        section: 'tree',
        pages: [detailPage],
        page: 0,
      },
    };

    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(<SessionDetailDrawer state={state} />);
    });

    const toggle = renderer.root.findByProps({ 'data-testid': 'session-detail-scope-toggle' });
    expect(getText(toggle)).toContain('usage_analytics.sessions_scope_window');
    expect(getText(toggle)).toContain('usage_analytics.sessions_scope_full_retention');
    const buttons = toggle.findAllByType('button');
    act(() => {
      buttons[0].props.onClick();
    });
    expect(setDetailScopeMode).toHaveBeenCalledWith('window');

    const drawer = renderer.root.findByProps({ 'data-testid': 'session-detail-drawer' });
    expect(getText(drawer)).toContain('912');
    const notice = renderer.root.findByProps({ 'data-testid': 'session-detail-retention-notice' });
    expect(getText(notice)).toContain('usage_analytics.sessions_full_retention_truncated_note');
  });

  it('hides the scope toggle on baseline responses without scope_mode and hides window KPIs while full_retention is pending', () => {
    const windowRow = makeSessionRow();
    const scope = { key: 'test' } as const;
    const baselinePage: AnalyticsSessionDetailResponse = {
      session: windowRow,
      section: 'tree',
      total: 1,
      nodes: [],
      timeline: [],
      composition: [],
      requests: [],
      next_cursor: null,
    };
    const baselineState: SessionsState = {
      ...makeState([]),
      row: windowRow,
      section: 'tree',
      detailScopeMode: 'window',
      detail: {
        scope: { scope, ref: windowRow.ref, selection: windowRow.reconcile_key, section: 'tree', scopeMode: 'window', revision: 0 },
        section: 'tree',
        pages: [baselinePage],
        page: 0,
      },
    };

    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(<SessionDetailDrawer state={baselineState} />);
    });
    expect(renderer.root.findAllByProps({ 'data-testid': 'session-detail-scope-toggle' })).toHaveLength(0);

    const pendingFullState: SessionsState = {
      ...baselineState,
      detailScopeMode: 'full_retention',
      detailLoading: true,
      detail: null,
    };
    act(() => {
      renderer.update(<SessionDetailDrawer state={pendingFullState} />);
    });
    const drawer = renderer.root.findByProps({ 'data-testid': 'session-detail-drawer' });
    expect(getText(drawer)).not.toContain(String(windowRow.inclusive.requests));
    expect(renderer.root.findAllByProps({ 'data-testid': 'session-detail-hero-skeleton' })).toHaveLength(1);
    expect(renderer.root.findAllByProps({ 'data-testid': 'session-detail-section-loading' })).toHaveLength(1);
    expect(getText(drawer)).toContain('usage_analytics.sessions_loading');
  });

  it('retains full_retention KPIs, retention notice, and scope toggle while loading another section tab', () => {
    const windowRow = makeSessionRow();
    const fullRow: AnalyticsSessionRow = {
      ...windowRow,
      inclusive: { ...windowRow.inclusive, requests: 912, cost_usd: 2.45, priced_requests: 912 },
    };
    const pendingTabState: SessionsState = {
      ...makeState([]),
      row: windowRow,
      section: 'composition',
      detailScopeMode: 'full_retention',
      detailScopeSupported: true,
      detailScopeSummary: {
        session: fullRow,
        coverage: {
          retained_requests: 912,
          attributed_requests: 912,
          is_truncated_by_retention: false,
          retention_start_ms: 1797000000000,
        },
      },
      detail: null,
      detailLoading: true,
    };
    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(<SessionDetailDrawer state={pendingTabState} />);
    });
    const drawer = renderer.root.findByProps({ 'data-testid': 'session-detail-drawer' });
    expect(getText(drawer)).toContain('912');
    expect(renderer.root.findAllByProps({ 'data-testid': 'session-detail-scope-toggle' })).toHaveLength(1);
    expect(renderer.root.findAllByProps({ 'data-testid': 'session-detail-retention-notice' })).toHaveLength(1);
    expect(renderer.root.findAllByProps({ 'data-testid': 'session-detail-hero-skeleton' })).toHaveLength(0);
    expect(renderer.root.findAllByProps({ 'data-testid': 'session-detail-section-loading' })).toHaveLength(1);
  });
});
