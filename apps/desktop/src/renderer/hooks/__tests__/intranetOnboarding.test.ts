// @vitest-environment jsdom
import { cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { setRendererIntranetEditionForTest } from '@/lib/intranetEdition';
import { useProviderOnboarding } from '../useProviderOnboarding';

vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ mode: 'local' }) }));
vi.mock('@/hooks/useProviders', () => ({ useProviders: () => ({ providers: [], loading: false }) }));
vi.mock('@/lib/providersSnapshotStore', () => ({ subscribeProvidersSnapshot: () => () => {} }));
vi.mock('@cindy/model-providers', () => ({ sortPresetsForRegion: vi.fn() }));

afterEach(() => {
  cleanup();
  setRendererIntranetEditionForTest(undefined);
});

it.each([true, false])('zero-model login card visibility with intranet=%s', intranet => {
  setRendererIntranetEditionForTest(intranet);
  const { result } = renderHook(() => useProviderOnboarding({ dismissible: false }));
  expect(result.current.visible).toBe(!intranet);
});
