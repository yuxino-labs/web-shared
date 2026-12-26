import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';

const source = readFileSync('product-ui/LocalePostcard.tsx', 'utf8');
const { outputText } = ts.transpileModule(source, {
  fileName: 'LocalePostcard.tsx',
  compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
});
const localRequire = createRequire(import.meta.url);
const components = {};
runInNewContext(outputText, {
  exports: components,
  require: id => id === './postcard.css' ? {} : localRequire(id),
});

const render = (current, staticAlternative) => renderToStaticMarkup(createElement(
  components.LocalePostcard, { current, panel: 'menu', staticAlternative },
  createElement('a', { lang: current }, current),
));
const stop = tag => render(tag).split(/<g class="station" data-place="[^"]+">/)[1]?.split('</g><path fill="var(--near)"')[0];

test('the 19 language choices have distinct geometry, even without their colors and labels', () => {
  const tags = 'zh-CN zh-TW en ja de ko fr th ru es pt-BR it vi id tr pl nl uk ar'.split(' ');
  const shapes = new Map();
  for (const tag of tags) {
    const drawing = stop(tag);
    assert.ok(drawing, tag);
    const geometry = [...drawing.matchAll(/ d="([^"]+)"/g)].map(m => m[1]).join(' ');
    assert.ok(geometry.length > 50, tag + ' needs a real illustration');
    assert.ok(!shapes.has(geometry), tag + ' repeats ' + shapes.get(geometry));
    shapes.set(geometry, tag);
  }
});

test('the SSR selection and alternate language tags lead to the same stop', () => {
  for (const group of [['zh-CN', 'zh-Hans', 'zh'], ['zh-TW', 'zh-Hant', 'zh-Hant-TW', 'zh-HK'], ['pt-BR', 'pt'], ['en', 'en-US']]) {
    for (const tag of group) assert.equal(stop(tag), stop(group[0]));
  }
  for (const [current, alt] of [['en', 'zh'], ['zh', 'en']]) {
    assert.match(render(current, alt), new RegExp('data-place="' + current + '".*class="station alternate" data-place="' + alt + '"'));
    assert.doesNotMatch(render(current), /station alternate/);
  }
});
