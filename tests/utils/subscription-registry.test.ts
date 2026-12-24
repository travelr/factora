// tests/utils/subscription-registry.test.ts
import { createSubscriptionManager } from '@utils/subscription-registry';
import { describe, expect, test, vi } from 'vitest';

describe('subscription registry', () => {
  test('Verifies unknown and duplicate unsubscriptions retain remaining subscribers', () => {
    const subscriptions = createSubscriptionManager();
    const first = subscriptions.subscribe('orders');
    const second = subscriptions.subscribe('orders');

    subscriptions.unsubscribe('unknown', first);
    subscriptions.unsubscribe('orders', Symbol('unknown'));
    expect(subscriptions.hasSubscribers('orders')).toBe(true);

    subscriptions.unsubscribe('orders', first);
    subscriptions.unsubscribe('orders', first);
    expect(subscriptions.hasSubscribers('orders')).toBe(true);

    subscriptions.unsubscribe('orders', second);
    expect(subscriptions.hasSubscribers('orders')).toBe(false);
  });

  test('Verifies onUnused fires once, after the last subscriber is gone', () => {
    const observed: boolean[] = [];
    const onUnused = vi.fn((key: string) => {
      observed.push(subscriptions.hasSubscribers(key));
    });
    const subscriptions = createSubscriptionManager(onUnused);
    const first = subscriptions.subscribe('orders');
    const second = subscriptions.subscribe('orders');

    subscriptions.unsubscribe('orders', first);
    expect(onUnused).not.toHaveBeenCalled();

    subscriptions.unsubscribe('orders', second);
    subscriptions.unsubscribe('orders', second);
    expect(onUnused).toHaveBeenCalledExactlyOnceWith('orders');
    expect(observed).toEqual([false]);
  });
});
