import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { starRepositories } from '../product-ui/repositoryStars.ts';
import { planSite, sourcesFor, synchronize } from '../scripts/sync-product-ui.mjs';

const read = file => readFileSync(file, 'utf8').replaceAll('\r\n', '\n');
const sha = value => createHash('sha256').update(value).digest('hex');
const sites = Object.keys(JSON.parse(read('product-ui/baseline.json')));
const firstPaint = read('product-ui/first-paint.html');
const firstScript = firstPaint.match(/<script>([\s\S]*?)<\/script>/)[1];
const script = read('product-ui/appearance.js');
const lock = 'product-ui.lock.json';

function fixture(t, packages) {
  const root = mkdtempSync(join(tmpdir(), 'web-shared-ui-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const site of packages) {
    const dir = join(root, site);
    const write = (path, value) => {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), value);
    };
    write('package.json', JSON.stringify({ name: site }));
    const paths = sourcesFor(site);
    const files = {};
    for (const [name, path] of Object.entries(paths)) {
      const data = read('product-ui/' + name);
      write(path, data);
      files[path] = sha(data);
    }
    const html = '<head>\n    <meta name="theme-color" content="#fcfcfa" />\n' +
      '    <script src="%BASE_URL%appearance.js"></script>\n' +
      '    <link rel="stylesheet" href="/' + paths['appearance.css'] + '" />\n</head>\n<main>Site content</main>\n';
    write('index.html', html);
    if (site === 'koma') {
      files['index.html#first-paint'] = sha('\n    ');
      write(lock, JSON.stringify({ schema: 1, site, files }));
    }
  }
  return root;
}
const cli = (root, ...args) => spawnSync(process.execPath,
  ['scripts/sync-product-ui.mjs', '--root', root, ...args], { encoding: 'utf8' });

test('product marks keep their artwork alpha on light and dark surfaces', () => {
  const css = read('product-ui/product-icon.css');
  assert.match(css, /background: transparent;/);
  assert.match(css, /border-radius: 0;/);
  assert.match(css, /box-shadow: none;/);
  assert.match(css, /border: 0;/);
  assert.doesNotMatch(css, /background(?:-color)?: (?!transparent;)|border-radius: (?!0;)/);
});

test('icons are opt-in and do not rewrite divergent language or media files', t => {
  const root = fixture(t, ['koe-web']);
  const folder = join(root, 'koe-web');
  const site = ['--only', 'koe-web'];
  const args = ['--icons-only', ...site];
  const icon = 'src/product-icon.css';
  assert.equal(cli(root, ...site, '--write').status, 0);
  assert.equal(existsSync(join(folder, icon)), false);
  assert.notEqual(cli(root, '--icons-only', '--write').status, 0);
  const before = JSON.parse(read(join(folder, lock)));
  const postcard = join(folder, 'src/postcard.css');
  const original = read(postcard);
  writeFileSync(postcard, '/* site work in progress */');
  assert.equal(cli(root, ...args, '--write').status, 0);
  assert.equal(read(postcard), '/* site work in progress */');
  assert.equal(read(join(folder, icon)), read('product-ui/product-icon.css'));
  before.files[icon] = sha(read('product-ui/product-icon.css'));
  assert.deepEqual(JSON.parse(read(join(folder, lock))), before);
  assert.equal(cli(root, ...args, '--check').status, 0);
  assert.notEqual(cli(root, ...site, '--write').status, 0);
  writeFileSync(postcard, original);
  assert.equal(cli(root, ...site, '--check').status, 0);
  writeFileSync(join(folder, icon), '/* keep my work */');
  assert.notEqual(cli(root, ...args, '--write').status, 0);
  assert.equal(read(join(folder, icon)), '/* keep my work */');
});

test('first icon-only sync preserves the initial baseline for a later full upgrade', t => {
  const root = fixture(t, ['force-web']);
  const folder = join(root, 'force-web');
  const site = ['--only', 'force-web'];
  const initial = JSON.parse(read('product-ui/baseline.json'))['force-web'].files;
  assert.equal(existsSync(join(folder, lock)), false);
  assert.equal(sha('\n    '), initial['index.html#first-paint']);
  const original = read(join(folder, 'index.html'));
  assert.equal(cli(root, ...site, '--icons-only', '--write').status, 0);
  assert.equal(read(join(folder, 'index.html')), original);
  assert.deepEqual(JSON.parse(read(join(folder, lock))).files, {
    ...initial,
    'src/product-icon.css': sha(read('product-ui/product-icon.css')),
  });
  assert.equal(cli(root, ...site, '--write').status, 0);
  assert.notEqual(read(join(folder, 'index.html')), original);
  assert.equal(cli(root, ...site, '--check').status, 0);
});

test('standalone icon sync checks the site name and protects pre-existing files', t => {
  const root = fixture(t, []);
  const folder = join(root, 'viva-web');
  const args = ['--only', 'viva-web', '--icons-only', '--write'];
  mkdirSync(join(folder, 'src'), { recursive: true });
  writeFileSync(join(folder, 'package.json'), '{"name":"other"}');
  assert.notEqual(cli(root, ...args).status, 0);
  writeFileSync(join(folder, 'package.json'), '{"name":"viva-web"}');
  const icon = join(folder, 'src/product-icon.css');
  writeFileSync(icon, '/* untracked */');
  assert.notEqual(cli(root, ...args).status, 0);
  assert.equal(read(icon), '/* untracked */');
  rmSync(icon);
  assert.equal(cli(root, ...args).status, 0);
  assert.equal(read(icon), read('product-ui/product-icon.css'));
  assert.deepEqual(Object.keys(JSON.parse(read(join(folder, lock))).files), ['src/product-icon.css']);
  assert.notEqual(cli(root, '--only', 'viva-web', '--write').status, 0);
  assert.equal(cli(root, '--only', 'viva-web', '--icons-only', '--check').status, 0);
});

test('Star sync requires a named site and never updates an icon or another consumer', t => {
  const root = fixture(t, ['mimi-web', 'force-web']);
  const site = ['--only', 'mimi-web'];
  const folder = join(root, 'mimi-web');
  const icon = join(folder, 'src/product-icon.css');
  const stars = join(folder, 'src/repositoryStars.ts');
  assert.equal(cli(root, ...site, '--write').status, 0);
  assert.equal(existsSync(stars), false);
  assert.notEqual(cli(root, '--stars-only', '--write').status, 0);
  // A registered site must still exist in this checkout.
  assert.notEqual(cli(root, '--only', 'osu-web', '--stars-only', '--write').status, 0);
  assert.match(cli(root, '--only', 'unknown-web', '--stars-only', '--write').stderr, /Unsupported product consumer/);
  assert.notEqual(cli(root, ...site, '--stars-only', '--icons-only', '--write').status, 0);
  assert.equal(cli(root, ...site, '--icons-only', '--write').status, 0);
  const before = JSON.parse(read(join(folder, lock)));
  const oldIcon = read(icon);
  writeFileSync(icon, '/* independent work */');
  assert.equal(cli(root, ...site, '--stars-only', '--write').status, 0);
  assert.equal(read(icon), '/* independent work */');
  assert.equal(read(stars), read('product-ui/repositoryStars.ts'));
  before.files['src/repositoryStars.ts'] = sha(read(stars));
  assert.deepEqual(JSON.parse(read(join(folder, lock))), before);
  assert.equal(cli(root, ...site, '--stars-only', '--check').status, 0);
  writeFileSync(icon, oldIcon);
  assert.equal(cli(root, ...site, '--check').status, 0);
  writeFileSync(stars, '// work in progress');
  assert.equal(cli(root, ...site, '--icons-only', '--check').status, 0);
  assert.notEqual(cli(root, ...site, '--stars-only', '--write').status, 0);
  assert.notEqual(cli(root, ...site, '--write').status, 0);
  assert.equal(read(stars), '// work in progress');
});

test('sites can opt in to the live Star bundle independently of the full UI', t => {
  const root = fixture(t, []);
  for (const site of ['tick-web', 'viva-web', 'pyfl-web']) {
    const folder = join(root, site);
    mkdirSync(join(folder, 'src'), { recursive: true });
    writeFileSync(join(folder, 'package.json'), JSON.stringify({ name: site }));
    const args = ['--only', site, '--stars-only'];
    const stars = join(folder, 'src/repositoryStars.ts');
    writeFileSync(stars, '// never overwrite this file');
    assert.notEqual(cli(root, ...args, '--write').status, 0);
    assert.equal(read(stars), '// never overwrite this file');
    rmSync(stars);
    assert.equal(cli(root, ...args, '--write').status, 0);
    assert.equal(cli(root, ...args, '--check').status, 0);
    assert.deepEqual(Object.keys(JSON.parse(read(join(folder, lock))).files), ['src/repositoryStars.ts', 'src/RepositoryLink.ts', 'src/repository-link.css']);
  }
});

test('seven pinned consumers can sync without packages, network, or a running server', t => {
  assert.equal(sites.length, 7);
  const root = fixture(t, sites);
  assert.equal(cli(root).status, 0);
  assert.equal(cli(root, '--check').status, 1);
  assert.equal(existsSync(join(root, 'force-web', lock)), false);
  const write = cli(root, '--write');
  assert.equal(write.status, 0, write.stderr);
  const check = cli(root, '--check');
  assert.equal(check.status, 0, check.stderr);
  for (const site of sites) {
    const dir = join(root, site);
    const paths = sourcesFor(site);
    const html = read(join(dir, 'index.html'));
    assert.match(html, /<main>Site content<\/main>/);
    assert.equal(html.split(firstPaint.trimEnd()).length, 2);
    assert.ok(html.indexOf(firstPaint) < html.indexOf('appearance.js'));
    const css = read(join(dir, paths['family.css']));
    assert.match(css, /--brand-size: 38px;/);
    assert.match(css, /@media \(max-width: 840px\)[\s\S]+?--brand-size: 34px;/);
    assert.match(css, /footer :is\(.+\) > img \{\s+width: 34px;\s+height: 34px;/);
    assert.equal(css.includes('.app-shell.companion-ui.workspace-ui'), site === 'koma');
    assert.equal(css.includes('--stroke-color: #f6ba94'), site === 'koma');
    assert.equal(paths['appearance.js'].startsWith('site-public/'), site === 'kiri-web');
    assert.equal('LocalePostcard.tsx' in paths, site !== 'force-web');
    assert.equal('vido/Player.tsx' in paths, ['fuwa-web', 'kiri-web', 'koe-web', 'meow-web'].includes(site));
    assert.deepEqual(planSite(dir, site).changes, []);
  }
});

test('Koe locks the complete Fuwa file set and keeps its own video content', t => {
  const paths = sourcesFor('koe-web');
  assert.deepEqual(paths, sourcesFor('fuwa-web'));
  const root = fixture(t, ['koe-web', 'fuwa-web']);
  const koe = join(root, 'koe-web');
  const film = join(koe, 'src/Recording.tsx');
  writeFileSync(film, 'export const language = "ja";');
  const write = cli(root, '--only', 'koe-web', '--write');
  assert.equal(write.status, 0, write.stderr);
  const manifest = JSON.parse(read(join(koe, lock)));
  assert.equal(manifest.site, 'koe-web');
  for (const path of Object.values(paths)) assert.equal(manifest.files[path], sha(read(join(koe, path))));
  assert.equal(manifest.files['index.html#first-paint'], sha('\n' + firstPaint.trimEnd() + '\n    '));
  assert.equal(read(film), 'export const language = "ja";');
  assert.equal(existsSync(join(root, 'fuwa-web', lock)), false);
  const playback = join(koe, 'src/vido/playback.ts');
  writeFileSync(playback, '// local work');
  assert.throws(() => planSite(koe, 'koe-web'), /local edits.+playback\.ts/);
  assert.equal(read(playback), '// local work');
});

test('a local edit aborts the whole batch before any site changes', t => {
  const root = fixture(t, sites);
  const file = join(root, 'koma/src/client/shared/postcard.css');
  writeFileSync(file, '/* my work */');
  const result = cli(root, '--write');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /local edits.+postcard.css/);
  assert.equal(existsSync(join(root, 'force-web', lock)), false);
  assert.equal(read(file), '/* my work */');
  assert.equal(cli(root, '--only', 'force-web', '--write').status, 0);
  assert.equal(cli(root, '--only', 'force-web', '--check').status, 0);
  assert.equal(cli(root, '--only', 'unrelated', '--write').status, 1);
});

test('preserves unrelated HTML and rejects a changed startup sequence', t => {
  const root = fixture(t, ['force-web']);
  const dir = join(root, 'force-web');
  synchronize([planSite(dir, 'force-web')]);
  const html = join(dir, 'index.html');
  writeFileSync(html, read(html).replace('Site content', 'Independent local text'));
  assert.deepEqual(planSite(dir, 'force-web').changes, []);
  writeFileSync(html, read(html).replace('<script src=', '<script async src='));
  assert.throws(() => planSite(dir, 'force-web'), /synchronous/);
});

test('refuses replaced files, including symlinks, between review and writing', t => {
  const dir = join(fixture(t, ['force-web']), 'force-web');
  const plans = [planSite(dir, 'force-web')];
  const html = join(dir, 'index.html');
  writeFileSync(html, 'Uncommitted local page');
  assert.throws(() => synchronize(plans), /Changed while planning/);
  assert.equal(read(html), 'Uncommitted local page');
  if (process.platform !== 'win32') {
    rmSync(html);
    symlinkSync(join(dir, 'package.json'), html);
    assert.throws(() => synchronize(plans), /regular file/);
  }
});

test('first paint and hydrated theme agree for saved choices, OS changes and blocked storage', () => {
  class Target { closest(name) { return name === '.theme-toggle' ? this : null; } }
  for (const saved of ['dark', 'light', null, 'invalid', 'blocked']) {
    for (const dark of [false, true]) {
      const handlers = {};
      const on = (event, fn) => { handlers[event] = fn; };
      const meta = {};
      const root = { dataset: {} };
      let preference = saved;
      const system = { matches: dark, addEventListener: on };
      const context = {
        document: { documentElement: root, querySelector: () => meta, addEventListener: on },
        Element: Target, matchMedia: () => system, addEventListener: on,
        localStorage: {
          getItem() { if (saved === 'blocked') throw Error('blocked'); return preference; },
          setItem(key, value) { if (saved === 'blocked') throw Error('blocked'); preference = value; },
        },
      };
      const choice = saved === 'dark' || (saved !== 'light' && dark);
      function expectTheme(night) {
        assert.equal(root.dataset.theme, night ? 'dark' : 'light');
        assert.equal(meta.content, night ? '#161817' : '#fcfcfa');
      }
      runInNewContext(firstScript, context);
      expectTheme(choice);
      runInNewContext(script, context);
      expectTheme(choice);
      handlers.click({ target: new Target() });
      expectTheme(!choice);
      system.matches = choice;
      handlers.change();
      expectTheme(!choice);
      handlers.storage({ key: 'appearance', newValue: null });
      expectTheme(choice);
    }
  }
});

test('all named public sites receive identical Stars and an independent optional locale pair', t => {
  const root = fixture(t, sites);
  const targets = Object.keys(starRepositories);
  assert.deepEqual(targets.slice().sort(), [...sites, 'viva-web', 'tick-web', 'pyfl-web', 'vido-web', 'osu-web'].sort());
  const folders = targets.map(site => {
    const folder = join(root, site);
    const src = site === 'koma' ? 'src/client/shared/' : 'src/';
    if (!sites.includes(site)) {
      mkdirSync(join(folder, src), { recursive: true });
      writeFileSync(join(folder, 'package.json'), JSON.stringify({ name: site }));
    }
    const separate = ['kiri-web', 'force-web'].includes(site);
    if (separate) writeFileSync(join(folder, src, 'repositoryStars.ts'), '// site-owned');
    return { folder, src, separate, site };
  });
  const args = targets.flatMap(name => ['--only', name]);
  const run = (...opts) => cli(root, ...args, ...opts);
  assert.notEqual(cli(root, '--locale-only', '--write').status, 0);
  assert.notEqual(run('--stars-only', '--locale-only', '--write').status, 0);
  assert.notEqual(run('--stars-only', '--check').status, 0);
  assert.equal(run('--stars-only', '--write').status, 0);
  assert.equal(run('--stars-only', '--check').status, 0);
  for (const { folder, src, separate } of folders) {
    assert.equal(existsSync(join(folder, src, 'localeArrival.ts')), false);
    const data = separate ? 'productStars.ts' : 'repositoryStars.ts';
    if (separate) assert.equal(read(join(folder, src, 'repositoryStars.ts')), '// site-owned');
    for (const file of ['RepositoryLink.ts', 'repository-link.css', data]) {
      const expected = read('product-ui/' + (file === data ? 'repositoryStars.ts' : file));
      assert.equal(read(join(folder, src, file)), expected);
      assert.equal(JSON.parse(read(join(folder, lock))).files[src + file], sha(expected));
    }
  }
  assert.notEqual(run('--locale-only', '--check').status, 0);
  assert.equal(run('--locale-only', '--write').status, 0);
  assert.equal(run('--locale-only', '--check').status, 0);
  assert.equal(run('--stars-only', '--check').status, 0);
  for (const { folder, src } of folders) {
    for (const file of ['localeArrival.ts', 'locale-arrival.css']) {
      const expected = read('product-ui/' + file);
      assert.equal(read(join(folder, src, file)), expected);
      assert.equal(JSON.parse(read(join(folder, lock))).files[src + file], sha(expected));
    }
  }
  // A full upgrade retains opt-ins and either selective check ignores the other bundle.
  const first = folders.find(item => item.site === 'mimi-web');
  const full = ['--only', first.site];
  assert.equal(cli(root, ...full, '--write').status, 0);
  assert.equal(run('--locale-only', '--check').status, 0);
  const changed = join(first.folder, first.src, 'repository-link.css');
  const css = read(changed);
  writeFileSync(changed, '/* brand edit */');
  assert.notEqual(run('--stars-only', '--write').status, 0);
  assert.equal(read(changed), '/* brand edit */');
  assert.equal(run('--locale-only', '--check').status, 0);
  writeFileSync(changed, css);
  writeFileSync(join(first.folder, first.src, 'locale-arrival.css'), '/* edit */');
  assert.notEqual(run('--locale-only', '--check').status, 0);
  assert.notEqual(cli(root, ...full, '--write').status, 0);
  assert.equal(run('--stars-only', '--check').status, 0);
});

test('one conflicting locale file or invalid consumer lock aborts the entire batch', t => {
  const root = fixture(t, ['kiri-web', 'force-web']);
  const args = ['--only', 'kiri-web', '--only', 'force-web', '--locale-only', '--write'];
  const conflict = join(root, 'force-web', 'src', 'localeArrival.ts');
  writeFileSync(conflict, '// owned');
  assert.notEqual(cli(root, ...args).status, 0);
  assert.equal(read(conflict), '// owned');
  assert.equal(existsSync(join(root, 'kiri-web', 'src', 'localeArrival.ts')), false);
  rmSync(conflict);
  writeFileSync(join(root, 'force-web', lock), '{"schema":2,"site":"force-web","files":{}}');
  assert.notEqual(cli(root, ...args).status, 0);
  assert.equal(existsSync(join(root, 'kiri-web', 'src', 'locale-arrival.css')), false);
});

test('release sync is explicit, limited to four sites, and owns only its corresponding lock entry', t => {
  const names = ['mimi-web', 'kiri-web', 'fuwa-web', 'force-web'];
  const root = fixture(t, [...names, 'koe-web']);
  const path = 'src/repositoryRelease.ts';
  const batch = names.flatMap(name => ['--only', name]);
  const run = (...args) => cli(root, ...batch, '--release-only', ...args);
  assert.notEqual(cli(root, '--release-only', '--write').status, 0);
  assert.notEqual(cli(root, '--only', 'koe-web', '--release-only', '--write').status, 0);
  for (const mode of ['--icons-only', '--stars-only', '--locale-only']) {
    assert.notEqual(run(mode, '--write').status, 0);
  }
  assert.equal(cli(root, ...batch, '--write').status, 0);
  for (const mode of ['--stars-only', '--locale-only']) assert.equal(cli(root, ...batch, mode, '--write').status, 0);
  const before = names.map(site => JSON.parse(read(join(root, site, lock))));
  assert.notEqual(run('--check').status, 0);
  for (const site of names) assert.equal(existsSync(join(root, site, path)), false);
  const conflict = join(root, 'force-web', path);
  writeFileSync(conflict, '// owned');
  assert.notEqual(run('--write').status, 0);
  assert.equal(read(conflict), '// owned');
  assert.equal(existsSync(join(root, 'mimi-web', path)), false);
  rmSync(conflict);
  assert.equal(run('--write').status, 0);
  const source = read('product-ui/repositoryRelease.ts');
  for (const [index, site] of names.entries()) {
    assert.equal(read(join(root, site, path)), source);
    before[index].files[path] = sha(source);
    assert.deepEqual(JSON.parse(read(join(root, site, lock))), before[index]);
  }
  assert.equal(run('--check').status, 0);
  assert.equal(cli(root, ...batch, '--check').status, 0);
  writeFileSync(conflict, '// local work');
  assert.notEqual(run('--write').status, 0);
  assert.notEqual(cli(root, ...batch, '--check').status, 0);
  assert.equal(read(conflict), '// local work');
  for (const mode of ['--stars-only', '--locale-only']) assert.equal(cli(root, ...batch, mode, '--check').status, 0);
});

test('changing lock whitespace or key order is harmless, reformatting a tracked file is not', t => {
  const root = fixture(t, ['force-web']);
  const dir = join(root, 'force-web');
  const args = ['--only', 'force-web'];
  for (const mode of [[], ['--release-only'], ['--locale-only'], ['--stars-only']]) {
    assert.equal(cli(root, ...args, ...mode, '--write').status, 0);
  }
  const path = join(dir, lock);
  const manifest = JSON.parse(read(path));
  const reversed = JSON.stringify({ ...manifest, files: Object.fromEntries(Object.entries(manifest.files).reverse()) });
  writeFileSync(path, reversed);
  for (const mode of [[], ['--release-only'], ['--locale-only'], ['--stars-only']]) {
    assert.equal(cli(root, ...args, ...mode, '--check').status, 0);
  }
  assert.equal(cli(root, ...args, '--write').status, 0);
  assert.equal(read(path), reversed);
  const managed = join(dir, 'src/repositoryRelease.ts');
  writeFileSync(managed, read(managed).replace('  const ', '    const '));
  assert.notEqual(cli(root, ...args, '--release-only', '--write').status, 0);
  assert.equal(read(path), reversed);
  writeFileSync(path, JSON.stringify({ ...manifest, files: [] }));
  assert.notEqual(cli(root, ...args, '--locale-only', '--write').status, 0);
});
