import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import ts from 'typescript';
import * as playback from '../product-ui/vido/playback.ts';

// Exercise the shared TSX without requiring a consumer app or a DOM package.
// Record the returned elements, run the media effects, then replay state updates.
const source = readFileSync(new URL('../product-ui/vido/Player.tsx', import.meta.url), 'utf8');
const { outputText } = ts.transpileModule(source, {
  compilerOptions: {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.CommonJS,
    jsx: ts.JsxEmit.React,
    jsxFactory: 'element',
  },
});

function player() {
  const doc = Object.assign(new EventTarget(), { body: {}, activeElement: null });
  const focusable = () => ({ isConnected: true, focus() { doc.activeElement = this; } });
  const video = Object.assign(new EventTarget(), focusable(), {
    paused: true, NETWORK_NO_SOURCE: 3, networkState: 0, readyState: 0,
    HAVE_FUTURE_DATA: 3, currentTime: 0, querySelector: () => null,
  });
  let button = focusable();
  const attributes = new Set();
  const shell = Object.assign(new EventTarget(), {
    isConnected: true, ownerDocument: doc,
    setAttribute: key => attributes.add(key),
    removeAttribute: key => attributes.delete(key),
    closest: () => null, querySelector: selector => selector === 'video' ? video : button,
  });
  const states = [], effects = [];
  let index = 0, timeout;
  const hooks = {
    useRef: () => ({ current: shell }),
    useState(initial) {
      const i = index++;
      if (!(i in states)) states[i] = initial;
      return [states[i], next => { states[i] = next; }];
    },
    useEffect(fn, deps) {
      const i = index++;
      if (deps.some((value, j) => value !== effects[i]?.deps[j])) {
        effects[i]?.cleanup?.();
        effects[i] = { deps, cleanup: fn() };
      }
    },
  };
  const load = name => ({ react: hooks, './playback': playback, './Player.css': {} })[name];
  const element = (type, props, ...children) => ({ type, props, children });
  const module = {};
  const later = (fn, ms) => { timeout = { fn, ms }; };
  new Function('exports', 'require', 'element', 'setTimeout', outputText)(module, load, element, later);
  const props = {
    videoRef: { current: video }, duration: 20, src: 'demo.mp4',
    extraControls: element('button', { 'data-vido-control': 'zoom' }),
    labels: { fullscreen: 'Fullscreen', exitFullscreen: 'Exit fullscreen' },
  };
  function render() {
    index = 0;
    const tree = module.default(props);
    const controls = {};
    function visit(node) {
      const key = node?.props?.['data-vido-control'];
      if (key) controls[key] = node.props;
      node?.children?.forEach(visit);
    }
    visit(tree);
    return controls;
  }
  render();
  render().fullscreen.onClick();
  render();
  assert.equal(attributes.has('data-vido-large'), true);
  return {
    render, video, doc, attributes,
    recover(state) {
      video.paused = false;
      if (state === 'slow') {
        video.dispatchEvent(new Event('waiting'));
        render();
        assert.equal(timeout.ms, 8000);
        timeout.fn();
      } else video.dispatchEvent(new Event('error'));
      button.isConnected = false;
      button = focusable();
      doc.activeElement = doc.body;
      const controls = render();
      assert.equal(doc.activeElement, button);
      return controls;
    },
  };
}

for (const reason of ['slow', 'failed']) {
  for (const exit of ['button', 'keyboard']) {
    test(`Vido can exit page fullscreen via ${exit} while ${reason}`, () => {
      const fixture = player();
      const controls = fixture.recover(reason);
      assert.ok(controls.retry);
      assert.equal(controls.fullscreen['aria-label'], 'Exit fullscreen');
      if (exit === 'button') controls.fullscreen.onClick();
      else {
        const key = { key: 'f', target: { tagName: 'BUTTON' }, nativeEvent: {}, preventDefault() {} };
        controls.player.onKeyDown({ ...key, repeat: true });
        assert.equal(fixture.attributes.has('data-vido-large'), true);
        controls.player.onKeyDown(key);
      }
      assert.equal(fixture.attributes.has('data-vido-large'), false);
      assert.equal(fixture.doc.activeElement, fixture.video);
      const inline = fixture.render();
      assert.ok(inline.retry);
      assert.equal(inline.fullscreen, undefined);
    });
  }
}

test('clip-specific controls precede fullscreen and never cover recovery actions', () => {
  const fixture = player();
  const controls = Object.keys(fixture.render());
  assert.deepEqual(controls.slice(-2), ['zoom', 'fullscreen']);
  assert.equal(fixture.recover('failed').zoom, undefined);
});
