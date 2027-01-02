import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../scripts/adopt-region-language.mjs', import.meta.url));
const policy = readFileSync(new URL('../src/region-language.ts', import.meta.url), 'utf8');
const ref = 'a'.repeat(40);
const pin = 'https://codeload.github.com/yuxino-labs/web-shared/tar.gz/' + ref;
const pkg = { scripts: { build: 'example' }, packageManager: 'pnpm@12.31.0' };
const src = 'src/region-language.ts';
const lib = 'lib/region-language.ts';
const forward = "export { startRegionLanguage } from 'web-shared/region-language';\n";
const routed = `import { languageFromPath } from './locales';
export function startRegionLanguage(callback) { callback(languageFromPath(location.pathname)); }`;

function fixture(t, inputs) {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'web-shared-adopt-')));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const files = {
    'package.json': JSON.stringify(pkg),
    'pnpm-lock.yaml': "lockfileVersion: '9.0'\n",
    'pnpm-workspace.yaml': 'allowBuilds:\n  esbuild: true\n',
    ...inputs,
  };
  for (const [path, data] of Object.entries(files)) {
    mkdirSync(dirname(join(cwd, path)), { recursive: true });
    writeFileSync(join(cwd, path), data);
  }
  return cwd;
}

// Deny all child processes. Deny even same-byte writes on failures and reruns.
function run(cwd, { write = false, mock = false, env = {} } = {}) {
  const args = ['--permission', '--allow-fs-read=*'];
  if (write) args.push('--allow-fs-write=' + cwd);
  if (mock) {
    // The pnpm fixture already contains a package. Record commands without installing or pushing.
    const preload = `
      import cp from 'node:child_process';
      import { syncBuiltinESMExports } from 'node:module';
      cp.execFileSync = (cmd, args) => { console.log(cmd, ...args); return ''; };
      syncBuiltinESMExports();
    `;
    args.push('--import', 'data:text/javascript,' + encodeURIComponent(preload));
  }
  return spawnSync(process.execPath, [...args, cli], {
    cwd, encoding: 'utf8',
    env: { PATH: '', SHARED_LANGUAGE_REF: ref, SHARED_LANGUAGE_BRANCH: 'chore/shared-language-test', ...env },
  });
}

for (const [name, custom] of [
  ['Kiri route policy', routed],
  ['Fuwa helpers', forward + 'export const LANGUAGE_STORAGE_KEY = "site";'],
  ['Mimi helpers', forward + 'export function listenLanguageLinks() {}'],
  ['additional named export', forward + 'export { extra } from "./local";'],
  ['custom code after a line comment', forward + '// route\u2028useLocalRoutes();'],
  ['changed local policy', policy.replace('1500', '3000')],
  ['unrelated side effect', 'loadLocalPolicy();\n' + forward],
  ['different source', forward.replace('web-shared', 'local')],
]) {
  for (const [first, second] of [[src, lib], [lib, src]]) {
    test('rejects ' + name + ' at ' + second + ' before any write', t => {
      const cwd = fixture(t, { [first]: policy, [second]: custom });
      const result = run(cwd);
      assert.equal(result.status, 1);
      assert.ok(result.stderr.includes('Error: Unrecognized language adapter at ' + second), result.stderr);
    });
  }
}

for (const [name, files, error, env] of [
  ['invalid ref', { [src]: policy }, /Error: A full immutable/, { SHARED_LANGUAGE_REF: 'main' }],
  ['wrong branch', { [src]: policy }, /Error: Refusing to write/, { SHARED_LANGUAGE_BRANCH: 'main' }],
  ['missing adapter', {}, /Error: No existing region-language/],
  ['missing build', { [src]: policy, 'package.json': '{}' }, /Error: No build command/],
  ['malformed dependencies', { [src]: policy, 'package.json': JSON.stringify({ ...pkg, dependencies: [] }) }, /Error: Invalid package dependencies/],
  ['unsupported workspace', { [lib]: policy, 'pnpm-workspace.yaml': 'allowBuilds: []' }, /Error: Unexpected allowBuilds/],
  ['invalid manager', { [lib]: policy, 'package.json': JSON.stringify({ ...pkg, packageManager: 'pnpm@bad' }) }, /Error: Cannot determine/],
]) {
  test('rejects ' + name + ' before any write', t => {
    const result = run(fixture(t, files), { env });
    assert.equal(result.status, 1);
    assert.match(result.stderr, error);
  });
}

for (const [name, inputs] of [
  ['src', { [src]: policy }],
  ['lib', { [lib]: policy }],
  ['both vendored files', { [src]: policy, [lib]: policy.replaceAll('\n', '\r\n') }],
  ['lib alongside an existing src forwarder', { [src]: forward, [lib]: policy }],
  ['src alongside an existing lib forwarder', { [src]: policy, [lib]: forward }],
]) {
  test('migrates ' + name + ' once', t => {
    const cwd = fixture(t, {
      ...inputs,
      'node_modules/web-shared/package.json': JSON.stringify({ exports: { './region-language': './region.js' } }),
      'node_modules/web-shared/region.js': '',
    });
    const read = path => readFileSync(join(cwd, path), 'utf8');
    const result = run(cwd, { write: true, mock: true });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(JSON.parse(read('package.json')).dependencies['web-shared'], pin);
    assert.equal(read('pnpm-workspace.yaml'), 'allowBuilds:\n  "web-shared@' + pin + '": true\n  esbuild: true\n');
    assert.match(result.stdout, /pnpm install --frozen-lockfile/);
    assert.match(result.stdout, /region-package\.test\.mjs/);
    assert.match(result.stdout, /pnpm run build/);
    assert.ok(result.stdout.includes('git add -- package.json ' + Object.keys(inputs).join(' ')));
    for (const [path, original] of Object.entries(inputs)) {
      if (original === forward) assert.equal(read(path), original);
      else {
        assert.match(read(path), /export \{ startRegionLanguage \} from "web-shared\/region-language";/);
        assert.match(read(path), /export type \{ RegionLanguage, RegionLanguageOptions \}/);
      }
    }
    const again = run(cwd, { mock: true });
    assert.equal(again.status, 0, again.stderr);
    assert.doesNotMatch(again.stdout, /git push/);
  });
}
