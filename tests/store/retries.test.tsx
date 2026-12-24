import { axiosErrorMapper } from '@adapter/axios';
import { DataConsumer } from '@test-helper/test-components';
import {
  _test_clearGcRegistry,
  createTestableApiStore,
} from '@test-helper/test-helpers';
import {
  advanceTimersWithFlush,
  flushPromises,
} from '@test-helper/async-helpers';
import {
  createNonRetryableError,
  createRetryableError,
} from '@test-helper/error-generators';

import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';

afterEach(() => {
  cleanup();
  _test_clearGcRegistry();
});

describe('API store error handling and retries', () => {
  /**
   * This test validates the full retry lifecycle. It ensures the store:
   * 1. Prioritizes the server's `Retry-After` header over the default delay.
   * 2. Maintains a `loading` state throughout the entire retry process for a smooth UX.
   * 3. Finally succeeds and displays the correct data.
   */
  test("Verifies retry logic respects server 'retry-after' header and maintains loading state", async () => {
    const mockFetch = vi
      .fn()
      .mockRejectedValueOnce(createRetryableError('First error', 500))
      .mockRejectedValueOnce(createRetryableError('Second error', 1000))
      .mockResolvedValueOnce({ value: 'retried data' });
    const { useApiQuery } = createTestableApiStore('/api/retry', mockFetch, {
      retryAttempts: 3,
    });

    render(<DataConsumer useApiQuery={useApiQuery} />);
    await act(flushPromises); // Wait for first failure.

    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('loading').textContent).toBe('true');

    await advanceTimersWithFlush(500); // Advance by server-specified delay.
    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId('loading').textContent).toBe('true');

    await advanceTimersWithFlush(1000);
    expect(mockFetch).toHaveBeenCalledTimes(3);
    expect(screen.getByTestId('loading').textContent).toBe('false');
    expect(screen.getByTestId('data').textContent).toBe(
      '{"value":"retried data"}',
    );
  });

  /**
   * Ensures that if an error is marked as non-retryable, the store
   * immediately gives up and shows the error instead of attempting retries.
   */
  test('Verifies a non-retryable error short-circuits the retry mechanism', async () => {
    const mockFetch = vi
      .fn()
      .mockRejectedValue(createNonRetryableError('Not Found'));
    const { useApiQuery } = createTestableApiStore(
      '/api/not-found',
      mockFetch,
      { retryAttempts: 5 },
    );

    render(<DataConsumer useApiQuery={useApiQuery} />);
    await act(flushPromises);

    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('loading').textContent).toBe('false');
    expect(screen.getByTestId('error').textContent).toContain('Not Found');
  });

  test('Verifies a native abort stays terminal with a custom retry policy', async () => {
    const mockFetch = vi
      .fn()
      .mockRejectedValue(new DOMException('Request aborted', 'AbortError'));
    const shouldRetry = vi.fn(() => true);
    const { useApiQuery, getStoreState, getQueryKey } = createTestableApiStore(
      '/api/native-abort',
      mockFetch,
      { retryAttempts: 3, shouldRetry },
      { dependencyOverrides: { errorMapper: axiosErrorMapper } },
    );

    render(<DataConsumer useApiQuery={useApiQuery} />);
    await act(flushPromises);

    const key = getQueryKey('/api/native-abort', {});
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(shouldRetry).not.toHaveBeenCalled();
    expect(getStoreState().queries[key]?.error?.isAbort).toBe(true);
  });

  /**
   * This parameterized test accurately verifies the production behavior
   * of the `retryAttempts` option, confirming it controls the *total* number of attempts.
   */
  describe("Verifies the 'retryAttempts' option controls the total number of fetch attempts", () => {
    const testCases = [
      {
        description:
          'it makes 1 total call and fails, respecting the floor value of 1',
        retryAttempts: 0,
        expectedCalls: 1,
        shouldSucceed: false,
      },
      {
        description: 'it makes 1 total call and fails',
        retryAttempts: 1,
        expectedCalls: 1,
        shouldSucceed: false,
      },
      {
        description: 'it makes 2 total calls and succeeds on the second',
        retryAttempts: 2,
        expectedCalls: 2,
        shouldSucceed: true,
      },
      {
        description: 'it makes 3 total calls and succeeds on the third',
        retryAttempts: 3,
        expectedCalls: 3,
        shouldSucceed: true,
      },
    ];

    test.each(testCases)(
      'Verifies with retryAttempts = $retryAttempts, $description',
      async ({ retryAttempts, expectedCalls, shouldSucceed }) => {
        const mockFetch = vi.fn();
        if (shouldSucceed) {
          for (let i = 0; i < expectedCalls - 1; i++) {
            mockFetch.mockRejectedValueOnce(createRetryableError('Error', 100));
          }
          mockFetch.mockResolvedValueOnce({ value: 'success' });
        } else {
          mockFetch.mockRejectedValue(createRetryableError('Error'));
        }

        const { useApiQuery } = createTestableApiStore(
          `/api/retry-${retryAttempts}`,
          mockFetch,
          { retryAttempts, retryDelay: 100 },
        );

        // ACT
        render(<DataConsumer useApiQuery={useApiQuery} />);

        // Wait for all attempts to complete by advancing time accordingly.
        // The first attempt happens instantly. Subsequent attempts depend on the delay.
        await act(flushPromises);
        if (expectedCalls > 1) {
          await advanceTimersWithFlush(100 * (expectedCalls - 1));
        }

        // ASSERT: Verify the final state.
        expect(mockFetch).toHaveBeenCalledTimes(expectedCalls);
        expect(screen.getByTestId('loading')).toHaveTextContent('false');

        if (shouldSucceed) {
          expect(screen.getByTestId('data')).toHaveTextContent(
            '{"value":"success"}',
          );
          expect(screen.getByTestId('error')).toHaveTextContent('null');
        } else {
          expect(screen.getByTestId('error').textContent).not.toBe('null');
          expect(screen.getByTestId('error').textContent).toContain('Error');
          expect(screen.getByTestId('data')).toHaveTextContent('null');
        }
      },
    );
  });

  /**
   * This test verifies that if the provided `fetchFn` itself throws a synchronous
   * error, our internal error handling correctly catches it and transitions the
   * store to an error state.
   */
  test('Verifies the store correctly handles synchronous errors from the fetch function', async () => {
    const mockFetch = vi.fn(() => {
      throw new Error('Synchronous validation error');
    });
    const { useApiQuery } = createTestableApiStore(
      '/api/sync-error',
      mockFetch,
    );

    render(<DataConsumer useApiQuery={useApiQuery} />);
    await act(flushPromises);

    expect(screen.getByTestId('loading')).toHaveTextContent('false');
    expect(screen.getByTestId('error')).toHaveTextContent(
      'Synchronous validation error',
    );
  });

  test('Verifies a fetcher mutating nested params cannot corrupt its retry', async () => {
    const received: unknown[] = [];
    const fetcher = vi.fn(async (_endpoint, params) => {
      received.push({
        filter: { ...params.filter },
        date: new Date(params.date),
      });
      params.filter.accountId = 99;
      params.date.setUTCDate(15);
      if (received.length === 1) {
        throw Object.assign(new Error('retry'), { retryable: true });
      }
      return { ok: true };
    });
    const { useApiQuery } = createTestableApiStore('/api/mutate', fetcher, {
      retryDelay: 0,
    });
    render(
      <DataConsumer
        useApiQuery={useApiQuery}
        params={{
          filter: { accountId: 7 },
          date: new Date('2024-01-01T00:00:00.000Z'),
        }}
      />,
    );
    await advanceTimersWithFlush(1);

    expect(received).toEqual([
      {
        filter: { accountId: 7 },
        date: new Date('2024-01-01T00:00:00.000Z'),
      },
      {
        filter: { accountId: 7 },
        date: new Date('2024-01-01T00:00:00.000Z'),
      },
    ]);
  });

  test.each([
    { retryAfter: '60', loading: 'true' },
    { retryAfter: '61', loading: 'false' },
  ])(
    'Verifies Retry-After of $retryAfter seconds leaves loading=$loading',
    async ({ retryAfter, loading }) => {
      const { useApiQuery } = createTestableApiStore(
        '/api/retry-after',
        vi.fn().mockRejectedValue({
          isAxiosError: true,
          message: 'unavailable',
          response: { status: 503, headers: { 'retry-after': retryAfter } },
        }),
        {},
        { dependencyOverrides: { errorMapper: axiosErrorMapper } },
      );
      render(<DataConsumer useApiQuery={useApiQuery} />);
      await act(flushPromises);

      expect(screen.getByTestId('loading')).toHaveTextContent(loading);
      expect(screen.getByTestId('error')).toHaveTextContent('unavailable');
    },
  );

  test('Verifies polling respects a terminal long Retry-After delay', async () => {
    const fetcher = vi
      .fn()
      .mockRejectedValueOnce(createRetryableError('rate limited', 120_000))
      .mockResolvedValueOnce({ ok: true });
    const { useApiQuery } = createTestableApiStore(
      '/api/poll-retry-after',
      fetcher,
      {
        retryAttempts: 1,
        refetchIntervalMinutes: 0.5,
      },
    );
    render(<DataConsumer useApiQuery={useApiQuery} />);
    await act(flushPromises);

    await advanceTimersWithFlush(30_000);
    expect(fetcher).toHaveBeenCalledTimes(1);

    await advanceTimersWithFlush(90_000);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  test('Verifies an infinite retry-after falls back to exponential backoff', async () => {
    const mockFetch = vi
      .fn()
      .mockRejectedValueOnce(createRetryableError('Error', Infinity))
      .mockResolvedValueOnce({ ok: true });
    const { useApiQuery } = createTestableApiStore('/api/infinite', mockFetch, {
      retryDelay: 25,
    });
    render(<DataConsumer useApiQuery={useApiQuery} />);
    await advanceTimersWithFlush(25);

    expect(mockFetch).toHaveBeenCalledTimes(2);
  });
});
