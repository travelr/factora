// src/utils/subscription-registry.ts
/**
 * @fileoverview Tracks which query keys have mounted consumers. Each store owns
 * one manager, so stores with identical endpoints cannot share subscribers. It
 * depends on neither React nor the store and reports only key-level transitions.
 */

/** Subscriber bookkeeping for one store. */
export interface SubscriptionManager {
  /** Adds a subscriber and returns the id needed to remove it. */
  subscribe: (key: string) => symbol;
  /** Removes a subscriber. Unknown keys and repeated calls are ignored. */
  unsubscribe: (key: string, subscriberId: symbol) => void;
  hasSubscribers: (key: string) => boolean;
}

/**
 * Creates an empty manager.
 *
 * @param onUnused Called once each time a key loses its last subscriber, after
 * the key was removed, so `hasSubscribers` already returns false.
 */
export const createSubscriptionManager = (
  onUnused?: (key: string) => void,
): SubscriptionManager => {
  const subscribersByKey = new Map<string, Set<symbol>>();
  return {
    subscribe(key) {
      const subscribers = subscribersByKey.get(key) ?? new Set<symbol>();
      subscribersByKey.set(key, subscribers);
      const id = Symbol();
      subscribers.add(id);
      return id;
    },
    unsubscribe(key, id) {
      const subscribers = subscribersByKey.get(key);
      if (!subscribers) return;
      subscribers.delete(id);
      if (subscribers.size > 0) return;
      subscribersByKey.delete(key);
      onUnused?.(key);
    },
    hasSubscribers: (key) => (subscribersByKey.get(key)?.size ?? 0) > 0,
  };
};
