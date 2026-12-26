#!/usr/bin/env node
// Copies checked-in UI sources, never installs or imports a consumer package.
import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';

const here = fileURLToPath(import.meta.url);
const sourceDir = resolve(dirname(here), '../product-ui');
const initial = JSON.parse(readFileSync(join(sourceDir, 'baseline.json'), 'utf8'));
const publicSites = new Set([...Object.keys(initial), 'viva-web', 'tick-web', 'vido-web', 'pyfl-web']);
const releaseSites = new Set(['mimi-web', 'kiri-web', 'fuwa-web', 'force-web']);
const iconSites = new Set([...publicSites, 'osu-web']);
const lockName = 'product-ui.lock.json';
const headKey = 'index.html#first-paint';
const normalize = text => text.replaceAll('\r\n', '\n');
const read = file => normalize(readFileSync(file, 'utf8'));
const digest = text => createHash('sha256').update(text).digest('hex');

// The app, workspace and dashboard share Koma's shell. Scope its layout tokens
// without changing inheritance on unrelated pages or the site's accent color.
function komaFamily(css) {
  const scope = '.app-shell.companion-ui.workspace-ui';
  const scoped = css.replaceAll(':root {', scope + ' {');
  return scoped.replace(scope + ' {', scope + ' {\n  --stroke-color: #f6ba94;') +
    '\nhtml[data-theme="dark"] ' + scope + ' {\n' +
    '  --paper-bg: #161817;\n  --ink: #f2f3ef;\n  --body-copy: #bec3bc;\n  --hairline: #343835;\n}\n';
}

export function sourcesFor(site) {
  if (!Object.hasOwn(initial, site)) throw Error('Unknown website: ' + site);
  const koma = site === 'koma';
  const src = koma ? 'src/client/shared/' : 'src/';
  const paths = {
    'family.css': koma ? 'src/client/styles/family.css' : 'src/family.css',
    'appearance.js': (site === 'kiri-web' ? 'site-public/' : 'public/') + 'appearance.js',
    'appearance.css': src + 'appearance.css',
    'RepositoryLink.ts': src + 'RepositoryLink.ts',
    'repository-link.css': src + 'repository-link.css',
  };
  if (site !== 'force-web') {
    for (const name of ['LocalePostcard.tsx', 'postcard.css']) paths[name] = src + name;
  }
  if (['fuwa-web', 'kiri-web', 'koe-web', 'meow-web'].includes(site)) {
    for (const name of ['Player.tsx', 'playback.ts', 'Player.css', 'LICENSE', 'SOURCE.md'])
      paths['vido/' + name] = src + 'vido/' + name;
  }
  return paths;
}

function safeFile(root, name, optional = false) {
  const file = join(root, name);
  const stat = lstatSync(file, { throwIfNoEntry: false });
  if (!stat && optional) return null;
  if (!stat?.isFile() || realpathSync(file) !== file) throw Error('Expected regular file: ' + file);
  return read(file);
}

// Own only the space between the existing theme meta and blocking script.
// Validate both sides so an async refactor cannot silently reintroduce a flash.
function headFragment(html, cssPath) {
  const meta = '<meta name="theme-color" content="#fcfcfa" />';
  const script = '<script src="%BASE_URL%appearance.js"></script>';
  const sheet = '<link rel="stylesheet" href="/' + cssPath + '" />';
  const start = html.indexOf(meta) + meta.length;
  const end = html.indexOf(script);
  if (start < meta.length || end < start || end !== html.lastIndexOf(script) ||
      html.indexOf(sheet) < end || html.indexOf('</head>') < html.indexOf(sheet) ||
      /<link[^>]+rel="stylesheet"|<script\b/i.test(html.slice(0, start))) {
    throw Error('Expected theme-color, synchronous appearance.js and appearance.css first in <head>');
  }
  return { start, end, value: html.slice(start, end) };
}

export function planSite(directory, site, { iconsOnly = false, starsOnly = false, localeOnly = false, releaseOnly = false } = {}) {
  if ([iconsOnly, starsOnly, localeOnly, releaseOnly].filter(Boolean).length > 1) throw Error('Choose one component per selective sync.');
  if ((starsOnly || localeOnly) && !publicSites.has(site)) throw Error('Unsupported product consumer: ' + site);
  if (releaseOnly && !releaseSites.has(site)) throw Error('Unsupported release consumer: ' + site);
  const selective = iconsOnly || starsOnly || localeOnly || releaseOnly;
  if (!iconSites.has(site)) throw Error('Unknown website: ' + site);
  const paths = selective ? {} : sourcesFor(site);
  const root = realpathSync(directory);
  if (JSON.parse(safeFile(root, 'package.json')).name !== site) throw Error('Package mismatch: ' + root);
  const lock = safeFile(root, lockName, true);
  const old = lock === null ? initial[site] ?? { files: {} } : JSON.parse(lock);
  if (lock !== null && (old.schema !== 1 || old.site !== site ||
      !old.files || typeof old.files !== 'object' || Array.isArray(old.files)))
    throw Error('Unsupported lock: ' + join(root, lockName));

  const changes = [];
  const files = selective ? { ...old.files } : {};
  function queue(name, before, after, key = name) {
    const current = before === null ? undefined : digest(before);
    files[key] = digest(after);
    if (current === files[key]) return false;
    if (current !== old.files[key]) throw Error(site + ': local edits in ' + key + '. Review before syncing.');
    return true;
  }
  for (const [name, path] of Object.entries(paths)) {
    const source = read(join(sourceDir, name));
    const expected = site === 'koma' && name === 'family.css' ? komaFamily(source) : source;
    const before = safeFile(root, path);
    if (queue(path, before, expected)) changes.push({ root, path, before, after: expected });
  }

  if (!selective) {
    const html = safeFile(root, 'index.html');
    const head = headFragment(html, paths['appearance.css']);
    const expectedHead = '\n' + read(join(sourceDir, 'first-paint.html')).trimEnd() + '\n    ';
    if (queue(headKey, head.value, expectedHead)) {
      const after = html.slice(0, head.start) + expectedHead + html.slice(head.end);
      changes.push({ root, path: 'index.html', before: html, after });
    }
  }
  // A selective sync must never update an unrelated component. Ordinary syncs
  // maintain optional components only after the consumer has opted in.
  function optional(name, path, selected) {
    if (!selected && (selective || !Object.hasOwn(old.files, path))) return;
    const before = safeFile(root, path, true);
    const after = read(join(sourceDir, name));
    if (queue(path, before, after)) changes.push({ root, path, before, after });
  }
  optional('product-icon.css', site === 'koma' ? 'src/client/styles/product-icon.css' : 'src/product-icon.css', iconsOnly);
  if (releaseSites.has(site)) optional('repositoryRelease.ts', 'src/repositoryRelease.ts', releaseOnly);
  if (publicSites.has(site)) {
    const src = site === 'koma' ? 'src/client/shared/' : 'src/';
    // Both sites already own a different repositoryStars.ts. Never overwrite it.
    const data = ['kiri-web', 'force-web'].includes(site) ? 'productStars.ts' : 'repositoryStars.ts';
    optional('repositoryStars.ts', src + data, starsOnly);
    // Full UI consumers already receive these two files via sourcesFor.
    if (starsOnly) {
      for (const name of ['RepositoryLink.ts', 'repository-link.css']) optional(name, src + name, true);
    }
    const localePair = ['localeArrival.ts', 'locale-arrival.css'];
    if (localeOnly || (!selective && localePair.some(name => Object.hasOwn(old.files, src + name)))) {
      for (const name of localePair) optional(name, src + name, true);
    }
  }
  // Optional bundles may be adopted in any order. Object order and lock-file
  // whitespace are irrelevant, but each source digest above is still exact.
  const manifest = { schema: 1, site, files };
  if (lock === null || !isDeepStrictEqual(old, manifest)) {
    changes.push({ root, path: lockName, before: lock, after: JSON.stringify(manifest, null, 2) + '\n' });
  }
  return { site, changes };
}

export function synchronize(plans) {
  // Preflight every site before the first write. Never follow a replaced
  // symlink or silently overwrite a concurrent change.
  const edits = plans.flatMap(plan => plan.changes);
  for (const { root, path, before } of edits) {
    const parent = dirname(join(root, path));
    if (realpathSync(parent) !== parent) throw Error('Expected regular directory: ' + parent);
    if (safeFile(root, path, before === null) !== before) throw Error('Changed while planning: ' + path);
  }
  for (const { root, path, after } of edits) {
    const file = join(root, path);
    const temporary = file + '.' + randomUUID() + '.tmp';
    writeFileSync(temporary, after, { flag: 'wx' });
    try { renameSync(temporary, file); }
    catch (error) { unlinkSync(temporary); throw error; }
  }
}

function main(args) {
  const usage = 'node scripts/sync-product-ui.mjs [--root DIR] [--only PACKAGE] [--icons-only | --stars-only | --locale-only | --release-only] [--check | --write]';
  if (args.includes('--help')) return console.log(usage);
  let root = resolve(sourceDir, '../..');
  let mode = 'preview';
  let iconsOnly = false;
  let starsOnly = false;
  let localeOnly = false;
  let releaseOnly = false;
  const only = new Set();
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--root' && args[i + 1]) root = resolve(args[++i]);
    else if (arg === '--only' && args[i + 1]) only.add(args[++i]);
    else if (arg === '--icons-only') iconsOnly = true;
    else if (arg === '--stars-only') starsOnly = true;
    else if (arg === '--locale-only') localeOnly = true;
    else if (arg === '--release-only') releaseOnly = true;
    else if (mode === 'preview' && ['--check', '--write'].includes(arg)) mode = arg;
    else throw Error(usage);
  }
  if (starsOnly && !only.size) throw Error('--stars-only requires explicit --only PACKAGE');
  if (localeOnly && !only.size) throw Error('--locale-only requires explicit --only PACKAGE');
  if (releaseOnly && !only.size) throw Error('--release-only requires explicit --only PACKAGE');
  if (iconsOnly && !only.size) throw Error('--icons-only requires explicit --only PACKAGE');
  const sites = only.size ? [...only] : Object.keys(initial);
  const plans = sites.map(site => planSite(join(root, site), site, { iconsOnly, starsOnly, localeOnly, releaseOnly }));
  for (const { site, changes } of plans) {
    console.log(site + ': ' + (changes.length ? changes.map(c => c.path).join(', ') : 'current'));
  }
  if (mode === '--write') synchronize(plans);
  if (mode === '--check' && plans.some(plan => plan.changes.length)) process.exitCode = 1;
}

if (process.argv[1] && resolve(process.argv[1]) === here) {
  try { main(process.argv.slice(2)); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
