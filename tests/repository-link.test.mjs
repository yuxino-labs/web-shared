import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import { RepositoryLink } from '../product-ui/RepositoryLink.ts';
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
