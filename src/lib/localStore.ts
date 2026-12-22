// Local fallback store when Firebase is not configured yet.
// Uses localStorage so the UI is usable out-of-the-box.
const PREFIX = "tt:";

function read<T>(key: string): T[] {
  if (typeof window === "undefined") return [];
  try {
    return JSON.parse(localStorage.getItem(PREFIX + key) || "[]");
  } catch {
    return [];
  }
}
function write<T>(key: string, items: T[]) {
  localStorage.setItem(PREFIX + key, JSON.stringify(items));
  window.dispatchEvent(new CustomEvent("tt-store-change", { detail: key }));
}

export function localList<T>(key: string): T[] {
  return read<T>(key);
}

export function localCreate<T extends { id?: string }>(
  key: string,
  data: T,
): string {
  const items = read<T & { id: string }>(key);
  const id = data.id || crypto.randomUUID();
  const next = [...items, { ...(data as object), id } as T & { id: string }];
  write(key, next);
  return id;
}
export function localUpdate<T extends { id: string }>(
  key: string,
  id: string,
  patch: Partial<T>,
) {
  const items = read<T>(key);
  write(
    key,
    items.map((it) => (it.id === id ? { ...it, ...patch } : it)),
  );
}
export function localDelete(key: string, id: string) {
  const items = read<{ id: string }>(key);
  write(
    key,
    items.filter((it) => it.id !== id),
  );
}
export function localSubscribe(key: string, cb: () => void) {
  const handler = (e: Event) => {
    if ((e as CustomEvent).detail === key) cb();
  };
  window.addEventListener("tt-store-change", handler);
  return () => window.removeEventListener("tt-store-change", handler);
}
