// The product supplies the canonical repository and exact installer names in
// source control. Neither a badge nor the downloaded snapshot chooses them.
const repositories = ["yuxino/Mimi", "yuxino/Kiri", "yuxino/Fuwa", "yuxino/Force"] as const;
type Repository = (typeof repositories)[number];

export type ReleaseSpec<Key extends string> = {
  repository: Repository;
  files: (version: string, tag: string) => Record<Key, string>;
};

export type ReleaseAsset = Readonly<{ name: string; url: string; size: number }>;
export type RepositoryRelease<Key extends string> = Readonly<{
  schema: 1;
  repository: Repository;
  tag: string;
  checkedAt: number;
  assets: Readonly<Record<Key, ReleaseAsset>>;
}>;

const day = 86_400_000;
const stable = /^v?(?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*)){2}$/;

export function latestReleaseUrl(repository: string): string {
  if (!repositories.some(name => name === repository))
    throw Error("Invalid GitHub repository");
  return `https://github.com/${repository}/releases/latest`;
}

function filenames<Key extends string>(spec: ReleaseSpec<Key>, tag: string) {
  if (!stable.test(tag)) throw Error("Expected a stable release tag");
  const entries = Object.entries<string>(spec.files(tag.replace(/^v/, ""), tag));
  if (!entries.length || new Set(entries.map(([, name]) => name)).size !== entries.length ||
      entries.some(([, name]) => typeof name !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(name)))
    throw Error("Expected distinct, plain release filenames");
  return entries;
}

function official(repository: string, tag: string, name: string, url: unknown): url is string {
  return url === `https://github.com/${repository}/releases/download/${tag}/${name}`;
}

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

// Revalidate serialized input. Never copy extra fields, signed redirects, or a
// partial set of installers into the displayed release.
export function readRepositoryRelease<Key extends string>(
  spec: ReleaseSpec<Key>, data: unknown,
): RepositoryRelease<Key> | null {
  if (!object(data) || data.schema !== 1 || data.repository !== spec.repository ||
      "draft" in data || "prerelease" in data ||
      typeof data.tag !== "string" || !stable.test(data.tag) ||
      typeof data.checkedAt !== "number" || !Number.isSafeInteger(data.checkedAt) ||
      data.checkedAt <= 0 || !object(data.assets)) return null;
  const { repository } = spec;
  latestReleaseUrl(repository);
  const { tag, checkedAt, assets } = data;
  const names = filenames(spec, tag);
  if (Object.keys(assets).length !== names.length) return null;
  const verified: [string, ReleaseAsset][] = [];
  for (const [key, name] of names) {
    const file = assets[key];
    if (!Object.prototype.hasOwnProperty.call(assets, key) || !object(file) || file.name !== name ||
        typeof file.size !== "number" || !Number.isSafeInteger(file.size) || file.size <= 0 ||
        !official(repository, tag, name, file.url)) return null;
    verified.push([key, Object.freeze({ name, url: file.url, size: file.size })]);
  }
  return Object.freeze({
    schema: 1 as const, repository, tag, checkedAt,
    assets: Object.freeze(Object.fromEntries(verified) as Record<Key, ReleaseAsset>),
  });
}

/** Build only. Resolve GitHub Latest twice around the actual, non-empty file
 * checks. The first latest/download redirect alone does not prove a file exists. */
export async function verifyRepositoryRelease<Key extends string>(
  spec: ReleaseSpec<Key>,
  options: { fetch?: typeof fetch; timeoutMs?: number; signal?: AbortSignal } = {},
): Promise<RepositoryRelease<Key>> {
  if (typeof window !== "undefined") throw Error("Verify releases at build time only");
  const latest = latestReleaseUrl(spec.repository);
  const request = options.fetch ?? globalThis.fetch;
  const controller = new AbortController();
  const { signal } = controller;
  const abort = () => controller.abort();
  const timeout = setTimeout(abort, options.timeoutMs ?? 15_000);
  const stopped = new Promise<never>((_, reject) => {
    signal.addEventListener("abort", () => reject(Error("Release verification cancelled or timed out")), { once: true });
  });
  options.signal?.addEventListener("abort", abort, { once: true });
  if (options.signal?.aborted) abort();

  async function head(url: string, stage: string, status: number) {
    signal.throwIfAborted();
    // Transport errors may contain temporary signed URLs. Expose only the stage and status.
    let response: Response;
    try {
      response = await request(url, {
        method: "HEAD", redirect: "manual", credentials: "omit", referrerPolicy: "no-referrer",
        cache: "no-store", signal,
      });
    } catch {
      throw Error(`GitHub ${stage} unavailable`);
    }
    if (response.status !== status || response.redirected)
      throw Error(`Unexpected GitHub ${stage} response (HTTP ${response.status})`);
    return response.headers;
  }

  async function latestTag() {
    const location = (await head(latest, "Latest", 302)).get("location");
    const tag = location?.split("/").at(-1);
    if (!tag || !stable.test(tag) ||
        location !== `https://github.com/${spec.repository}/releases/tag/${tag}`)
      throw Error("Unrecognized GitHub Latest target");
    return tag;
  }

  async function verify() {
    const tag = await latestTag();
    const files = filenames(spec, tag);
    const entries = await Promise.all(files.map(async ([key, name]) => {
      const link = (await head(`${latest}/download/${name}`, "asset link", 302)).get("location");
      if (!official(spec.repository, tag, name, link)) throw Error("Wrong release asset or tag");
      const location = (await head(link, "asset", 302)).get("location");
      if (!location?.startsWith("https://release-assets.githubusercontent.com/github-production-release-asset/"))
        throw Error("Unexpected GitHub asset storage");
      const headers = await head(location, "file", 200);
      const disposition = headers.get("content-disposition");
      const length = headers.get("content-length");
      if ((disposition !== `attachment; filename=${name}` && disposition !== `attachment; filename="${name}"`) ||
          !length || !/^[1-9]\d*$/.test(length) || !Number.isSafeInteger(Number(length)))
        throw Error(`Unverified GitHub file: ${name}`);
      return [key, Object.freeze({ name, url: link, size: Number(length) })] as const;
    }));
    if (await latestTag() !== tag) throw Error("GitHub Latest changed during verification");
    return Object.freeze({
      schema: 1 as const, repository: spec.repository, tag, checkedAt: Date.now(),
      assets: Object.freeze(Object.fromEntries(entries) as Record<Key, ReleaseAsset>),
    });
  }

  try {
    return await Promise.race([stopped, verify()]);
  } finally {
    clearTimeout(timeout);
    options.signal?.removeEventListener("abort", abort);
    abort();
  }
}

/** Browser store for useSyncExternalStore. No visitor requests or persistent cache.
 * Null always means to show the publisher's permanent Latest link. */
export function createRepositoryRelease<Key extends string>(
  spec: ReleaseSpec<Key>, data: unknown, maxAgeMs = day,
) {
  const latest = latestReleaseUrl(spec.repository);
  const release = readRepositoryRelease(spec, data);
  const listeners = new Set<() => void>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let current: RepositoryRelease<Key> | null = null;
  if (!Number.isSafeInteger(maxAgeMs) || maxAgeMs <= 0) throw Error("Invalid release lifetime");

  function refresh() {
    clearTimeout(timer);
    const age = release ? Date.now() - release.checkedAt : -1;
    const next = age >= 0 && age < maxAgeMs && globalThis.navigator?.onLine !== false ? release : null;
    if (next && listeners.size) timer = setTimeout(refresh, Math.min(maxAgeMs - age, 2_147_483_647));
    if (current === next) return;
    current = next;
    for (const notify of listeners) notify();
  }

  const events = ["online", "offline", "pageshow"];
  return {
    latest,
    getSnapshot: () => current,
    getServerSnapshot: () => null,
    subscribe(notify: () => void) {
      listeners.add(notify);
      if (listeners.size === 1) {
        for (const name of events) window.addEventListener(name, refresh);
        document.addEventListener("visibilitychange", refresh);
        refresh();
      }
      return () => {
        listeners.delete(notify);
        if (listeners.size) return;
        clearTimeout(timer);
        current = null;
        for (const name of events) window.removeEventListener(name, refresh);
        document.removeEventListener("visibilitychange", refresh);
      };
    },
  };
}
