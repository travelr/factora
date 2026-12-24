// src/core/api-store-registry.ts
/** Public compatibility facade over the default runtime's unified registry. */
import type { FactoraLogger } from '@/types/dependencies';
import type { ClearAllOptions } from '@/types/store';

import {
  createPartialStoreHandle,
  defaultRuntime,
  type StoreHandle,
} from './runtime';

/** Public subset of store actions; omitted actions become no-ops. */
export interface StoreActions {
  refetchStaleQueries: () => void;
  revalidateAgedQueries?: () => void;
  clearAllQueryStates: (options?: ClearAllOptions) => void;
}

/** Sets the logger for global actions and internal runtime errors. */
export const initializeApiRegistry = (dependencies: {
  logger: FactoraLogger;
}): void => {
  defaultRuntime.setLogger(dependencies.logger);
};

/** Registers a complete handle and returns its deregistration callback. */
export const registerStoreHandle = (handle: StoreHandle): (() => void) =>
  defaultRuntime.registerStore(handle);

/**
 * Registers partial actions and returns their deregistration callback. Invalid
 * input is reported and ignored so a bad registration cannot break the caller.
 */
export const registerStoreActions = (actions: StoreActions): (() => void) => {
  if (
    typeof actions?.refetchStaleQueries !== 'function' ||
    typeof actions?.clearAllQueryStates !== 'function'
  ) {
    defaultRuntime.reportInternalError(
      'register store actions',
      new TypeError('Invalid store actions object.'),
    );
    return () => undefined;
  }
  return defaultRuntime.registerStore(createPartialStoreHandle(actions));
};

/** Refetches mounted queries older than their store's `cacheTTL`. */
export const refetchAllStaleQueries = (): void => {
  defaultRuntime.refetchAllStaleQueries();
};

/** Refetches mounted queries older than their store's `revalidateAfterMs`. */
export const revalidateAgedQueries = (): void => {
  defaultRuntime.revalidateAgedQueries();
};

/**
 * Drops all cached queries and aborts their requests in every registered store.
 * Mounted consumers stay idle unless `refetchActive` is set.
 *
 * The parameterless overload keeps `onClick={clearAllApiStores}` type-correct:
 * a DOM event is not assignable to `ClearAllOptions`.
 */
export function clearAllApiStores(): void;
export function clearAllApiStores(options: ClearAllOptions): void;
export function clearAllApiStores(options?: ClearAllOptions): void {
  defaultRuntime.clearAllQueryStates(options);
}
