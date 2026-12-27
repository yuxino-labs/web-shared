import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRepositoryStars, bindRepositoryStars, readRepositoryStarSnapshot, starRepositories } from '../product-ui/repositoryStars.ts';

const initial = Date.parse('2026-01-10T10:00:00Z');
const minute = 60_000;
const flush = () => new Promise(resolve => setImmediate(resolve));
const exact = count => Response.json({ label: 'stars', name: 'stars', message: String(count), value: String(count), link: [] });
const badge = message => Response.json({ label: 'stars', message });

function fixture(t, responses, options, session) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: initial });
  const calls = [];
  const document = Object.assign(new EventTarget(), { hidden: false });
  const window = new EventTarget();
  const navigator = { onLine: true };
  let storage = 0;
  const noStorage = { get() { storage++; throw Error('No storage'); } };
  const fetch = async (url, init) => {
    const source = new URL(url).hostname;
    calls.push({ source, init, url });
    const response = responses.shift();
    return typeof response === 'function' ? response(init) : response;
  };
  const saved = new Map();
  for (const [key, descriptor] of Object.entries({
    document: { value: document }, window: { value: window }, navigator: { value: navigator },
    fetch: { value: fetch }, localStorage: noStorage,
    sessionStorage: session ? { value: session } : { get() { throw Error('Blocked storage'); } },
  })) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, ...descriptor });
  }
  const source = createRepositoryStars('yuxino/mimi', options);
  const updates = [];
  const stops = [];
  t.after(() => {
    stops.forEach(stop => stop());
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
    assert.equal(storage, 0);
    for (const { url, init } of calls) {
      assert.equal(new URL(url).hostname, 'img.shields.io');
      assert.equal(init.redirect, 'error');
      assert.equal(init.method, 'GET');
      assert.equal(init.cache, 'no-store');
      assert.equal(init.credentials, 'omit');
      assert.equal(init.referrerPolicy, 'no-referrer');
      assert.equal(new Headers(init.headers).has('Authorization'), false);
    }
  });
  return {
    calls, source, updates,
    mount() {
      const stop = source.subscribe(() => updates.push(source.getSnapshot()?.count ?? null));
      stops.push(stop);
      return stop;
    },
    count: () => source.getSnapshot()?.count ?? null,
    advance: ms => t.mock.timers.tick(ms),
    send(event) {
      if (event === 'offline' || event === 'online') navigator.onLine = event === 'online';
      if (event === 'hidden' || event === 'visible') {
        document.hidden = event === 'hidden';
        document.dispatchEvent(new Event('visibilitychange'));
      } else {
        window.dispatchEvent(Object.assign(new Event(event), { persisted: event === 'pageshow' }));
      }
    },
  };
}

test('offline first visit waits for a visible connection, merges simultaneous events, accepts zero', async t => {
  const f = fixture(t, [exact(0)]);
  f.send('offline');
  f.mount();
  assert.equal(f.source.getServerSnapshot(), null);
  assert.equal(f.count(), null);
  f.send('hidden');
  f.send('online');
  assert.equal(f.calls.length, 0);
  f.send('visible');
  f.send('focus');
  f.send('online');
  f.send('pageshow');
  await flush();
  assert.equal(f.calls.length, 1);
  assert.deepEqual(f.updates, [0]);
});

test('remounting after a language change uses the same recent observation and no extra fetch', async t => {
  const f = fixture(t, [exact(617), exact(618)]);
  const stop = f.mount();
  await flush();
  const first = f.source.getSnapshot();
  stop();
  f.mount();
  f.send('pageshow');
  assert.equal(f.source.getSnapshot(), first);
  assert.equal(f.calls.length, 1);
  f.send('hidden');
  f.advance(6 * minute);
  f.send('focus');
  assert.equal(f.calls.length, 1);
  f.send('visible');
  f.send('focus');
  assert.equal(f.count(), 617);
  await flush();
  assert.equal(f.calls.length, 2);
  assert.deepEqual(f.updates, [617, 617, 618]);
});

test('an expired BFCache page discards its old number and only the restored page may refresh', async t => {
  const f = fixture(t, [exact(123), exact(124)]);
  f.mount();
  await flush();
  f.send('pagehide');
  f.advance(24 * 60 * minute);
  assert.equal(f.count(), null);
  f.send('focus');
  assert.equal(f.calls.length, 1);
  f.send('pageshow');
  f.send('visible');
  await flush();
  assert.equal(f.calls.length, 2);
  assert.equal(f.count(), 124);
});

test('a tab keeps stale exact data offline and retires it after 24 hours', async t => {
  const f = fixture(t, [exact(2), new Response(null, { status: 503 }), exact(4)]);
  f.mount();
  await flush();
  f.advance(7 * minute);
  f.send('focus');
  await flush();
  assert.equal(f.count(), 2);
  assert.equal(f.source.getSnapshot().stale, true);
  f.send('offline');
  f.advance((24 * 60 - 7) * minute);
  assert.equal(f.count(), null);
  f.advance(60 * minute);
  assert.equal(f.calls.length, 2);
  f.send('online');
  await flush();
  assert.equal(f.count(), 4);
});

test('offline cancels stalled decoding and a later online event may publish only the new result', async t => {
  let resolve;
  const pending = new Promise(done => { resolve = done; });
  const f = fixture(t, [{ ok: true, headers: new Headers(), json: () => pending }, exact(7)]);
  f.mount();
  await flush();
  f.send('offline');
  assert.equal(f.calls[0].init.signal.aborted, true);
  f.send('online');
  resolve({ label: 'stars', message: '100' });
  await flush();
  assert.deepEqual(f.updates, [7]);
  assert.equal(f.calls.length, 2);
});

test('a source without a fallback bounds JSON decoding to five seconds and retries on return', async t => {
  const f = fixture(t, [{ ok: true, headers: new Headers(), json: () => new Promise(() => {}) }, exact(13)]);
  f.mount();
  await flush();
  f.advance(5_000);
  await flush();
  assert.equal(f.calls[0].init.signal.aborted, true);
  assert.equal(f.count(), null);
  f.advance(minute);
  f.send('focus');
  await flush();
  assert.equal(f.count(), 13);
  assert.ok(f.calls.every(call => call.source === 'img.shields.io'));
});

test('a late exact response does not earn the success window', async t => {
  const f = fixture(t, [exact(4), exact(5)]);
  f.mount();
  // A busy main thread can resume the response before its overdue timeout runs.
  t.mock.timers.setTime(initial + 5_001);
  await flush();
  assert.equal(f.calls[0].init.signal.aborted, false);
  assert.equal(f.count(), null);
  f.advance(29_999);
  f.send('focus');
  assert.equal(f.calls.length, 1);
  f.advance(1);
  f.send('focus');
  await flush();
  assert.deepEqual(f.updates, [5]);
});

test('a slow primary leaves 1.5 seconds for an opt-in badge and cannot overwrite it later', async t => {
  let resolve;
  const pending = new Promise(done => { resolve = done; });
  const f = fixture(t, [pending, badge('1.3k')], { shields: true });
  f.mount();
  f.advance(3_499);
  assert.equal(f.calls.length, 1);
  f.advance(1);
  await flush();
  assert.equal(f.calls[0].init.signal.aborted, true);
  assert.equal(f.calls[1].source, 'img.shields.io');
  assert.equal(f.count(), '1.3k');
  resolve(exact(1234));
  await flush();
  assert.deepEqual(f.updates, ['1.3k']);
});

for (const [kind, status, retry, reset, wait] of [
  ['seconds', 403, '180', 120, 180],
  ['epoch seconds', 429, '30', 240, 240],
  ['HTTP date', 429, new Date(initial + 5 * minute).toUTCString(), 60, 300],
  ['unreadable headers', 403, null, null, 60],
]) {
  test('respects the latest limit deadline from ' + kind + ' across online, focus and BFCache', async t => {
    const headers = new Headers();
    if (retry) headers.set('Retry-After', retry);
    if (reset) headers.set('X-RateLimit-Reset', String(initial / 1000 + reset));
    const f = fixture(t, [new Response(null, { status, headers }), exact(43)]);
    const stop = f.mount();
    await flush();
    stop();
    f.mount();
    f.advance(wait * 1000 - 1);
    f.send('offline');
    f.send('online');
    f.send('pageshow');
    f.send('focus');
    assert.equal(f.calls.length, 1);
    f.advance(1);
    f.send('visible');
    f.send('focus');
    await flush();
    assert.equal(f.calls.length, 2);
    assert.equal(f.count(), 43);
  });
}

function tab() {
  const values = new Map();
  return {
    values, getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: key => values.delete(key),
  };
}

test('an in-flight request survives an immediate language remount, but not a real unmount', async t => {
  let finish;
  const f = fixture(t, [new Promise(resolve => { finish = resolve; }), new Promise(() => {})]);
  const first = f.mount();
  first();
  const second = f.mount();
  f.send('pageshow');
  await flush();
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].init.signal.aborted, false);
  finish(exact(2));
  await flush();
  assert.deepEqual(f.updates, [2]);
  f.advance(5 * minute);
  f.send('focus');
  second();
  await flush();
  assert.equal(f.calls[1].init.signal.aborted, true);
  f.send('focus');
  f.send('online');
  assert.equal(f.calls.length, 2);
});

test('disabled session storage falls back to an in-memory cooldown without touching localStorage', async t => {
  const session = tab();
  session.setItem = () => { throw Error('Quota exceeded'); };
  const f = fixture(t, [new Response(null, { status: 403, headers: { 'Retry-After': '1800' } }), exact(6)], {}, session);
  f.mount();
  await flush();
  f.advance(29 * minute);
  f.send('online');
  assert.equal(f.calls.length, 1);
  f.advance(minute);
  f.send('visible');
  await flush();
  assert.equal(f.count(), 6);
  assert.equal(session.values.size, 0);
});

test('twelve fixed public repositories use the matching dynamic endpoint, never a browser GitHub API call', async t => {
  const f = fixture(t, Array.from({ length: 12 }, (_, i) => exact(i)));
  const repos = Object.values(starRepositories);
  assert.equal(new Set(repos).size, 12);
  assert.equal(starRepositories['meow-web'], 'yuxino/Hachime');
  assert.equal(starRepositories['osu-web'], 'yuxino/Osu');
  for (const [i, repo] of repos.entries()) {
    const store = createRepositoryStars(repo.toLowerCase());
    const stop = store.subscribe(() => {});
    await flush();
    assert.equal(store.getSnapshot().count, i);
    assert.equal(store.href, 'https://github.com/' + repo);
    const url = new URL(f.calls[i].url);
    assert.equal(url.pathname, '/badge/dynamic/json.json');
    assert.deepEqual([...url.searchParams], [
      ['url', 'https://api.github.com/repos/' + repo], ['query', '$.stargazers_count'], ['label', 'stars']
    ]);
    stop();
  }
  for (const repo of ['../repo', 'yuxino/Private', 'other/Mimi', 'yuxino/Mimi?user=foo']) {
    assert.throws(() => createRepositoryStars(repo));
  }
  assert.equal(f.calls.length, 12);
});

test('rejects wrong labels, wrong repositories, unsafe numbers, approximations and errors from the primary', async t => {
  const bad = [
    { label: 'issues', message: '8' }, { label: 'stars', value: '5', message: '3' },
    { label: 'stars', message: '99', link: ['https://github.com/yuxino/Kiri'] },
    { label: 'stars', message: '10', isError: true }, { stargazers_count: 4 },
    ...['1.3k', '007', '-1', '0.5', '1,002', '9007199254740992', 'upstream rate limited'].map(message => ({ label: 'stars', message })),
  ];
  const f = fixture(t, [...bad.map(item => Response.json(item)), exact(0)]);
  f.mount();
  for (const _ of bad) {
    await flush();
    assert.equal(f.count(), null);
    f.advance(3 * minute);
  }
  await flush();
  assert.equal(f.count(), 0);
});

test('visible page refreshes without clicks, a limit blocks both endpoints and exact values can decline', async t => {
  const limit = new Response(null, { status: 429, headers: { 'Retry-After': '600' } });
  const f = fixture(t, [exact(1700), limit, exact(1699)], { shields: true });
  f.mount();
  await flush();
  f.advance(3 * minute - 1);
  assert.equal(f.calls.length, 1);
  f.advance(1);
  await flush();
  assert.equal(f.count(), 1700);
  assert.equal(f.source.getSnapshot().stale, true);
  f.advance(10 * minute - 1);
  f.send('focus');
  assert.equal(f.calls.length, 2);
  f.advance(1);
  await flush();
  assert.equal(f.count(), 1699);
  assert.equal(f.source.getSnapshot().stale, false);
  assert.equal(f.calls.length, 3);
});

for (const status of [403, 429]) {
  test(status + ' holds across language navigation, BFCache and the optional badge without forging numbers', async t => {
    const session = tab();
    const blocked = new Response(null, { status, headers: { 'Retry-After': '1800' } });
    const f = fixture(t, [blocked, exact(69)], { shields: true }, session);
    f.mount();
    await flush();
    f.send('pagehide');
    const next = createRepositoryStars('Yuxino/Mimi', { shields: true });
    const stop = next.subscribe(() => {});
    await flush();
    assert.equal(next.getSnapshot(), null);
    stop();
    f.send('pageshow');
    f.advance(30 * minute - 1);
    assert.equal(f.count(), null);
    assert.equal(f.calls.length, 1);
    f.advance(1);
    await flush();
    assert.equal(f.count(), 69);
  });
}

test('restored page uses newer tab data and its newest deadline', async t => {
  const session = tab();
  const blocked = new Response(null, { status: 429, headers: { 'Retry-After': '600' } });
  const f = fixture(t, [exact(10), exact(12), blocked, exact(7)], {}, session);
  f.mount();
  await flush();
  f.send('pagehide');
  const other = createRepositoryStars('Yuxino/Mimi');
  const stop = other.subscribe(() => {});
  assert.equal(other.getSnapshot().count, 10);
  assert.equal(f.calls.length, 1);
  f.advance(3 * minute);
  await flush();
  f.advance(3 * minute);
  await flush();
  stop();
  f.send('pageshow');
  assert.equal(f.count(), 12);
  f.advance(10 * minute - 1);
  f.send('focus');
  assert.equal(f.calls.length, 3);
  f.advance(1);
  await flush();
  assert.equal(f.count(), 7);
});

test('a stale build snapshot beats an estimate, invalid and future snapshots are ignored', async t => {
  const snapshot = { repository: 'yuxino/Mimi', count: 0, checkedAt: new Date(initial - 4 * minute).toISOString() };
  const f = fixture(t, [badge('upstream rate limited'), exact(5)], { shields: true, snapshot });
  for (const override of [{ repository: 'yuxino/Kiri' }, { count: -1 }, { count: '1.3k' },
    { checkedAt: 'invalid' }, { checkedAt: new Date(initial + 1).toISOString() },
    { checkedAt: new Date(initial - 24 * 60 * minute).toISOString() }]) {
    assert.equal(createRepositoryStars('yuxino/Mimi', { snapshot: { ...snapshot, ...override } }).getSnapshot(), null);
  }
  assert.equal(f.source.getServerSnapshot(), null);
  assert.equal(f.source.getSnapshot().source, 'build');
  f.mount();
  await flush();
  assert.equal(f.count(), 0);
  assert.equal(f.calls.length, 1);
  f.advance(30_000);
  await flush();
  assert.equal(f.count(), 5);
});

test('compact fallback is marked, never persisted as exact, and yields to the primary', async t => {
  const session = tab();
  const f = fixture(t, [badge('unavailable'), badge('1.3k'), exact(1266)], { shields: true }, session);
  f.mount();
  await flush();
  assert.equal(f.source.describe(f.source.getSnapshot(), 'en', 'GitHub').text, '≈1.3k');
  assert.equal(session.values.size, 0);
  assert.equal(new URL(f.calls[1].url).pathname, '/github/stars/yuxino/mimi.json');
  f.advance(minute);
  await flush();
  assert.equal(f.count(), 1266);
  assert.equal(f.source.describe(f.source.getSnapshot(), 'en', 'GitHub').text, '1,266');
});

test('static binding only touches matching links and preserves the same count node across changes', async t => {
  const f = fixture(t, [exact(0), exact(45678)]);
  const node = { textContent: '—' };
  const anchor = {
    href: f.source.href, dataset: {}, hasAttribute: attr => attr === 'data-product-stars',
    querySelector: s => s === '[data-star-count]' ? node : null,
    setAttribute(name, value) { this[name] = value; },
  };
  assert.throws(() => bindRepositoryStars({ ...anchor, href: 'https://github.com/yuxino/Koe' }, f.source, 'ar', 'GitHub'));
  const stop = bindRepositoryStars(anchor, f.source, 'ar-EG', 'GitHub');
  assert.equal(node.textContent, '—');
  await flush();
  assert.equal(node.textContent, new Intl.NumberFormat('ar-EG').format(0));
  assert.ok(anchor.title.includes(node.textContent));
  assert.equal(anchor['aria-label'], anchor.title);
  f.advance(3 * minute);
  await flush();
  assert.equal(node.textContent, new Intl.NumberFormat('ar-EG').format(45678));
  assert.equal(anchor.dataset.productStars, 'current');
  stop();
  await flush();
  f.advance(4 * minute);
  assert.equal(f.calls.length, 2);
});

test('build snapshot is opt-in, exact and timestamped at acceptance; a failure never refreshes it', async t => {
  const f = fixture(t, [exact(0), badge('1.2k'), new Response(null, { status: 403 })]);
  assert.equal(f.calls.length, 0);
  const snapshot = await readRepositoryStarSnapshot('meow-web');
  assert.deepEqual(snapshot, { repository: 'yuxino/Hachime', count: 0, checkedAt: new Date(initial).toISOString() });
  assert.equal(await readRepositoryStarSnapshot('mimi-web'), null);
  assert.equal(await readRepositoryStarSnapshot('koe-web'), null);
  await assert.rejects(readRepositoryStarSnapshot('unknown-site'));
  assert.equal(f.calls.length, 3);
  const store = createRepositoryStars('yuxino/Hachime', { snapshot });
  const stop = store.subscribe(() => {});
  assert.equal(store.getSnapshot().count, 0);
  assert.equal(f.calls.length, 3);
  stop();
});

test('changing language does not spam an unavailable endpoint or persist fake counts', async t => {
  const session = tab();
  const f = fixture(t, [new Response(null, { status: 503 }), exact(11)], {}, session);
  f.mount();
  await flush();
  f.send('pagehide');
  const store = createRepositoryStars('yuxino/Mimi');
  const stop = store.subscribe(() => {});
  f.advance(29_999);
  assert.equal(f.calls.length, 1);
  assert.equal(store.getSnapshot(), null);
  f.advance(1);
  await flush();
  assert.equal(store.getSnapshot().count, 11);
  stop();
});

test('invalid session data cannot pin a count, forge another project or block refresh forever', async t => {
  const session = tab();
  const f = fixture(t, [exact(4)], {}, session);
  session.setItem('repository-stars:v2:yuxino/Mimi', JSON.stringify({
    repository: 'yuxino/Kiri', checkedAt: new Date(initial).toISOString(), count: 9999,
  }));
  session.setItem('repository-stars:v2:yuxino/Mimi:retry', String(initial + 365 * 24 * 60 * minute));
  session.setItem('repository-stars:v2:shields-until', 'Infinity');
  f.mount();
  assert.equal(f.count(), null);
  await flush();
  assert.equal(f.count(), 4);
});

for (const [reason, headers, wait] of [
  ['out-of-range reset', { 'X-RateLimit-Reset': '8640000000001' }, 60],
  ['out-of-range delay', { 'Retry-After': '8640000000001' }, 60],
  ['valid delay and invalid reset', { 'Retry-After': '1800', 'X-RateLimit-Reset': '8640000000001' }, 1800],
  ['valid date and invalid reset', {
    'Retry-After': new Date(initial + 5 * minute).toUTCString(), 'X-RateLimit-Reset': '8640000000001',
  }, 300],
]) {
  test('rate-limit recovery with ' + reason, async t => {
    const session = tab();
    const f = fixture(t, [new Response(null, { status: 429, headers }), exact(12)], { shields: true }, session);
    f.mount();
    await flush();
    assert.equal(session.getItem('repository-stars:v2:shields-until'), String(initial + wait * 1000));
    f.advance(wait * 1000 - 1);
    f.send('pageshow');
    assert.equal(f.calls.length, 1);
    f.advance(1);
    await flush();
    assert.equal(f.count(), 12);
    assert.equal(f.calls.length, 2);
  });
}

test('an old out-of-range tab deadline cannot block reads or corrupt the next cooldown', async t => {
  const session = tab();
  const key = 'repository-stars:v2:shields-until';
  session.setItem(key, '8640000000001000');
  const f = fixture(t, [new Response(null, { status: 429, headers: { 'Retry-After': '1800' } }), exact(9)], {}, session);
  f.mount();
  await flush();
  assert.equal(f.calls.length, 1);
  assert.equal(session.getItem(key), String(initial + 30 * minute));
  f.advance(30 * minute);
  await flush();
  assert.equal(f.count(), 9);
});
