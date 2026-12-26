import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import { readFileSync } from 'node:fs';
import { createRepositoryStars, starRepositories } from '../product-ui/repositoryStars.ts';
import { RepositoryLink, RepositoryStarLink } from '../product-ui/RepositoryLink.ts';
import { sourcesFor } from '../scripts/sync-product-ui.mjs';

test('every product ships both the repository markup and its stylesheet', () => {
  for (const site of ['force-web', 'mimi-web', 'kiri-web', 'meow-web', 'fuwa-web', 'koe-web', 'koma']) {
    for (const file of ['RepositoryLink.ts', 'repository-link.css']) {
      assert.equal(sourcesFor(site)[file], (site === 'koma' ? 'src/client/shared/' : 'src/') + file);
    }
  }
});

test('one accessible repository target keeps the two inline icons and the exact count in SSR', () => {
  for (const count of ['0', '1', '1,262', '١٬٢٦٢']) {
    const href = 'https://github.com/yuxino/Mimi';
    const label = 'Mimi · GitHub · ' + count;
    const html = renderToStaticMarkup(createElement(RepositoryLink, { href, label, count, title: label }));
    assert.equal(html.match(/<a /g)?.length, 1);
    assert.equal(html.match(/<svg /g)?.length, 2);
    assert.ok(html.includes('href="' + href + '" target="_blank" rel="noopener noreferrer"'));
    assert.ok(html.includes('aria-label="' + label + '"'));
    assert.ok(html.includes('data-star-count="">' + count + '</span>'));
    assert.ok(html.includes('dir="ltr"'));
    assert.doesNotMatch(html, /data-meow-event|<img/);
  }
});

test('an unavailable count shows an accessible GitHub link without a stale number or star glyph', () => {
  for (const count of [null, undefined, '']) {
    const href = 'https://github.com/yuxino/Mimi';
    const label = 'Source on GitHub';
    const html = renderToStaticMarkup(createElement(RepositoryLink, {
      href, label, count, title: label, eventName: 'github-header',
    }));
    assert.equal(html.match(/<a /g)?.length, 1);
    assert.equal(html.match(/<svg /g)?.length, 1);
    assert.ok(html.includes('href="' + href + '"'));
    assert.ok(html.includes('aria-label="' + label + '"'));
    assert.ok(html.includes('data-meow-event="github-header"'));
    assert.ok(html.includes('>GitHub</span>'));
    assert.doesNotMatch(html, /star-count|<img/);
  }
});

test('all live headers render the same stable two-icon placeholder and keep the real direct link', () => {
  for (const repo of Object.values(starRepositories)) {
    const source = createRepositoryStars(repo, {
      snapshot: { repository: repo, count: 12345, checkedAt: new Date().toISOString() },
    });
    const html = renderToStaticMarkup(createElement(RepositoryStarLink, {
      source, language: 'ar-EG', label: 'مشروع مفتوح المصدر على GitHub', eventName: 'repository',
    }));
    assert.equal(html.match(/<svg /g)?.length, 2);
    assert.equal(html.match(/<a /g)?.length, 1);
    assert.ok(html.includes('href="https://github.com/' + repo + '"'));
    assert.ok(html.includes('data-meow-event="repository"'));
    assert.match(html, /data-product-stars="unknown"/);
    assert.match(html, /data-star-count="">—<\/span>/);
    assert.match(html, /dir="ltr"/);
    assert.match(html, /aria-label="مشروع مفتوح المصدر على GitHub"/);
    assert.doesNotMatch(html, /class="star-count"|repository-name|>GitHub<|12345|<img/);
  }
});

test('live styles reserve one line of icons plus six digit slots and a real touch target', () => {
  const css = readFileSync('product-ui/repository-link.css', 'utf8');
  const live = css.slice(css.indexOf('header a.repository-link[data-product-stars][href]'));
  assert.match(live, /min-height: 44px/);
  assert.match(live, /width: max-content/);
  assert.match(live, /flex-wrap: nowrap/);
  assert.match(live, /white-space: nowrap/);
  assert.match(live, /unicode-bidi: isolate/);
  assert.match(live, /min-width: calc\(66px \+ 6ch\)/);
  assert.match(live, /@media \(max-width: 480px\)[^]*min-width: calc\(41px \+ 6ch\)/);
  assert.doesNotMatch(live, /display:\s*none|overflow:\s*hidden|visibility:\s*hidden/);
  assert.match(css, /:focus-visible/);
  assert.match(css, /@media \(forced-colors: active\)/);
  assert.match(css, /@media \(prefers-reduced-motion: no-preference\)/);
});
