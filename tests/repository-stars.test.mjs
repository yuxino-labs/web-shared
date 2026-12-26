import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRepositoryStars } from '../product-ui/repositoryStars.ts';

const initial = Date.parse('2026-01-10T10:00:00Z');
const minute = 60_000;
const flush = () => new Promise(resolve => setImmediate(resolve));
const github = (count, name = 'Yuxino/Mimi') => Response.json({ full_name: name, stargazers_count: count });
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
    calls.push({ source, init });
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
    for (const { init } of calls) {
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
  const f = fixture(t, [github(0)]);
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
  const f = fixture(t, [github(617), github(618)]);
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
  assert.deepEqual(f.updates, [617, 618]);
});

test('a stale BFCache page discards its old number and only the restored page may refresh', async t => {
  const f = fixture(t, [github(123), github(124)]);
  f.mount();
  await flush();
  f.send('pagehide');
  f.advance(15 * minute);
  assert.equal(f.count(), null);
  f.send('focus');
  assert.equal(f.calls.length, 1);
  f.send('pageshow');
  f.send('visible');
  await flush();
  assert.equal(f.calls.length, 2);
  assert.equal(f.count(), 124);
});

test('expired observations disappear with no polling even if a refresh failed', async t => {
  const f = fixture(t, [github(2), new Response(null, { status: 503 }), github(4)]);
  f.mount();
  await flush();
  f.advance(7 * minute);
  f.send('focus');
  await flush();
  assert.equal(f.count(), 2);
  f.advance(8 * minute);
  assert.equal(f.count(), null);
  f.advance(60 * minute);
  assert.equal(f.calls.length, 2);
  f.send('focus');
  await flush();
  assert.equal(f.count(), 4);
});

test('offline cancels stalled decoding and a later online event may publish only the new result', async t => {
  let resolve;
  const pending = new Promise(done => { resolve = done; });
  const f = fixture(t, [{ ok: true, headers: new Headers(), json: () => pending }, github(7)]);
  f.mount();
  await flush();
  f.send('offline');
  assert.equal(f.calls[0].init.signal.aborted, true);
  f.send('online');
  resolve({ full_name: 'yuxino/mimi', stargazers_count: 100 });
  await flush();
  assert.deepEqual(f.updates, [7]);
  assert.equal(f.calls.length, 2);
});

test('a source without a fallback bounds JSON decoding to five seconds and retries on return', async t => {
  const f = fixture(t, [{ ok: true, headers: new Headers(), json: () => new Promise(() => {}) }, github(13)]);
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
  assert.ok(f.calls.every(call => call.source === 'api.github.com'));
});

test('a late exact response does not earn the five-minute success window', async t => {
  const f = fixture(t, [github(4), github(5)]);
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
  resolve(github(1234));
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
    const f = fixture(t, [new Response(null, { status, headers }), github(43)]);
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

test('an estimate does not override GitHub rate limits; Shields also observes its own limit', async t => {
  const limit = seconds => new Response(null, { status: 429, headers: { 'Retry-After': String(seconds) } });
  const f = fixture(t, [limit(120), limit(180), limit(120), badge('1.3k'), github(1266)], { shields: true });
  f.mount();
  await flush();
  f.advance(120_000);
  f.send('focus');
  await flush();
  assert.equal(f.calls.length, 3);
  f.advance(60_000);
  f.send('focus');
  await flush();
  assert.equal(f.count(), '1.3k');
  f.advance(59_999);
  f.send('focus');
  assert.equal(f.calls.length, 4);
  f.advance(1);
  f.send('pageshow');
  await flush();
  assert.equal(f.count(), 1266);
  assert.deepEqual(f.calls.map(c => c.source), ['api.github.com','img.shields.io','api.github.com','img.shields.io','api.github.com']);
});

test('rejects a missing or mismatched repository instead of attributing its count to this site', async t => {
  const f = fixture(t, [github(45, 'someone/Mimi'), Response.json({ stargazers_count: 42 }), github(6)]);
  f.mount();
  await flush();
  assert.equal(f.count(), null);
  f.advance(minute);
  f.send('focus');
  await flush();
  assert.equal(f.count(), null);
  f.advance(minute);
  f.send('visible');
  await flush();
  assert.equal(f.count(), 6);
  assert.throws(() => createRepositoryStars('../repo'));
});

function tab() {
  const values = new Map();
  return {
    values, getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: key => values.delete(key),
  };
}

for (const status of [403, 429]) {
  test(status + ' survives language navigation and back for 30 min, without saving a Star count', async t => {
    const session = tab();
    const blocked = new Response(null, { status, headers: {
      'Retry-After': status === 403 ? '1800' : '600',
      'X-RateLimit-Reset': String(initial / 1000 + (status === 403 ? 600 : 1800)),
    } });
    const f = fixture(t, [blocked, badge('1.3k'), badge('1.3k'), github(1266)], { shields: true }, session);
    f.mount();
    await flush();
    const deadline = String(initial + 30 * minute);
    assert.deepEqual([...session.values], [['repository-stars:retry:yuxino/mimi:github', deadline]]);
    f.send('pagehide');
    const japanese = createRepositoryStars('Yuxino/Mimi', { shields: true });
    assert.equal(japanese.getSnapshot(), null);
    const leave = japanese.subscribe(() => {});
    await flush();
    assert.equal(japanese.getSnapshot().count, '1.3k');
    assert.deepEqual(f.calls.map(c => c.source), ['api.github.com', 'img.shields.io', 'img.shields.io']);
    assert.deepEqual([...session.values.values()], [deadline]);
    leave();
    f.send('pageshow');
    f.advance(30 * minute - 1);
    assert.equal(f.count(), null);
    const translated = createRepositoryStars('yuxino/mimi');
    const close = translated.subscribe(() => {});
    assert.equal(f.calls.length, 3);
    close();
    f.advance(1);
    f.send('focus');
    await flush();
    assert.equal(f.count(), 1266);
    assert.equal(session.values.size, 0);
  });
}

test('restoring an older page reads a newer deadline from the same tab, never from another repo', async t => {
  const session = tab();
  const limited = new Response(null, { status: 429, headers: { 'Retry-After': '1800' } });
  const f = fixture(t, [github(33), limited, github(4, 'yuxino/tick'), github(34)], {}, session);
  f.mount();
  await flush();
  assert.equal(session.values.size, 0);
  f.send('pagehide');
  f.advance(10 * minute);
  const leave = createRepositoryStars('yuxino/mimi').subscribe(() => {});
  await flush();
  leave();
  const tick = createRepositoryStars('yuxino/tick');
  const close = tick.subscribe(() => {});
  await flush();
  assert.equal(tick.getSnapshot().count, 4);
  close();
  f.advance(29 * minute);
  f.send('pageshow');
  await flush();
  assert.equal(f.calls.length, 3);
  assert.equal(f.count(), null);
  f.advance(minute);
  f.send('focus');
  await flush();
  assert.equal(f.count(), 34);
});

test('a badge cooldown cannot delay primary recovery on a different page', async t => {
  const session = tab();
  const limited = seconds => new Response(null, { status: 429, headers: { 'Retry-After': String(seconds) } });
  const f = fixture(t, [limited(60), limited(1800), github(9)], { shields: true }, session);
  f.mount();
  await flush();
  assert.equal(session.values.size, 2);
  f.send('pagehide');
  f.advance(minute);
  const next = createRepositoryStars('yuxino/Mimi', { shields: true });
  const close = next.subscribe(() => {});
  await flush();
  assert.equal(next.getSnapshot().count, 9);
  assert.deepEqual([...session.values], [['repository-stars:retry:yuxino/mimi:shields', String(initial + 30 * minute)]]);
  close();
});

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
  finish(github(2));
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
  const f = fixture(t, [new Response(null, { status: 403, headers: { 'Retry-After': '1800' } }), github(6)], {}, session);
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
