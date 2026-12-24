// src/react/create-query-hook.ts
/**
 * @fileoverview React adapter for the framework-independent keyed store engine.
 */
import type { FactoraLogger } from '@/types/dependencies';
import type { ApiError } from '@/types/error';
import type { ClearAllOptions } from '@/types/store';
import type { KeyedApiState, RequestDescriptor } from '@core/store-engine';
import { prepareQuery } from '@utils/get-query-key';
import { noop } from '@utils/noop-logger';
import type { SubscriptionManager } from '@utils/subscription-registry';
import React from 'react';
import { type StoreApi, useStore } from 'zustand';
import { useShallow } from 'zustand/shallow';

/**
 * Hook bound to one store. Invalid params yield a stable non-retryable `error`
 * and inert actions instead of throwing during render.
 */
export interface UseApiQueryHook<TData> {
  (params?: Record<string, any>): {
    data: TData | null;
    /** True while a request runs, and from the first render of an uncached key. */
    loading: boolean;
    error: ApiError | null;
    /** Forces a request, superseding one already in flight. */
    refetch: () => void;
    /** Drops this query for all consumers, which stay idle until refetched. */
    clear: () => void;
  };
  /** Drops every query of this store; mounted consumers stay idle by default. */
  clearAll(): void;
  clearAll(options: ClearAllOptions): void;
  /** @deprecated Never populated by the library; use the hook's `error`. */
  getGlobalError: () => ApiError | null;
}

/** Engine parts and diagnostics context the adapter needs. */
interface ReactQueryAdapterOptions<T> {
  store: StoreApi<KeyedApiState<T>>;
  subscriptions: SubscriptionManager;
  endpoint: string;
  description: string;
  logger: FactoraLogger;
}

type PreparedQuery =
  | { key: string; request: RequestDescriptor; error: null }
  | { key: null; request: null; error: unknown };

/**
 * Adapts the framework-independent store engine to React.
 *
 * Every hook is called for both valid and invalid parameters. Invalid keys use
 * an inert selector/effect path, preserving React hook order across rerenders.
 * The effect subscribes before starting the request so GC cannot observe a
 * newly mounted query as unused between subscription and slot claiming.
 */
export const createQueryHook = <T>({
  store,
  subscriptions,
  endpoint,
  description,
  logger,
}: ReactQueryAdapterOptions<T>): UseApiQueryHook<T> => {
  const emptyParams: Record<string, any> = {};
  const useApiQuery: UseApiQueryHook<T> = (
    runtimeParams: Record<string, any> = emptyParams,
  ) => {
    const preparedQuery = React.useMemo<PreparedQuery>(() => {
      try {
        const { key, params } = prepareQuery(endpoint, runtimeParams);
        return {
          key,
          request: { endpoint, params },
          error: null,
        };
      } catch (error) {
        logger.error(`[${description}] Failed to generate query identity.`, {
          endpoint,
          message: error instanceof Error ? error.message : String(error),
        });
        return { key: null, request: null, error };
      }
    }, [runtimeParams]);

    // Keep the prepared descriptor stable for equivalent keys. The descriptor
    // itself was created in the same protected operation as the key above.
    /* oxlint-disable react-hooks/exhaustive-deps */
    const request = React.useMemo<RequestDescriptor | null>(
      () => preparedQuery.request,
      [preparedQuery.key],
    );
    /* oxlint-enable react-hooks/exhaustive-deps */
    const key = preparedQuery.key;

    // Distinguishes a key whose effect has not run yet from a cleared, idle one.
    const [requestedKey, setRequestedKey] = React.useState<string | null>(null);

    const triggerFetch = useStore(store, (state) => state.triggerFetch);
    const clearQueryState = useStore(store, (state) => state.clearQueryState);
    const queryState = useStore(
      store,
      useShallow((state: KeyedApiState<T>) => ({
        data: key ? (state.queries[key]?.data ?? null) : null,
        error: key ? (state.queries[key]?.error ?? null) : null,
        loading: key ? !!state.queries[key]?.inFlightPromise : false,
        known: key ? key in state.queries : false,
      })),
    );

    React.useEffect(() => {
      if (!key || !request) return undefined;
      // A failed query already shown by another consumer must not restart on
      // mount: toggling this consumer on `loading` would loop forever.
      const alreadyObserved = subscriptions.hasSubscribers(key);
      const subscriberId = subscriptions.subscribe(key);
      if (!(alreadyObserved && store.getState().queries[key]?.error)) {
        void triggerFetch(key, false, request).catch(noop);
      }
      setRequestedKey(key);

      return () => {
        subscriptions.unsubscribe(key, subscriberId);
        // A hidden `Activity` keeps this state while GC may evict the query, and
        // must report loading again when it is revealed.
        setRequestedKey(null);
      };
    }, [key, request, triggerFetch]);

    const refetch = React.useCallback(() => {
      if (!key || !request) return;

      // Clearing a query removes its stored request descriptor. The mounted
      // hook still owns the original transport values, so pass them back when
      // recreating the request instead of attempting to decode the cache key.
      void triggerFetch(key, true, request).catch(noop);
    }, [key, request, triggerFetch]);

    const clear = React.useCallback(() => {
      if (key) clearQueryState(key);
    }, [key, clearQueryState]);

    if (preparedQuery.error || !key || !request) {
      return {
        data: null,
        loading: false,
        error: {
          message:
            preparedQuery.error instanceof Error
              ? preparedQuery.error.message
              : 'Failed to generate query key',
          retryable: false,
        },
        refetch: noop,
        clear: noop,
      };
    }

    const { known, ...visible } = queryState;
    return {
      ...visible,
      loading: visible.loading || (!known && requestedKey !== key),
      refetch,
      clear,
    };
  };

  useApiQuery.clearAll = store.getState().clearAllQueryStates;
  useApiQuery.getGlobalError = () => store.getState().globalError;
  return useApiQuery;
};
