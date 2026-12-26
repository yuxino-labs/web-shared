import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { confirmLocaleArrival, markLocaleChoice } from "../product-ui/localeArrival.ts";

class Node extends EventTarget {
  children = [];
  attributes = new Map();
  classList = { contains: name => name === this.className };
  setAttribute(name, value) { this.attributes.set(name, value); }
  getAttribute(name) { return this.attributes.get(name) ?? null; }
  append(child) { this.children.push(child); child.parent = this; }
  remove() { this.parent.children = this.parent.children.filter(item => item !== this); }
  cloneNode() {
    const node = new Node();
    node.className = this.className;
    node.attributes = new Map(this.attributes);
    return node;
  }
}

function page(t, store = new Map(), path = "/en/", navigation = "navigate") {
  const timers = new Map(), frames = new Map();
  const window = new EventTarget();
  Object.assign(window, {
    location: new URL(path, "https://example.test/"),
    performance: { getEntriesByType: () => [{ type: navigation }] },
    sessionStorage: {
      getItem: key => store.get(key),
      setItem: (key, value) => store.set(key, value),
      removeItem: key => store.delete(key),
    },
    setTimeout(run, delay) { timers.set(run, delay); return run; },
    clearTimeout(run) { timers.delete(run); },
    requestAnimationFrame(run) { frames.set(run, 0); return run; },
    cancelAnimationFrame(run) { frames.delete(run); },
  });
  const document = Object.assign(new EventTarget(), {
    body: new Node(), hidden: false, readyState: "complete", createElement: () => new Node(),
  });
  globalThis.window = window;
  globalThis.document = document;
  const emit = (type, target = window) => target.dispatchEvent(new Event(type));
  t.after(() => {
    emit("pagehide");
    delete globalThis.window;
    delete globalThis.document;
  });
  return {
    window, document, store, emit, timers, frames,
    frame() { for (const run of [...frames.keys()]) { frames.delete(run); run(); } },
    get status() { return document.body.children[0]; },
  };
}

const click = { type: "click", button: 0 };
const toJapan = { current: "en", locale: "ja", href: "/ja/?q=private#private" };
const ja = () => ({ locale: "ja", label: "日本語" });
function scene(code) {
  const art = new Node();
  art.className = "railway-window";
  art.setAttribute("data-scene", code);
  return art;
}

test("SSR and ordinary visits create no UI and do not look up a menu", t => {
  confirmLocaleArrival(() => assert.fail());
  const here = page(t);
  confirmLocaleArrival(() => assert.fail());
  assert.equal(here.status, undefined);
});

test("only a manual same-origin change is eligible; never capture the URL's search or hash", t => {
  const p = page(t);
  for (const patch of [{ type: "pointerdown" }, { type: "focus" }, { button: 1 }, { metaKey: true },
    { ctrlKey: true }, { shiftKey: true }, { altKey: true }, { defaultPrevented: true },
    { target: { closest: () => ({ target: "_blank", hasAttribute: () => false }) } },
    { target: { closest: () => ({ hasAttribute: () => true }) } }]) {
    markLocaleChoice({ ...click, ...patch }, toJapan);
  }
  for (const href of ["https://other.test/ja/", "mailto:test@example.test", "http://["]) {
    markLocaleChoice(click, { ...toJapan, href });
  }
  markLocaleChoice(click, { ...toJapan, current: "ja" });
  assert.equal(p.store.size, 0);
  markLocaleChoice(click, toJapan);
  assert.equal(p.store.size, 1);
  assert.doesNotMatch([...p.store.values()][0], /private|[?#]/);
});

test("slow static pages hold for DOM and a visible frame, surviving blur; only one receipt", t => {
  const source = page(t);
  markLocaleChoice(click, toJapan);
  const p = page(t, source.store, "/ja/?lang=ja#different");
  p.document.hidden = true;
  p.document.readyState = "loading";
  const original = scene("ja");
  confirmLocaleArrival(() => ({ ...ja(), scene: original }));
  p.emit("readystatechange", p.document);
  assert.equal(p.status, undefined);
  assert.equal(p.store.size, 0);
  p.document.hidden = false;
  p.emit("visibilitychange", p.document);
  assert.equal(p.status.getAttribute("role"), "status");
  assert.equal(p.timers.size, 0);
  p.frame();
  p.emit("blur");
  assert.notEqual(p.status.children[0], original);
  assert.equal(p.status.children[0].getAttribute("aria-hidden"), "true");
  assert.equal(p.status.children[1].textContent, "日本語");
  assert.equal(p.document.body.children.length, 1);
  confirmLocaleArrival(() => assert.fail());
  assert.equal(p.timers.size, 1);
  const [[finish, ms]] = p.timers;
  assert.ok(ms >= 2000 && ms <= 4000);
  finish();
  assert.equal(p.status, undefined);
  assert.equal(p.timers.size, 0);
});

test("reload, history traversal, stale data, other routes and wrong languages never replay", t => {
  const s = page(t);
  for (const [path, type, adjust] of [
    ["/ja/", "reload"], ["/ja/", "back_forward"], ["/else/", "navigate"],
    ["/ja/", "navigate", () => "bad"],
    ["/ja/", "navigate", value => JSON.stringify({ ...JSON.parse(value), at: Date.now() - 120_000 })],
    ["/ja/", "navigate", value => JSON.stringify({ ...JSON.parse(value), at: Date.now() + 120_000 })],
    ["/ja/", "navigate", value => JSON.stringify({ ...JSON.parse(value), locale: "de" })],
  ]) {
    markLocaleChoice(click, toJapan);
    if (adjust) for (const [key, value] of s.store) s.store.set(key, adjust(value));
    const target = page(t, s.store, path, type);
    confirmLocaleArrival(ja);
    target.frame();
    assert.equal(target.status, undefined);
    assert.equal(s.store.size, 0);
  }
});

test("an in-page commit survives blocked storage and ignores superseded work or hover scenes", t => {
  const p = page(t);
  Object.defineProperty(p.window, "sessionStorage", { get() { throw new Error("storage denied"); } });
  markLocaleChoice(click, toJapan);
  confirmLocaleArrival(ja);
  assert.equal(p.status, undefined);
  markLocaleChoice(click, { current: "en", locale: "de" });
  markLocaleChoice({ type: "change" }, { current: "en", locale: "ja" });
  confirmLocaleArrival(() => ({ locale: "de", label: "Deutsch" }));
  assert.equal(p.status, undefined);
  confirmLocaleArrival(() => ({ ...ja(), scene: scene("en") }));
  p.frame();
  assert.equal(p.status.children.length, 1);
  assert.equal(p.status.children[0].textContent, "日本語");
  p.emit("pointerdown");
  assert.equal(p.status, undefined);
  assert.equal(p.timers.size, 0);
});

test("a new selection replaces the old one; Back cancels work before or after commit", t => {
  const p = page(t);
  markLocaleChoice(click, { current: "en", locale: "ja" });
  p.emit("popstate");
  confirmLocaleArrival(ja);
  assert.equal(p.status, undefined);
  for (const [locale, station] of [["zh-Hant", "tw"], ["pt-BR", "pt"]]) {
    markLocaleChoice(click, { current: "en", locale });
    confirmLocaleArrival(() => ({ locale, label: locale, scene: scene(station) }));
    p.frame();
    assert.equal(p.document.body.children.length, 1);
    assert.equal(p.status.children[0].getAttribute("data-scene"), station);
    assert.equal(p.timers.size, 1);
  }
  p.emit("pagehide");
  p.emit("pageshow");
  assert.equal(p.status, undefined);
  assert.equal(p.timers.size, 0);
});

test("plain labels use text and direction isolation; a hidden page cancels queued frames", t => {
  const p = page(t);
  const label = "<b>العربية</b>".repeat(15);
  for (const paint of [true, false]) {
    markLocaleChoice(click, { current: "en", locale: "ar" });
    confirmLocaleArrival(() => ({ locale: "ar", label }));
    if (paint) {
      p.frame();
      assert.equal(p.status.dir, "auto");
      assert.equal(p.status.children[0].lang, "ar");
      assert.equal(p.status.children[0].textContent, label);
    }
    p.document.hidden = true;
    p.emit("visibilitychange", p.document);
    assert.equal(p.frames.size + p.timers.size, 0);
    assert.equal(p.status, undefined);
    p.document.hidden = false;
  }
});

test("no external artwork, motion opt-in only and no input interception", () => {
  const css = readFileSync("product-ui/locale-arrival.css", "utf8");
  assert.doesNotMatch(css, /url\(|@import/);
  assert.match(css, /pointer-events: none/);
  assert.match(css, /safe-area-inset-bottom/);
  assert.doesNotMatch(css.split("@media (prefers-reduced-motion: no-preference)")[0], /animation:/);
});

test("manual changes still normalize all language segments without String.replaceAll", t => {
  const p = page(t);
  const previous = String.prototype.replaceAll;
  try {
    String.prototype.replaceAll = undefined;
    markLocaleChoice(click, { current: "zh_Hans_CN", locale: "ZH-hans-CN" });
    assert.equal(p.timers.size, 0);
    markLocaleChoice(click, { current: "en", locale: "zh_Hant_TW" });
    confirmLocaleArrival(() => ({ locale: "zh-Hant-TW", label: "繁體中文" }));
    p.frame();
  } finally {
    String.prototype.replaceAll = previous;
  }
  assert.equal(p.status.children[0].textContent, "繁體中文");
});
