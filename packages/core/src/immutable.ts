export function freeze(value: unknown): void {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) freeze(child);
  }
}

// Object.freeze(map) alone still exposes Map.set, delete and clear to JS callers.
export function readonlyIndex<T>(entries: Iterable<readonly [string, T]>): ReadonlyMap<string, T> {
  const map = new Map(entries);
  const view: ReadonlyMap<string, T> = {
    size: map.size,
    get: (id) => map.get(id),
    has: (id) => map.has(id),
    entries: () => map.entries(),
    keys: () => map.keys(),
    values: () => map.values(),
    [Symbol.iterator]: () => map.entries(),
    forEach: (callback, context) => map.forEach((value, key) => callback.call(context, value, key, view)),
  };
  return Object.freeze(view);
}
