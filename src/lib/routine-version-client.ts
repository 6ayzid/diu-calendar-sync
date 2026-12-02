export interface RoutineVersionClientData {
  success?: boolean;
  version?: string;
  rawVersion?: string;
  updatedAt?: string;
  syncedAt?: string | null;
  timestamp?: number;
}

const CLIENT_TTL_MS = 3 * 60 * 1000; // 3 minutes

let inflightPromise: Promise<RoutineVersionClientData | null> | null = null;
let cachedResult: { data: RoutineVersionClientData; fetchedAt: number } | null = null;

/**
 * Deduplicated client-side fetcher for /api/routine_version.
 * Prevents multiple mounted components (e.g. Home + desktop/mobile VersionBadge)
 * from firing duplicate requests on initial load.
 */
export function fetchRoutineVersionClient(
  force = false
): Promise<RoutineVersionClientData | null> {
  const now = Date.now();
  if (!force && cachedResult && now - cachedResult.fetchedAt < CLIENT_TTL_MS) {
    return Promise.resolve(cachedResult.data);
  }

  if (!force && inflightPromise) {
    return inflightPromise;
  }

  const promise = fetch('/api/routine_version')
    .then((res) => {
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.json() as Promise<RoutineVersionClientData>;
    })
    .then((data) => {
      if (data && data.success) {
        cachedResult = { data, fetchedAt: Date.now() };
      }
      return data;
    })
    .catch((err) => {
      console.warn('Routine version query fallback:', err);
      return null;
    })
    .finally(() => {
      if (inflightPromise === promise) {
        inflightPromise = null;
      }
    });

  inflightPromise = promise;
  return promise;
}
