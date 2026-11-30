import Dexie from "dexie";
import type { ObservabilitySet } from "dexie";
import { localDb } from "./local-db";

type CacheEntry = {
  value: unknown;
  estimatedBytes: number;
  compact?: (value: unknown) => unknown;
  error?: LocalListCacheCapacityError;
};

export class LocalListCacheCapacityError extends Error {
  readonly code = "LOCAL_LIST_CACHE_CAPACITY_EXCEEDED";

  constructor() {
    super("Local memo list exceeds the cache capacity. Narrow the notebook or search scope.");
    this.name = "LocalListCacheCapacityError";
  }
}

export const isLocalListCacheCapacityError = (error: unknown): boolean =>
  typeof error === "object" && error !== null && "code" in error && error.code === "LOCAL_LIST_CACHE_CAPACITY_EXCEEDED";

type InFlightEntry = {
  generation: number;
  promise: Promise<unknown>;
};

export const LOCAL_LIST_CACHE_LIMITS = {
  maxEntries: 48,
  maxEstimatedBytes: 24 * 1024 * 1024,
  maxEntryEstimatedBytes: 12 * 1024 * 1024,
  maxItemsPerEntry: 50_000,
} as const;

const entries = new Map<string, CacheEntry>();
const inFlight = new Map<string, InFlightEntry>();
let estimatedBytes = 0;
let generation = 0;
let oversizedLoads = 0;

const freezeCacheValue = <T>(value: T): T => {
  if (value === null || typeof value !== "object" || Object.isFrozen(value)) return value;
  for (const child of Object.values(value as Record<string, unknown>)) freezeCacheValue(child);
  return Object.freeze(value);
};

const estimateCacheValueBytes = (key: string, value: unknown) => {
  try {
    const serialized = JSON.stringify(value);
    return serialized === undefined ? Number.POSITIVE_INFINITY : (key.length + serialized.length) * 2 + 64;
  } catch {
    return Number.POSITIVE_INFINITY;
  }
};

const removeEntry = (key: string) => {
  const entry = entries.get(key);
  if (!entry) return;
  entries.delete(key);
  estimatedBytes -= entry.estimatedBytes;
};

const touchEntry = (key: string, entry: CacheEntry) => {
  entries.delete(key);
  entries.set(key, entry);
};

const compactEntry = (key: string, entry: CacheEntry) => {
  if (!entry.compact) return false;
  const value = entry.compact(entry.value);
  entry.compact = undefined;
  const bytes = estimateCacheValueBytes(key, value);
  if (bytes >= entry.estimatedBytes) return false;
  estimatedBytes += bytes - entry.estimatedBytes;
  entry.value = freezeCacheValue(value);
  entry.estimatedBytes = bytes;
  return true;
};

const trimEntries = () => {
  // Keep compact query indexes before evicting summaries under shared scope/query pressure.
  if (estimatedBytes > LOCAL_LIST_CACHE_LIMITS.maxEstimatedBytes) {
    for (const [key, entry] of entries) {
      compactEntry(key, entry);
      if (estimatedBytes <= LOCAL_LIST_CACHE_LIMITS.maxEstimatedBytes) break;
    }
  }
  while (entries.size > LOCAL_LIST_CACHE_LIMITS.maxEntries
    || estimatedBytes > LOCAL_LIST_CACHE_LIMITS.maxEstimatedBytes) {
    const oldestKey = entries.keys().next().value as string | undefined;
    if (oldestKey === undefined) break;
    removeEntry(oldestKey);
  }
};

const storeEntry = <T>(key: string, value: T, itemCount?: number, compact?: (value: T) => T) => {
  let bytes = estimateCacheValueBytes(key, value);
  if (bytes > LOCAL_LIST_CACHE_LIMITS.maxEntryEstimatedBytes
    || (itemCount !== undefined && itemCount > LOCAL_LIST_CACHE_LIMITS.maxItemsPerEntry)) {
    oversizedLoads += 1;
    if (!compact) return;
    value = compact(value);
    compact = undefined;
    bytes = estimateCacheValueBytes(key, value);
    if (bytes > LOCAL_LIST_CACHE_LIMITS.maxEntryEstimatedBytes) {
      // Remember failure until invalidation: retries must not rescan all memo bodies.
      const error = new LocalListCacheCapacityError();
      removeEntry(key);
      const errorBytes = estimateCacheValueBytes(key, error.message);
      entries.set(key, { value: undefined, estimatedBytes: errorBytes, error });
      estimatedBytes += errorBytes;
      trimEntries();
      throw error;
    }
  }

  removeEntry(key);
  entries.set(key, {
    value: freezeCacheValue(value),
    estimatedBytes: bytes,
    compact: compact as CacheEntry["compact"],
  });
  estimatedBytes += bytes;
  trimEntries();
};

export const clearLocalListCache = () => {
  generation += 1;
  entries.clear();
  estimatedBytes = 0;
  oversizedLoads = 0;
};

export const getLocalListCacheGeneration = () => generation;

export const getLocalListCacheStats = () => ({
  entryCount: entries.size,
  estimatedBytes,
  oversizedLoads,
  generation,
  keys: [...entries.keys()],
});

export const getOrLoadLocalListCache = async <T>(
  key: string,
  load: () => Promise<T>,
  options: {
    bypassCache?: boolean;
    itemCount?: number;
    getItemCount?: (value: T) => number;
    /** Compact indexes use the byte budget, rather than the summary row limit. */
    compact?: (value: T) => T;
  } = {},
): Promise<T> => {
  if (options.bypassCache) return load();

  while (true) {
    const currentGeneration = generation;
    const cached = entries.get(key);
    if (cached) {
      touchEntry(key, cached);
      if (cached.error) throw cached.error;
      return cached.value as T;
    }

    const active = inFlight.get(key);
    if (active?.generation === currentGeneration) {
      const value = await active.promise as T;
      if (generation === currentGeneration) return value;
      continue;
    }

    const flight: InFlightEntry = {
      generation: currentGeneration,
      promise: Promise.resolve().then(async () => {
        const value = await load();
        if (generation === currentGeneration) {
          storeEntry(key, value, options.getItemCount?.(value) ?? options.itemCount, options.compact);
        }
        return value;
      }),
    };
    inFlight.set(key, flight);
    try {
      const value = await flight.promise as T;
      if (generation === currentGeneration) return value;
    } finally {
      if (inFlight.get(key) === flight) inFlight.delete(key);
    }
  }
};

const isLocalMemoOrNotebookMutation = (parts: ObservabilitySet) => {
  const localPrefix = `idb://${localDb.name}/`;
  const localParts = Object.keys(parts).filter((part) => part.startsWith(localPrefix));
  if (localParts.length === 0) return false;

  return localParts.some((part) => {
    const table = part.slice(localPrefix.length).split("/")[0];
    return table === "memos" || table === "notebooks" || !table;
  });
};

const handleStorageMutated = (parts: ObservabilitySet) => {
  if (isLocalMemoOrNotebookMutation(parts)) clearLocalListCache();
};

Dexie.on.storagemutated.subscribe(handleStorageMutated);
localDb.on("close", clearLocalListCache);
localDb.on("ready", clearLocalListCache);
localDb.on("versionchange", clearLocalListCache);

if (typeof window !== "undefined") {
  window.addEventListener("pageshow", clearLocalListCache);
}
