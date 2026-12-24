import { clearAllApiStores } from '@core/api-store-registry';
import { act, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';

import { DataConsumer } from '@test-helper/test-components';
import {
  _test_clearGcRegistry,
  _test_getGcRegistrySize,
  createTestableApiStore,
} from '@test-helper/test-helpers';
import {
  advanceTimersWithFlush,
  flushPromises,
  neverSettles,
} from '@test-helper/async-helpers';

afterEach(() => _test_clearGcRegistry());

describe('runtime store lifecycle', () => {
  test('Verifies that terminal failures become eligible for garbage collection', async () => {
    const fetcher = vi.fn().mockRejectedValue(new Error('terminal'));
    const { useApiQuery, clearStaleQueries, getStoreState } =
      createTestableApiStore('/api/failure-gc', fetcher, {
        retryAttempts: 1,
        gcGracePeriod: 50,
      });
    const mounted = render(<DataConsumer useApiQuery={useApiQuery} />);
    await act(flushPromises);
    mounted.unmount();

    await advanceTimersWithFlush(51);
    act(() => clearStaleQueries());
    expect(getStoreState().queryCount).toBe(0);
  });

  test('Verifies that global clear controls a real factory-created store', async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce({ value: 'cached' })
      .mockResolvedValueOnce({ value: 'restored' });
    const { useApiQuery, getStoreState } = createTestableApiStore(
      '/api/global-clear',
      fetcher,
    );
    render(<DataConsumer useApiQuery={useApiQuery} />);
    await act(flushPromises);
    expect(getStoreState().queryCount).toBe(1);

    act(() => clearAllApiStores());
    expect(getStoreState().queryCount).toBe(0);

    act(() => screen.getByTestId('refetch-button').click());
    await act(flushPromises);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId('data')).toHaveTextContent(
      '{"value":"restored"}',
    );
  });

  test('Verifies global clear blocks cross-store re-entrant refetches', async () => {
    const requestA = { endpoint: '/api/global-reentrant', params: {} };
    const storeA = createTestableApiStore(
      requestA.endpoint,
      vi.fn(() => neverSettles()),
      {},
      { exposeInternal: true },
    );
    const keyA = storeA.getQueryKey(requestA.endpoint, requestA.params);
    const storeB = createTestableApiStore(
      '/api/global-reentrant-peer',
      vi.fn((_endpoint, _params, signal) => {
        signal?.addEventListener('abort', () => {
          void storeA
            .getStoreState()
            .triggerFetch(keyA, true, requestA)
            .catch(() => undefined);
        });
        return neverSettles();
      }),
      {},
      { exposeInternal: true },
    );

    render(<DataConsumer useApiQuery={storeA.useApiQuery} />);
    render(<DataConsumer useApiQuery={storeB.useApiQuery} />);
    await act(flushPromises);

    act(() => clearAllApiStores());

    expect(storeA.getStoreState().queryCount).toBe(0);
    expect(storeB.getStoreState().queryCount).toBe(0);
    expect(storeA.getStoreState().queries).toEqual({});
    expect(storeB.getStoreState().queries).toEqual({});
  });

  test('Verifies nested global clear cannot queue a second store reload', async () => {
    const fetcherA = vi.fn((_endpoint, _params, signal) => {
      signal?.addEventListener('abort', () =>
        clearAllApiStores({ refetchActive: true }),
      );
      return neverSettles();
    });
    const fetcherB = vi.fn(() => neverSettles());
    const storeA = createTestableApiStore('/api/nested-clear-a', fetcherA);
    const storeB = createTestableApiStore('/api/nested-clear-b', fetcherB);

    render(<DataConsumer useApiQuery={storeA.useApiQuery} />);
    render(<DataConsumer useApiQuery={storeB.useApiQuery} />);
    await act(flushPromises);

    act(() => clearAllApiStores());

    expect(fetcherA).toHaveBeenCalledTimes(1);
    expect(fetcherB).toHaveBeenCalledTimes(1);
    expect(storeA.getStoreState().queryCount).toBe(0);
    expect(storeB.getStoreState().queryCount).toBe(0);
  });

  test('Verifies global clear without reload ignores a nested local reload', async () => {
    const fetcherB = vi.fn(neverSettles);
    const storeB = createTestableApiStore('/api/local-reload-b', fetcherB);
    const storeA = createTestableApiStore(
      '/api/local-reload-a',
      vi.fn((_endpoint, _params, signal) => {
        signal?.addEventListener('abort', () =>
          storeB.useApiQuery.clearAll({ refetchActive: true }),
        );
        return neverSettles();
      }),
    );
    render(<DataConsumer useApiQuery={storeA.useApiQuery} />);
    render(<DataConsumer useApiQuery={storeB.useApiQuery} />);
    await act(flushPromises);

    await act(async () => clearAllApiStores());

    expect(fetcherB).toHaveBeenCalledTimes(1);
    expect(storeA.getStoreState().queryCount).toBe(0);
    expect(storeB.getStoreState().queryCount).toBe(0);
  });

  test('Verifies nested global clear without reload cancels requested reloads', async () => {
    const fetcherA = vi.fn((_endpoint, _params, signal) => {
      signal?.addEventListener('abort', () => clearAllApiStores());
      return neverSettles();
    });
    const fetcherB = vi.fn().mockResolvedValue({ ok: true });
    const storeA = createTestableApiStore('/api/cancel-reload-a', fetcherA);
    const storeB = createTestableApiStore('/api/cancel-reload-b', fetcherB);
    render(<DataConsumer useApiQuery={storeA.useApiQuery} />);
    render(<DataConsumer useApiQuery={storeB.useApiQuery} />);
    await act(flushPromises);

    await act(async () => clearAllApiStores({ refetchActive: true }));

    expect(fetcherA).toHaveBeenCalledTimes(1);
    expect(fetcherB).toHaveBeenCalledTimes(1);
    expect(storeA.getStoreState().queryCount).toBe(0);
    expect(storeB.getStoreState().queryCount).toBe(0);
  });

  test.each(['global', 'local'] as const)(
    'Verifies a newer %s clear interrupts reloads',
    async (scope) => {
      const fetcherA = vi.fn(async () => ({ ok: true }));
      const fetcherB = vi.fn().mockResolvedValue({ ok: true });
      const storeA = createTestableApiStore('/api/interrupt-a', fetcherA);
      const storeB = createTestableApiStore('/api/interrupt-b', fetcherB);
      render(
        <DataConsumer useApiQuery={storeA.useApiQuery} params={{ id: 1 }} />,
      );
      render(
        <DataConsumer useApiQuery={storeA.useApiQuery} params={{ id: 2 }} />,
      );
      render(<DataConsumer useApiQuery={storeB.useApiQuery} />);
      await act(flushPromises);
      const clear = (refetchActive = false) => {
        if (scope === 'global') clearAllApiStores({ refetchActive });
        else storeA.useApiQuery.clearAll({ refetchActive });
      };
      fetcherA.mockImplementationOnce(async () => {
        clear();
        return { ok: true };
      });

      await act(async () => {
        clear(true);
        await flushPromises();
      });

      expect(fetcherA).toHaveBeenCalledTimes(3);
      expect(fetcherB).toHaveBeenCalledTimes(1);
      expect(storeA.getStoreState().queryCount).toBe(0);
      expect(storeB.getStoreState().queryCount).toBe(
        scope === 'global' ? 0 : 1,
      );
    },
  );

  test('Verifies global refetchActive reloads each mounted store once', async () => {
    const fetcherA = vi
      .fn()
      .mockResolvedValueOnce({ store: 'a', version: 1 })
      .mockResolvedValueOnce({ store: 'a', version: 2 });
    const fetcherB = vi
      .fn()
      .mockResolvedValueOnce({ store: 'b', version: 1 })
      .mockResolvedValueOnce({ store: 'b', version: 2 });
    const storeA = createTestableApiStore('/api/global-refetch-a', fetcherA);
    const storeB = createTestableApiStore('/api/global-refetch-b', fetcherB);

    render(<DataConsumer useApiQuery={storeA.useApiQuery} />);
    render(<DataConsumer useApiQuery={storeB.useApiQuery} />);
    await act(flushPromises);
    fetcherA.mockClear();
    fetcherB.mockClear();

    await act(async () => {
      clearAllApiStores({ refetchActive: true });
      await flushPromises();
    });

    expect(fetcherA).toHaveBeenCalledTimes(1);
    expect(fetcherB).toHaveBeenCalledTimes(1);
    expect(storeA.getStoreState().queryCount).toBe(1);
    expect(storeB.getStoreState().queryCount).toBe(1);
  });

  test('Verifies that unused factories do not register runtime entries', () => {
    createTestableApiStore('/api/unused', vi.fn());
    expect(_test_getGcRegistrySize()).toBe(0);
  });

  test('Verifies that an evicted store re-registers when reused', async () => {
    const { useApiQuery, clearStaleQueries } = createTestableApiStore(
      '/api/re-register',
      vi.fn().mockResolvedValue({ ok: true }),
      { gcGracePeriod: 25 },
    );
    const first = render(<DataConsumer useApiQuery={useApiQuery} />);
    await act(flushPromises);
    first.unmount();
    await advanceTimersWithFlush(26);
    act(() => clearStaleQueries());
    await advanceTimersWithFlush(1_500);
    expect(_test_getGcRegistrySize()).toBe(0);

    render(<DataConsumer useApiQuery={useApiQuery} />);
    await act(flushPromises);
    expect(_test_getGcRegistrySize()).toBe(1);
  });

  test('Verifies an unused polling query can be collected before its distant poll', async () => {
    const fetcher = vi.fn().mockResolvedValue({ ok: true });
    const { useApiQuery, clearStaleQueries, getStoreState } =
      createTestableApiStore('/api/poll-gc', fetcher, {
        gcGracePeriod: 100,
        refetchIntervalMinutes: 60,
      });
    const view = render(<DataConsumer useApiQuery={useApiQuery} />);
    await act(flushPromises);
    const pollTimer = Object.values(getStoreState().queries)[0].refetchTimerId;
    expect(pollTimer).toBeDefined();
    view.unmount();

    await advanceTimersWithFlush(101);
    const clearTimeoutSpy = vi.spyOn(globalThis, 'clearTimeout');
    act(() => clearStaleQueries());

    expect(getStoreState().queryCount).toBe(0);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(clearTimeoutSpy).toHaveBeenCalledWith(pollTimer);
    clearTimeoutSpy.mockRestore();
  });

  test('Verifies stale-sweep cleanup runs when a state subscriber throws', () => {
    const { getInternalStore, clearStaleQueries } = createTestableApiStore(
      '/api/stale-subscriber-cleanup',
      vi.fn(),
      { gcGracePeriod: 1 },
      { exposeInternal: true },
    );
    const store = getInternalStore();
    const abortController = new AbortController();
    const staleAt = Date.now() - 1_000;
    store.setState({
      queries: {
        stale: {
          data: null,
          error: null,
          lastSettledTimestamp: staleAt,
          unusedSince: staleAt,
          abortController,
        },
      },
      queryCount: 1,
    });

    const unsubscribe = store.subscribe(() => {
      throw new Error('Subscriber failure');
    });
    expect(() => clearStaleQueries()).toThrow('Subscriber failure');
    expect(abortController.signal.aborted).toBe(true);
    unsubscribe();
  });

  test('Verifies that same-key stores have independent subscriber lifecycles', async () => {
    const fetchA = vi.fn().mockResolvedValue({ store: 'a' });
    const fetchB = vi.fn().mockResolvedValue({ store: 'b' });
    const storeA = createTestableApiStore('/api/shared', fetchA, {
      refetchIntervalMinutes: 0.001,
    });
    const storeB = createTestableApiStore('/api/shared', fetchB, {
      refetchIntervalMinutes: 0.001,
    });
    render(<DataConsumer useApiQuery={storeA.useApiQuery} />);
    const mountedB = render(<DataConsumer useApiQuery={storeB.useApiQuery} />);
    await act(flushPromises);
    mountedB.unmount();

    await advanceTimersWithFlush(60);
    expect(fetchA).toHaveBeenCalledTimes(2);
    expect(fetchB).toHaveBeenCalledTimes(1);
  });

  test('Verifies that bulk clear still clears a timer when abort cleanup throws', () => {
    const { getInternalStore, clearAllQueryStates } = createTestableApiStore(
      '/api/cleanup-failure',
      vi.fn(),
      {},
      { exposeInternal: true },
    );
    const store = getInternalStore();
    const abortController = new AbortController();
    vi.spyOn(abortController, 'abort').mockImplementation(() => {
      throw new Error('abort failed');
    });
    const refetchTimerId = setTimeout(() => undefined, 5_000);
    const clearTimeoutSpy = vi.spyOn(globalThis, 'clearTimeout');
    store.setState({
      queries: {
        cleanup: {
          data: null,
          error: null,
          abortController,
          refetchTimerId,
        },
      },
      queryCount: 1,
    });

    act(() => clearAllQueryStates());
    expect(store.getState().queryCount).toBe(0);
    expect(clearTimeoutSpy).toHaveBeenCalledWith(refetchTimerId);
  });

  test('Verifies refetchActive reloads and resumes polling only for mounted queries', async () => {
    const fetcher = vi.fn().mockResolvedValue({ ok: true });
    const { useApiQuery, getStoreState } = createTestableApiStore(
      '/api/refetch-active',
      fetcher,
      { refetchIntervalMinutes: 1 },
    );
    render(
      <DataConsumer useApiQuery={useApiQuery} params={{ id: 'gone' }} />,
    ).unmount();
    render(<DataConsumer useApiQuery={useApiQuery} params={{ id: 'kept' }} />);
    await act(flushPromises);
    fetcher.mockClear();

    await act(async () => {
      clearAllApiStores({ refetchActive: true });
      await flushPromises();
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher.mock.calls[0][1]).toEqual({ id: 'kept' });
    expect(getStoreState().queryCount).toBe(1);

    await advanceTimersWithFlush(60_000);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  test('Verifies clearing without refetchActive stays idle', async () => {
    const fetcher = vi.fn().mockResolvedValue({ ok: true });
    const { useApiQuery } = createTestableApiStore('/api/logout', fetcher, {
      refetchIntervalMinutes: 1,
    });
    render(<DataConsumer useApiQuery={useApiQuery} />);
    await act(flushPromises);
    act(() => clearAllApiStores());
    await advanceTimersWithFlush(120_000);

    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  test('Verifies global clear stays usable as an event handler', async () => {
    const fetcher = vi.fn().mockResolvedValue({ ok: true });
    const { useApiQuery, getStoreState } = createTestableApiStore(
      '/api/clear-handler',
      fetcher,
    );
    render(<DataConsumer useApiQuery={useApiQuery} />);
    await act(flushPromises);
    const onClick: (event: MouseEvent) => void = clearAllApiStores;
    act(() => onClick(new MouseEvent('click')));

    expect(getStoreState().queryCount).toBe(0);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});
