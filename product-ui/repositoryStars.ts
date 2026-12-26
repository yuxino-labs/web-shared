export type StarObservation = {
  count: number | string;
  checkedAt: string;
};

const minute = 60_000;
const freshness = 5 * minute;
const maxAge = 15 * minute;
const budget = 5_000;

function validCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function countFrom(data: unknown, repo: string, badge: boolean) {
  if (!data || typeof data !== "object") return null;
  const value = data as Record<string, unknown>;
  if (!badge) {
    return typeof value.full_name === "string" && value.full_name.toLowerCase() === repo &&
      validCount(value.stargazers_count) ? value.stargazers_count : null;
  }
  const { label, message } = value;
  if (label !== "stars" || typeof message !== "string") return null;
  if (/^\d+$/.test(message)) {
    const integer = Number(message);
    return validCount(integer) ? integer : null;
  }
  // Preserve a genuine abbreviation so the UI can explicitly mark it as approximate.
  return /^[1-9]\d*(?:\.\d{1,2})?[kmbgt]$/i.test(message) ? message : null;
}

function retryDeadline({ status, headers }: Response) {
  const limited = status === 403 || status === 429 || headers.get("x-ratelimit-remaining") === "0";
  const retry = headers.get("retry-after")?.trim();
  const reset = limited ? headers.get("x-ratelimit-reset")?.trim() : null;
  const now = Date.now();
  const retryAt = retry && /^\d+$/.test(retry) ? now + Number(retry) * 1000 : Date.parse(retry ?? "");
  const resetAt = reset && /^\d+$/.test(reset) ? Number(reset) * 1000 : 0;
  const deadline = Math.max(Number.isFinite(retryAt) ? retryAt : 0, resetAt);
  // On cross-origin responses GitHub may not expose either header.
  return limited && deadline <= now ? now + minute : deadline;
}

// Only the server's retry window survives a same-tab navigation. A restored
// BFCache document must also honor a later deadline seen in another language.
function cooldown(repo: string, source: "github" | "shields") {
  const key = "repository-stars:retry:" + repo + ":" + source;
  let memory = 0;
  function deadline() {
    try {
      const raw = globalThis.sessionStorage?.getItem(key);
      if (raw != null) {
        const stored = Number(raw);
        if (Number.isSafeInteger(stored) && stored > Date.now()) memory = Math.max(memory, stored);
        else globalThis.sessionStorage.removeItem(key);
      }
    } catch { /* Storage is optional, including in private browsing. */ }
    return memory;
  }
  function defer(until: number) {
    if (!Number.isSafeInteger(until) || until <= Date.now() || until <= deadline()) return;
    memory = until;
    try { globalThis.sessionStorage?.setItem(key, String(until)); }
    catch { /* Keep the deadline in this document. */ }
  }
  return { deadline, defer };
}

/** A deadline covers both headers and body, even for a fetch that ignores abort. */
async function readCount(repo: string, badge: boolean, parent: AbortSignal, timeout: number,
  onHeaders: (deadline: number) => void) {
  const controller = new AbortController();
  const { signal } = controller;
  const cancel = () => controller.abort();
  const interrupted = new Promise<null>((resolve) => {
    signal.addEventListener("abort", () => resolve(null), { once: true });
  });
  const timer = setTimeout(cancel, timeout);
  parent.addEventListener("abort", cancel, { once: true });
  try {
    const url = badge ? "https://img.shields.io/github/stars/" + repo + ".json"
      : "https://api.github.com/repos/" + repo;
    const request = async () => {
      const response = await fetch(url, {
        method: "GET", credentials: "omit", cache: "no-store", referrerPolicy: "no-referrer",
        headers: { Accept: badge ? "application/json" : "application/vnd.github+json" }, signal,
      });
      if (signal.aborted) return null;
      onHeaders(retryDeadline(response));
      if (!response.ok) return null;
      return countFrom(await response.json(), repo, badge);
    };
    return await Promise.race([request(), interrupted]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    parent.removeEventListener("abort", cancel);
  }
}

/** Create once per repository per document. No stored counts or background polling. */
export function createRepositoryStars(repository: string, { shields = false } = {}) {
  const repo = repository.toLowerCase();
  if (!/^[a-z0-9-]+\/[a-z0-9_.-]+$/.test(repo) || repo.endsWith("/..") || repo.endsWith("/.")) {
    throw new Error("Expected a GitHub owner/repository");
  }
  const listeners = new Set<() => void>();
  let value: StarObservation | null = null;
  let expiresAt = 0;
  let nextCheck = 0;
  const primary = cooldown(repo, "github");
  const fallback = cooldown(repo, "shields");
  let active: AbortController | undefined;
  let expiry: ReturnType<typeof setTimeout> | undefined;
  let parked = false;

  function publish(next: StarObservation | null) {
    if (next === value) return;
    value = next;
    listeners.forEach((notify) => notify());
  }
  function expire() {
    clearTimeout(expiry);
    if (!value) return;
    const remaining = expiresAt - Date.now();
    if (remaining <= 0) publish(null);
    else expiry = setTimeout(expire, remaining);
  }
  function visible() {
    return !parked && !globalThis.document?.hidden && globalThis.navigator?.onLine !== false;
  }
  function stop() {
    active?.abort();
    active = undefined;
  }
  async function refresh() {
    expire();
    const now = Date.now();
    if (!visible() || active || now < nextCheck) return;
    const github = now >= primary.deadline();
    const allowBadge = shields && now >= fallback.deadline();
    if (!github && (!allowBadge || value)) return;
    const request = new AbortController();
    active = request;
    const { signal } = request;
    try {
      // Keep at least 1.5 s for the existing badge fallback within the 5 s total.
      let count = github
        ? await readCount(repo, false, signal, allowBadge ? 3_500 : budget, primary.defer)
        : null;
      if (signal.aborted) return;
      const exact = count !== null;
      const remaining = now + budget - Date.now();
      if (!exact && allowBadge && remaining > 0 && visible()) {
        count = await readCount(repo, true, signal, remaining, fallback.defer);
      }
      if (signal.aborted) return;
      const at = Date.now();
      const inTime = at <= now + budget;
      nextCheck = at + (exact && inTime ? freshness : 30_000);
      if (count !== null && inTime) {
        expiresAt = at + maxAge;
        publish({ count, checkedAt: new Date(at).toISOString() });
        expire();
      }
    } finally {
      if (active === request) active = undefined;
    }
  }

  function resume(event?: Event) {
    if (event?.type === "pageshow") parked = false;
    if (event?.type === "online" && !value) nextCheck = 0;
    void refresh();
  }
  function hide() {
    parked = true;
    stop();
  }
  function subscribe(notify: () => void) {
    listeners.add(notify);
    if (listeners.size === 1) {
      parked = false;
      globalThis.document?.addEventListener("visibilitychange", resume);
      globalThis.window?.addEventListener("focus", resume);
      globalThis.window?.addEventListener("online", resume);
      globalThis.window?.addEventListener("offline", stop);
      globalThis.window?.addEventListener("pageshow", resume);
      globalThis.window?.addEventListener("pagehide", hide);
      resume();
    }
    return () => {
      listeners.delete(notify);
      if (listeners.size) return;
      globalThis.document?.removeEventListener("visibilitychange", resume);
      globalThis.window?.removeEventListener("focus", resume);
      globalThis.window?.removeEventListener("online", resume);
      globalThis.window?.removeEventListener("offline", stop);
      globalThis.window?.removeEventListener("pageshow", resume);
      globalThis.window?.removeEventListener("pagehide", hide);
      clearTimeout(expiry);
      // React may resubscribe synchronously while switching languages or checking
      // effects. Let the new header keep the same request in that case.
      queueMicrotask(() => { if (!listeners.size) stop(); });
    };
  }

  return {
    subscribe,
    getSnapshot: () => Date.now() < expiresAt ? value : null,
    getServerSnapshot: () => null,
  };
}
