// src/types/store.ts
/**
 * @fileoverview Type definitions related to the API store's configuration and state.
 */

import type { ApiError } from './error';

/** Decides after a failed `attempt` (starting at 1) whether another may start. */
export type RetryDecider = (error: ApiError, attempt: number) => boolean;

/** Options for clearing every query of a store or of all stores. */
export interface ClearAllOptions {
  /**
   * Reload cleared queries that still have mounted consumers and resume polling.
   * Queries that were already cleared before this call stay idle.
   * Use only when the stored request descriptors remain valid after the context
   * change; omit on logout or parameterized workspace switches until consumers
   * have detached and new parameters are mounted.
   */
  refetchActive?: boolean;
}

/** Configuration options for an API store instance. */
export interface ApiStoreOptions {
  /** Time in milliseconds to keep successful fetch results cached. Defaults to 5 minutes. */
  cacheTTL?: number;
  /** Maximum number of retry attempts for a failed fetch. Defaults to 3. */
  retryAttempts?: number;
  /** Base delay in milliseconds before retrying a failed fetch. Defaults to 1000ms. */
  retryDelay?: number;
  /** A descriptive name for this API store instance, used in logs. */
  description?: string;
  /** Optional interval in minutes to automatically refetch data. Polling is managed by the store. */
  refetchIntervalMinutes?: number;
  /**
   * Grace period in milliseconds before a stale and unused query is evicted from memory by the
   * garbage collector, measured from the later of its last settled request and
   * last unsubscribe. Defaults to a safe value based on cacheTTL.
   */
  gcGracePeriod?: number;
  /** Optional request timeout in milliseconds. Disabled when omitted or zero. */
  requestTimeoutMs?: number;
  /**
   * Age in milliseconds after which successful cached queries can be revalidated
   * by calling revalidateAgedQueries. Disabled when omitted or non-positive.
   */
  revalidateAfterMs?: number;
  /** Optional retry policy. Defaults to the mapped error's `retryable` flag. */
  shouldRetry?: RetryDecider;
}
