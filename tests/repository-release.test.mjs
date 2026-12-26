import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  createRepositoryRelease, latestReleaseUrl, readRepositoryRelease, verifyRepositoryRelease,
} from '../product-ui/repositoryRelease.ts';

const mimi = {
  repository: 'yuxino/Mimi',
  files: v => ({ mac: `mimi_${v}_aarch64.dmg`, android: `mimi_${v}_android.apk` }),
};
const kiri = {
  repository: 'yuxino/Kiri',
  files: v => ({ dmg: `kiri_${v}_universal.dmg`, zip: `Kiri-${v}-Windows-x64-Portable.zip` }),
};
const fuwa = { repository: 'yuxino/Fuwa', files: v => ({ mac: `Fuwa-${v}.dmg` }) };
const force = {
  repository: 'yuxino/Force',
  files: (_, tag) => ({ linux: `Force-${tag}-linux-x86_64.tar.gz`, checksum: 'SHA256SUMS' }),
};

const storage = 'https://release-assets.githubusercontent.com/github-production-release-asset/';
const redirect = location => new Response(null, { status: 302, headers: { location } });
const file = (name, size = '4096') => new Response(null, { headers: {
  'content-disposition': `attachment; filename="${name}"`, 'content-length': size,
} });

function publisher(spec = mimi, change = () => undefined) {
  const root = 'https://github.com/' + spec.repository + '/releases';
  const calls = [];
  const tag = 'v2.11.4';
  const request = async (url, init) => {
    assert.equal(init.method, 'HEAD');
    assert.equal(init.credentials, 'omit');
    assert.equal(init.redirect, 'manual');
    assert.equal(init.referrerPolicy, 'no-referrer');
    assert.equal(init.cache, 'no-store');
    assert.equal(init.headers, undefined);
    const name = url.split('?')[0].split('/').at(-1);
    const stage = url === root + '/latest' ? 'latest'
      : url.startsWith(root + '/latest/download/') ? 'link'
      : url.startsWith(root + '/download/' + tag + '/') ? 'asset'
      : url.startsWith(storage) ? 'file' : 'unexpected';
    calls.push({ stage, signal: init.signal });
    const replacement = change(stage, name, calls.length);
    if (replacement !== undefined) return replacement;
    if (stage === 'latest') return redirect(root + '/tag/' + tag);
    if (stage === 'link') return redirect(root + '/download/' + tag + '/' + name);
    if (stage === 'asset') return redirect(storage + name + '?temporary=private');
    if (stage === 'file') return file(name);
    assert.fail('Unexpected host or route');
  };
  return { calls, run: options => verifyRepositoryRelease(spec, { fetch: request, ...options }) };
}

for (const spec of [mimi, kiri, fuwa, force]) {
  test(spec.repository + ' uses one stable tag and keeps temporary redirects out of the snapshot', async () => {
    const { calls, run } = publisher(spec);
    const release = await run();
    const names = spec.files('2.11.4', 'v2.11.4');
    assert.equal(calls.length, 2 + 3 * Object.keys(names).length);
    assert.equal(calls.at(-1).stage, 'latest');
    assert.equal(release.tag, 'v2.11.4');
    assert.equal(release.repository, spec.repository);
    assert.doesNotMatch(JSON.stringify(release), /temporary|githubusercontent/);
    for (const [key, name] of Object.entries(names)) {
      assert.deepEqual(release.assets[key], {
        name, url: 'https://github.com/' + spec.repository + '/releases/download/v2.11.4/' + name, size: 4096,
      });
    }
    assert.deepEqual(readRepositoryRelease(spec, JSON.parse(JSON.stringify(release))), release);
  });
}

test('unsupported repositories and unsuitable file maps cannot direct a request', async () => {
  assert.throws(() => latestReleaseUrl('yuxino/Mimi/../other'));
  for (const repository of ['other/Mimi', 'yuxino/other', 'yuxino/Mimi?x']) {
    const { calls, run } = publisher({ ...mimi, repository });
    await assert.rejects(run, /repository/);
    assert.equal(calls.length, 0);
  }
  for (const names of [{}, { a: '../file' }, { a: 'x', b: 'x' }, { a: 'x?file' }, { a: null }]) {
    const { calls, run } = publisher({ ...mimi, files: () => names });
    await assert.rejects(run, /filenames/);
    assert.equal(calls.length, 1);
  }
});

test('reject beta, foreign repositories, a mismatched package and a moving Latest', async () => {
  const root = 'https://github.com/yuxino/Mimi/releases/';
  for (const url of [
    root + 'tag/v2.11.4-beta', root + 'tag/v2.11.4?x', root + 'tag/v02.11.4',
    'https://github.com/other/Mimi/releases/tag/v2.11.4', 'https://example.org/tag/v2.11.4',
  ]) {
    const { calls, run } = publisher(mimi, () => redirect(url));
    await assert.rejects(run, /Latest/);
    assert.equal(calls.length, 1);
  }
  for (const path of ['v2.10.3/mimi_2.11.4_android.apk', 'v2.11.4/other.apk', 'v2.11.4/../other.apk']) {
    const { run } = publisher(mimi, stage => stage === 'link' ? redirect(root + 'download/' + path) : undefined);
    await assert.rejects(run, /Wrong release/);
  }
  const raced = publisher(mimi, (stage, name, count) =>
    stage === 'latest' && count > 1 ? redirect(root + 'tag/v2.11.5') : undefined);
  await assert.rejects(raced.run, /changed/);
});

test('a redirect alone never proves upload, and one missing asset invalidates the entire set', async () => {
  for (const [step, response] of [
    ['asset', new Response(null, { status: 404 })],
    ['asset', redirect('https://release-assets.githubusercontent.com.example.org/file')],
    ['asset', redirect('https://release-assets.githubusercontent.com@other.example.org/file')],
    ['file', file('another.apk')], ['file', new Response(null)],
    ...['0', '4.2', '-5', '9007199254740992'].map(size => ['file', file('mimi_2.11.4_android.apk', size)]),
  ]) {
    const { run, calls } = publisher(mimi, (stage, name) =>
      stage === step && name.endsWith('.apk') ? response : undefined);
    await assert.rejects(run);
    assert.ok(calls.every(c => c.signal.aborted && c.stage !== 'unexpected'));
  }
});

test('report status without exposing signed URLs, and do not retry throttling', async () => {
  for (const status of [403, 429, 503]) {
    const { calls, run } = publisher(mimi, () => new Response(null, { status }));
    await assert.rejects(run, new RegExp('HTTP ' + status));
    assert.equal(calls.length, 1);
  }
  const failed = publisher(mimi, stage => {
    if (stage === 'file') throw new Error('private URL with temporary query');
  });
  await assert.rejects(failed.run, { message: 'GitHub file unavailable' });
});

test('deadline or cancellation wins even when the transport ignores abort', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const cancel of [false, true]) {
    const { calls, run } = publisher(mimi, () => new Promise(() => {}));
    const controller = new AbortController();
    const pending = run({ timeoutMs: 500, signal: controller.signal });
    if (cancel) controller.abort();
    else t.mock.timers.tick(500);
    await assert.rejects(pending, /cancelled or timed out/);
    assert.ok(calls[0].signal.aborted);
  }
  const aborted = publisher();
  await assert.rejects(aborted.run({ signal: AbortSignal.abort() }), /cancelled/);
  assert.equal(aborted.calls.length, 0);
});

test('reject untrusted fields, incomplete releases, wrong tags and malformed browser data', async () => {
  const good = await publisher().run();
  const parse = value => readRepositoryRelease(mimi, value);
  const { mac, android } = good.assets;
  for (const patch of [
    { schema: 2 }, { repository: 'yuxino/Force' }, { tag: 'v2.11.5' }, { tag: 'v2.11.4-rc' },
    { draft: true }, { prerelease: true }, { checkedAt: NaN }, { checkedAt: -1 },
    { assets: { mac } }, { assets: { mac, android, extra: android } }, { assets: [] },
  ]) assert.equal(parse({ ...good, ...patch }), null);
  for (const patch of [
    { name: 'different.apk' }, { url: android.url + '?extra' }, { url: android.url + '#fragment' },
    { url: android.url.replace('github.com', 'user@github.com') }, { size: 0 }, { size: '20' },
    { url: android.url.replace('github.com', 'other.example') }, { url: android.url.replace('https:', 'http:') },
  ]) assert.equal(parse({ ...good, assets: { mac, android: { ...android, ...patch } } }), null);
  assert.equal(parse(null), null);
  assert.deepEqual(parse({ ...good, extra: 1 }), good);
});

test('SSR, hydration, repeated mounts, offline, focus restore and expiry make no browser requests', async t => {
  const now = Date.UTC(2026, 0, 1);
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now });
  const verified = await publisher().run();
  const document = new EventTarget(), window = new EventTarget(), navigator = { onLine: true };
  let requests = 0;
  for (const [name, value] of Object.entries({
    document, window, navigator, fetch: () => { requests++; throw Error('unexpected browser request'); },
  })) {
    const prior = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, configurable: true });
    t.after(() => prior ? Object.defineProperty(globalThis, name, prior) : Reflect.deleteProperty(globalThis, name));
  }
  await assert.rejects(verifyRepositoryRelease(mimi), /build time/);
  for (const data of [null, { ...verified, checkedAt: now + 1000 }, { ...verified, checkedAt: now - 60000 }]) {
    const store = createRepositoryRelease(mimi, data, 60000);
    const stop = store.subscribe(() => {});
    assert.equal(store.getSnapshot(), null);
    assert.equal(store.latest, 'https://github.com/yuxino/Mimi/releases/latest');
    stop();
  }
  const store = createRepositoryRelease(mimi, verified, 60000);
  assert.equal(store.getServerSnapshot(), null);
  assert.equal(store.getSnapshot(), null);
  const updates = [];
  const stop = store.subscribe(() => updates.push(store.getSnapshot()?.tag ?? null));
  const stopOther = store.subscribe(() => {});
  assert.deepEqual(store.getSnapshot(), verified);
  stopOther();
  navigator.onLine = false;
  window.dispatchEvent(new Event('offline'));
  assert.equal(store.getSnapshot(), null);
  navigator.onLine = true;
  window.dispatchEvent(new Event('online'));
  assert.deepEqual(store.getSnapshot(), verified);
  t.mock.timers.setTime(now + 60001);
  window.dispatchEvent(new Event('pageshow'));
  assert.equal(store.getSnapshot(), null);
  document.dispatchEvent(new Event('visibilitychange'));
  assert.deepEqual(updates, ['v2.11.4', null, 'v2.11.4', null]);
  stop();
  const expiry = createRepositoryRelease(mimi, { ...verified, checkedAt: Date.now() }, 500);
  const unmount = expiry.subscribe(() => {});
  assert.ok(expiry.getSnapshot());
  t.mock.timers.tick(500);
  assert.equal(expiry.getSnapshot(), null);
  unmount();
  assert.equal(requests, 0);
});

test('verified snapshots work without Object.hasOwn in older browsers', async () => {
  const snapshot = await publisher().run();
  let read;
  const previous = Object.hasOwn;
  try {
    Object.hasOwn = undefined;
    read = readRepositoryRelease(mimi, snapshot);
  } finally {
    Object.hasOwn = previous;
  }
  assert.deepEqual(read, snapshot);
});
