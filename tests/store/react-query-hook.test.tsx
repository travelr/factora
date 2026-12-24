import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, test, vi } from 'vitest';

import { DataConsumer, RenderTracker } from '@test-helper/test-components';
import {
  clickRefetch,
  createTestableApiStore,
} from '@test-helper/test-helpers';
import {
  advanceTimersWithFlush,
  flushPromises,
  neverSettles,
} from '@test-helper/async-helpers';

describe('React query adapter', () => {
  test('Verifies that hook order is preserved when invalid params become valid', async () => {
    const fetcher = vi.fn().mockResolvedValue({ ok: true });
    const { useApiQuery } = createTestableApiStore('/api/hook-order', fetcher);
    const circular: Record<string, unknown> = {};
    circular.self = circular;

    const { rerender } = render(
      <DataConsumer useApiQuery={useApiQuery} params={circular} />,
    );
    expect(screen.getByTestId('error')).not.toHaveTextContent('null');

    rerender(<DataConsumer useApiQuery={useApiQuery} params={{ id: 1 }} />);
    await act(flushPromises);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  test('Verifies a throwing parameter getter becomes a query error', async () => {
    const fetcher = vi.fn().mockResolvedValue({ ok: true });
    const { useApiQuery } = createTestableApiStore(
      '/api/invalid-getter',
      fetcher,
    );
    const params = Object.defineProperty({}, 'id', {
      enumerable: true,
      get: () => {
        throw new Error('Invalid parameter');
      },
    });

    expect(() =>
      render(<DataConsumer useApiQuery={useApiQuery} params={params} />),
    ).not.toThrow();
    await act(flushPromises);

    expect(screen.getByTestId('loading')).toHaveTextContent('false');
    expect(screen.getByTestId('error')).toHaveTextContent('Invalid parameter');
    expect(fetcher).not.toHaveBeenCalled();
  });

  test('Verifies that updating query B does not rerender query A', async () => {
    const fetcher = vi.fn(async (_endpoint, params) => ({ id: params.id }));
    const { useApiQuery, getInternalStore, getQueryKey } =
      createTestableApiStore(
        '/api/render-isolation',
        fetcher,
        {},
        { exposeInternal: true },
      );
    render(
      <>
        <RenderTracker useApiQuery={useApiQuery} params={{ id: 'a' }} />
        <DataConsumer useApiQuery={useApiQuery} params={{ id: 'b' }} />
      </>,
    );
    await act(flushPromises);
    const renderCount = screen.getByTestId('render-count').textContent;
    const keyB = getQueryKey('/api/render-isolation', { id: 'b' });

    await act(async () => {
      await getInternalStore().getState().triggerFetch(keyB, true);
    });
    expect(screen.getByTestId('render-count').textContent).toBe(renderCount);
  });

  test('Verifies that refetch restores a cleared query without remounting', async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce({ version: 1 })
      .mockResolvedValueOnce({ version: 2 });
    const { useApiQuery } = createTestableApiStore(
      '/api/clear-refetch',
      fetcher,
    );
    render(<DataConsumer useApiQuery={useApiQuery} params={{ id: 7 }} />);
    await act(flushPromises);
    expect(screen.getByTestId('data')).toHaveTextContent('{"version":1}');

    fireEvent.click(screen.getByTestId('clear-button'));
    expect(screen.getByTestId('data')).toHaveTextContent('null');

    fireEvent.click(screen.getByTestId('refetch-button'));
    await act(flushPromises);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(fetcher).toHaveBeenLastCalledWith(
      '/api/clear-refetch',
      { id: 7 },
      expect.any(AbortSignal),
    );
    expect(screen.getByTestId('data')).toHaveTextContent('{"version":2}');
  });

  test('Verifies refetch during a suspended transition keeps the committed params', async () => {
    const fetcher = vi.fn(async (_endpoint, params) => ({ id: params.id }));
    const { useApiQuery } = createTestableApiStore('/api/transition', fetcher);
    const neverReady = neverSettles();
    let navigate: (id: string) => void = () => undefined;

    const SuspendOnB = ({ id }: { id: string }) => {
      if (id === 'B') React.use(neverReady);
      return null;
    };
    const App = () => {
      const [id, setId] = React.useState('A');
      navigate = setId;
      return (
        <React.Suspense fallback="loading">
          <DataConsumer useApiQuery={useApiQuery} params={{ id }} />
          <SuspendOnB id={id} />
        </React.Suspense>
      );
    };
    render(<App />);
    await act(flushPromises);

    // B renders and suspends, so A stays committed.
    await act(async () => React.startTransition(() => navigate('B')));
    await clickRefetch();

    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(fetcher.mock.calls[1][1]).toEqual({ id: 'A' });
    expect(screen.getByTestId('data')).toHaveTextContent('{"id":"A"}');
  });

  test('Verifies a caller mutating params cannot poison the cached key', async () => {
    const fetcher = vi.fn(async (_endpoint, params) => ({ page: params.page }));
    const { useApiQuery } = createTestableApiStore('/api/caller', fetcher);
    const filters = { page: 1 };
    render(<DataConsumer useApiQuery={useApiQuery} params={filters} />);
    await act(flushPromises);

    filters.page = 2;
    await clickRefetch();

    expect(screen.getByTestId('data')).toHaveTextContent('{"page":1}');
  });

  test('Verifies a caller mutating nested params cannot change a refetch', async () => {
    const fetcher = vi.fn(async (_endpoint, params) => ({
      accountId: params.filter.accountId,
    }));
    const { useApiQuery } = createTestableApiStore(
      '/api/nested-caller',
      fetcher,
    );
    const params = { filter: { accountId: 1 } };
    render(<DataConsumer useApiQuery={useApiQuery} params={params} />);
    await act(flushPromises);

    params.filter.accountId = 2;
    await clickRefetch();

    expect(fetcher.mock.lastCall?.[1]).toEqual({ filter: { accountId: 1 } });
  });

  test('Verifies per-store clearAll refetches mounted queries', async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce({ version: 1 })
      .mockResolvedValueOnce({ version: 2 });
    const { useApiQuery } = createTestableApiStore(
      '/api/clear-options',
      fetcher,
    );
    render(<DataConsumer useApiQuery={useApiQuery} />);
    await act(flushPromises);

    await act(async () => {
      useApiQuery.clearAll({ refetchActive: true });
      await flushPromises();
    });

    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId('data')).toHaveTextContent('{"version":2}');
  });

  test('Verifies a child mounting on a failed parent query does not loop', async () => {
    const fetcher = vi.fn(() =>
      // Hang eventually so a regression fails instead of spinning forever.
      fetcher.mock.calls.length > 10
        ? neverSettles()
        : Promise.reject(new Error('not found')),
    );
    const { useApiQuery } = createTestableApiStore('/api/storm', fetcher);
    const Child = () => <p>{useApiQuery().error?.message}</p>;
    const Parent = () => (useApiQuery().loading ? <p>loading</p> : <Child />);
    render(<Parent />);
    for (let i = 0; i < 15; i++) await act(flushPromises);

    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(screen.getByText('not found')).toBeInTheDocument();
  });

  test('Verifies a sole consumer remounting still retries a failed query', async () => {
    const fetcher = vi
      .fn()
      .mockRejectedValueOnce(new Error('down'))
      .mockResolvedValueOnce({ ok: true });
    const { useApiQuery } = createTestableApiStore('/api/remount', fetcher);
    render(<DataConsumer useApiQuery={useApiQuery} />).unmount();
    await act(flushPromises);
    render(<DataConsumer useApiQuery={useApiQuery} />);
    await act(flushPromises);

    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId('data')).toHaveTextContent('{"ok":true}');
  });

  test('Verifies the first committed state for each new key is loading', async () => {
    const { useApiQuery } = createTestableApiStore(
      '/api/first-render',
      vi.fn().mockResolvedValue({ ok: true }),
    );
    const committed: Array<[number, boolean]> = [];
    const Probe = ({ id }: { id: number }) => {
      const { loading } = useApiQuery({ id });
      React.useEffect(() => {
        committed.push([id, loading]);
      });
      return null;
    };
    const view = render(<Probe id={1} />);
    await act(flushPromises);
    view.rerender(<Probe id={2} />);
    await act(flushPromises);

    expect(committed.find(([id]) => id === 1)).toEqual([1, true]);
    expect(committed.find(([id]) => id === 2)).toEqual([2, true]);
    expect(committed[committed.length - 1]).toEqual([2, false]);
  });

  test('Verifies clearing a mounted query leaves it idle, not loading', async () => {
    const { useApiQuery } = createTestableApiStore(
      '/api/clear-idle',
      vi.fn().mockResolvedValue({ ok: true }),
    );
    render(<DataConsumer useApiQuery={useApiQuery} />);
    await act(flushPromises);
    act(() => screen.getByTestId('clear-button').click());

    expect(screen.getByTestId('data')).toHaveTextContent('null');
    expect(screen.getByTestId('loading')).toHaveTextContent('false');
  });

  test('Verifies a hidden query evicted by GC is loading when revealed', async () => {
    const { useApiQuery, clearStaleQueries, getStoreState } =
      createTestableApiStore(
        '/api/activity',
        vi.fn().mockResolvedValue({ ok: true }),
        { gcGracePeriod: 100 },
      );
    const committed: boolean[] = [];
    const Probe = () => {
      const { loading } = useApiQuery();
      React.useEffect(() => {
        committed.push(loading);
      });
      return null;
    };
    const App = ({ mode }: { mode: 'visible' | 'hidden' }) => (
      <React.Activity mode={mode}>
        <Probe />
      </React.Activity>
    );
    const view = render(<App mode="visible" />);
    await act(flushPromises);
    view.rerender(<App mode="hidden" />);
    await act(flushPromises);
    await advanceTimersWithFlush(101);
    act(() => clearStaleQueries());
    expect(getStoreState().queryCount).toBe(0);
    committed.length = 0;
    view.rerender(<App mode="visible" />);
    await act(flushPromises);

    expect(committed[0]).toBe(true);
    expect(committed[committed.length - 1]).toBe(false);
  });

  test('Verifies unmounting after a clear does not resurrect the query', async () => {
    const { useApiQuery, clearAllQueryStates, getStoreState } =
      createTestableApiStore(
        '/api/clear-unmount',
        vi.fn().mockResolvedValue({ ok: true }),
      );
    const view = render(<DataConsumer useApiQuery={useApiQuery} />);
    await act(flushPromises);
    act(() => clearAllQueryStates());
    view.unmount();

    expect(getStoreState().queryCount).toBe(0);
  });
});
