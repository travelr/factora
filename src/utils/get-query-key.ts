// src/utils/get-query-key.ts
/**
 * @fileoverview Canonicalizes supported request parameters into cache identities
 * and isolated transport snapshots for the React adapter and request engine.
 */
/** Tagged representation used to create unambiguous in-memory cache identities. */
type EncodedValue =
  | ['null']
  | ['undefined']
  | ['boolean', boolean]
  | ['number', number]
  | ['bigint', string]
  | ['string', string]
  | ['date', string]
  | ['array', EncodedValue[]]
  | ['object', Array<[string, EncodedValue]>];

interface SnapshotResult {
  encoded: EncodedValue;
  value: unknown;
}

const unsupported = (): never => {
  throw new TypeError('[getQueryKey] Unsupported query parameter value.');
};

const defineSnapshotProperty = (
  target: object,
  key: string,
  value: unknown,
): void => {
  Object.defineProperty(target, key, {
    configurable: true,
    enumerable: true,
    value,
    writable: true,
  });
};

/**
 * Validates, clones, and encodes a supported parameter value in one traversal.
 * Reading accessors happens only here, so a caller receives a data-only snapshot
 * instead of retaining mutable nested values from the original input.
 */
const snapshotValue = (value: unknown, stack: Set<object>): SnapshotResult => {
  if (value === null) return { encoded: ['null'], value: null };
  if (value === undefined) return { encoded: ['undefined'], value: undefined };
  if (typeof value === 'boolean') {
    return { encoded: ['boolean', value], value };
  }
  if (typeof value === 'string') {
    return { encoded: ['string', value], value };
  }
  if (typeof value === 'bigint') {
    return { encoded: ['bigint', value.toString()], value };
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return unsupported();
    const normalized = Object.is(value, -0) ? 0 : value;
    return { encoded: ['number', normalized], value };
  }
  if (typeof value === 'function' || typeof value === 'symbol') {
    return unsupported();
  }
  if (typeof value !== 'object') return unsupported();
  if (value instanceof Date) {
    const timestamp = value.getTime();
    if (Number.isNaN(timestamp)) return unsupported();
    const snapshot = new Date(timestamp);
    return { encoded: ['date', snapshot.toISOString()], value: snapshot };
  }

  if (stack.has(value)) {
    throw new TypeError(
      '[getQueryKey] Circular query parameters are not supported.',
    );
  }
  stack.add(value);
  try {
    if (Array.isArray(value)) {
      const snapshot = new Array<unknown>(value.length);
      const encodedItems = new Array<EncodedValue>(value.length);
      for (let index = 0; index < value.length; index += 1) {
        // Preserve sparse-array semantics from the original key traversal.
        if (!(index in value)) continue;
        const item = snapshotValue(value[index], stack);
        encodedItems[index] = item.encoded;
        defineSnapshotProperty(snapshot, String(index), item.value);
      }
      return { encoded: ['array', encodedItems], value: snapshot };
    }

    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
      return unsupported();
    }
    if (Object.getOwnPropertySymbols(value).length > 0) {
      return unsupported();
    }

    const entries = Object.entries(value).map(([key, item]) => ({
      key,
      item: snapshotValue(item, stack),
    }));
    const snapshot = Object.create(prototype) as Record<string, unknown>;
    entries.forEach(({ key, item }) => {
      defineSnapshotProperty(snapshot, key, item.value);
    });
    entries.sort(({ key: left }, { key: right }) =>
      left < right ? -1 : left > right ? 1 : 0,
    );
    return {
      encoded: ['object', entries.map(({ key, item }) => [key, item.encoded])],
      value: snapshot,
    };
  } finally {
    stack.delete(value);
  }
};

/**
 * Creates an isolated, validated copy of supported query parameters.
 * @throws {TypeError} If a value is unsupported or circular.
 */
export const snapshotQueryParams = (
  params?: Record<string, unknown> | null,
): Record<string, any> =>
  snapshotValue(params ?? {}, new Set()).value as Record<string, any>;

/**
 * Prepares the canonical identity and transport snapshot together.
 * @throws {TypeError} If the endpoint or a parameter value is invalid.
 */
export const prepareQuery = (
  endpoint: string,
  params?: Record<string, unknown> | null,
): { key: string; params: Record<string, any> } => {
  if (typeof endpoint !== 'string' || endpoint.length === 0) {
    throw new TypeError(
      '[getQueryKey] Invalid endpoint provided. Expected a non-empty string.',
    );
  }
  const snapshot = snapshotValue(params ?? {}, new Set());
  return {
    key: JSON.stringify([['string', endpoint], snapshot.encoded]),
    params: snapshot.value as Record<string, any>,
  };
};

/** Creates a canonical cache identity for supported query parameters. */
export const getQueryKey = (
  endpoint: string,
  params?: Record<string, unknown> | null,
): string => prepareQuery(endpoint, params).key;
