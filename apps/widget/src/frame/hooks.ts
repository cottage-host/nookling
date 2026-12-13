import { useEffect, useState } from "preact/hooks";
import { api } from "./api";

const cache = new Map<string, { at: number; data: unknown }>();
const TTL = 60_000;

/** GET with a small in-memory cache; `error` is set instead of throwing. */
export function useFetch<T>(path: string | null) {
  const hit = path ? cache.get(path) : undefined;
  const [data, setData] = useState<T | null>((hit?.data as T) ?? null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(Boolean(path) && !hit);
  useEffect(() => {
    if (!path) return;
    const cached = cache.get(path);
    if (cached) setData(cached.data as T);
    if (cached && Date.now() - cached.at < TTL) {
      setLoading(false);
      return;
    }
    let alive = true;
    setLoading(!cached);
    api
      .get<T>(path)
      .then((d) => {
        cache.set(path, { at: Date.now(), data: d });
        if (alive) {
          setData(d);
          setError(null);
        }
      })
      .catch((e: Error) => alive && setError(e.message))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [path]);
  return { data, error, loading };
}

/** Re-render every `ms` so relative times ("2m ago") stay fresh. */
export function useTick(ms = 30_000) {
  const [, set] = useState(0);
  useEffect(() => {
    const t = setInterval(() => set((n) => n + 1), ms);
    return () => clearInterval(t);
  }, [ms]);
}
