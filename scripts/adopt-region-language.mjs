// Run from a consumer checkout. Only the explicitly named migration branch may be updated.
import { existsSync, lstatSync, realpathSync, readFileSync, writeFileSync, readdirSync, mkdirSync, rmSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
const root = process.cwd();
const sharedRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const ref = process.env.SHARED_LANGUAGE_REF || '';
const branch = process.env.SHARED_LANGUAGE_BRANCH || '';
if (!/^[a-f0-9]{40}$/.test(ref)) throw Error('A full immutable shared commit SHA is required');
if (!/^chore\/shared-language-[a-zA-Z0-9._-]+$/.test(branch)) throw Error('Refusing to write outside a dedicated migration branch');
const run = (command, args, options = {}) => execFileSync(command, args, {
  cwd: root, stdio: 'inherit', env: { ...process.env, CI: 'true', NEXT_TELEMETRY_DISABLED: '1' }, ...options,
});

// The workflow runs before dependencies are installed. Only replace reviewed,
// complete copies of the old policy (SHA-256 of the file with LF endings).
const vendored = new Set([
  '98d1863b2b2f717058f946476d9776f96d4d7981cb39ea6bb05f5368ede35b98', // web-shared 47453db
  '4ef5d154f6d3e7c6dd8efb3a77ef2fc06ac0d4404285d03c43a2d52396e2f829', // tick-web db9eb14^
  '21cb219306b31b0d097f8d90ac6e38bf6f296043a074d66f5860d13b3cccefc2', // ashita ead3ef0^
  'dbf16c63bcc015128e32007cc45653a08567f3538636f350e032e8286fd02eee', // kiri-web 39c1384^
]);
const adapter =
  '// Language policy is maintained and tested in yuxino-labs/web-shared.\n' +
  '// Only this adapter remains locally so existing imports and static bootstraps keep working.\n' +
  'export { startRegionLanguage } from "web-shared/region-language";\n' +
  'export type { RegionLanguage, RegionLanguageOptions } from "web-shared/region-language";\n';

function isForwarder(source) {
  const lines = source.split(/[\r\n\u2028\u2029]/).map(line => line.trim()).filter(line => line && !line.startsWith('//'));
  const value = /^export\s*\{\s*startRegionLanguage\s*\}\s*from\s*(['"])web-shared\/region-language\1\s*;?$/;
  const types = /^export\s+type\s*\{\s*RegionLanguage\s*,\s*RegionLanguageOptions\s*\}\s*from\s*(['"])web-shared\/region-language\1\s*;?$/;
  return lines.some(line => value.test(line)) &&
    (lines.length === 1 || (lines.length === 2 && lines.some(line => types.test(line))));
}

function hasFile(path) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return false;
  if (!stat.isFile() || realpathSync(path) !== resolve(path)) throw Error('Expected regular file: ' + path);
  return true;
}

// Plan all inputs before touching the checkout or starting a package manager.
const edits = new Map();
const regionPaths = ['src/region-language.ts', 'lib/region-language.ts'].filter(hasFile);
if (!regionPaths.length) throw Error('No existing region-language adapter found; manual integration required');
for (const path of regionPaths) {
  const source = readFileSync(path, 'utf8').replaceAll('\r\n', '\n');
  if (isForwarder(source)) continue;
  if (!vendored.has(createHash('sha256').update(source).digest('hex'))) {
    throw Error('Unrecognized language adapter at ' + path + '; manual integration required');
  }
  edits.set(path, adapter);
}
if (!hasFile('package.json')) throw Error('Missing package.json');
const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
if (typeof pkg.scripts?.build !== 'string' || !pkg.scripts.build.trim()) throw Error('No build command found');
const originalPackage = JSON.stringify(pkg);
pkg.dependencies ??= {};
if (typeof pkg.dependencies !== 'object' || Array.isArray(pkg.dependencies)) throw Error('Invalid package dependencies');
pkg.dependencies['web-shared'] = `https://codeload.github.com/yuxino-labs/web-shared/tar.gz/${ref}`;
const hasNpmLock = hasFile('package-lock.json');
const hasPnpmLock = hasFile('pnpm-lock.yaml');
const deployment = existsSync('.github/workflows/deploy.yml') ? readFileSync('.github/workflows/deploy.yml', 'utf8') : '';
// A lockfile-selecting production script may contain npm as an unreachable fallback.
const pnpmProduction = hasPnpmLock && /\bpnpm install\b/.test(deployment);
const npmProduction = !pnpmProduction && /\bnpm (?:ci|install)\b/.test(deployment);
const command = hasPnpmLock && !npmProduction ? 'pnpm' : 'npm';
let version;
if (hasPnpmLock) {
  const workspaceFile = 'pnpm-workspace.yaml';
  let workspace = hasFile(workspaceFile) ? readFileSync(workspaceFile, 'utf8') : '';
  const permission = '  ' + JSON.stringify(`web-shared@${pkg.dependencies['web-shared']}`) + ': true\n';
  if (!workspace.includes(permission.trim())) {
    if (/^allowBuilds:[ \t]*(?:#[^\n]*)?$/m.test(workspace)) {
      workspace = workspace.replace(/^allowBuilds:[ \t]*(?:#[^\n]*)?$/m, match => match + '\n' + permission.trimEnd());
    } else if (/^allowBuilds:[ \t]*\{[ \t]*\}[ \t]*$/m.test(workspace)) {
      workspace = workspace.replace(/^allowBuilds:[ \t]*\{[ \t]*\}[ \t]*$/m, 'allowBuilds:\n' + permission.trimEnd());
    } else if (/^allowBuilds:/m.test(workspace)) {
      throw Error('Unexpected allowBuilds syntax; refusing to replace existing supply-chain policy');
    } else workspace = workspace.trimEnd() + '\n\nallowBuilds:\n' + permission;
    edits.set(workspaceFile, workspace);
  }
  version = /^pnpm@(\d+\.\d+\.\d+)/.exec(pkg.packageManager || '')?.[1]
    || pkg.devEngines?.packageManager?.version;
  if (!version && !pkg.packageManager) {
    version = '12.3.4';
    pkg.packageManager = `pnpm@${version}`;
  }
  if (!/^\d+\.\d+\.\d+$/.test(version || '')) throw Error('Cannot determine the project-pinned pnpm version');
}
if (JSON.stringify(pkg) !== originalPackage) edits.set('package.json', JSON.stringify(pkg, null, 2) + '\n');
for (const [path, content] of edits) writeFileSync(path, content);

if (hasPnpmLock) {
  run('npm', ['install', '--global', `pnpm@${version}`, '--no-audit', '--no-fund']);
  run('pnpm', ['install', '--lockfile-only', '--ignore-scripts', '--no-frozen-lockfile']);
}
if (hasNpmLock || command === 'npm') {
  rmSync(resolve(root, 'node_modules'), { recursive: true, force: true });
  run('npm', ['install', '--package-lock-only', '--ignore-scripts', '--no-audit', '--no-fund']);
}
if (command === 'pnpm') run('pnpm', ['install', '--frozen-lockfile']);
else run('npm', ['ci', '--no-audit', '--no-fund']);
const dependencyEntry = createRequire(resolve(root, 'package.json')).resolve('web-shared/region-language');
run(process.execPath, ['--test', resolve(sharedRoot, 'tests/region-package.test.mjs')], {
  env: { ...process.env, CI: 'true', WEB_SHARED_TEST_ENTRY: pathToFileURL(dependencyEntry).href },
});
if (pkg.scripts?.test) run(command, ['run', 'test']);
else if (pkg.devDependencies?.['vite-plus'] && ['tests', 'src'].some(dir => existsSync(dir) && readdirSync(dir, { recursive: true }).some(file => /\.test\.[cm]?[jt]sx?$/.test(String(file))))) {
  run(command, ['exec', 'vp', 'test', 'run']);
}
run(command, ['run', 'build']);
if (existsSync('scripts/verify-site.py')) run('python3', ['scripts/verify-site.py']);
const pages = pkg.name === 'doro-viewer' && Boolean(pkg.scripts?.['build:pages']);
if (pages) {
  const retained = ['docs/CNAME', 'docs/.nojekyll'].filter(existsSync).map(path => [path, readFileSync(path)]);
  run(command, ['run', 'build:pages']);
  for (const [path, bytes] of retained) { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, bytes); }
}
const files = ['package.json', ...regionPaths, 'package-lock.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml'].filter(existsSync);
if (pages) files.push('docs');
run('git', ['add', '--', ...files]);
const changed = execFileSync('git', ['diff', '--cached', '--name-only'], { encoding: 'utf8' }).trim();
if (changed) {
  run('git', ['-c', 'user.name=github-actions[bot]', '-c', 'user.email=41898282+github-actions[bot]@users.noreply.github.com',
    'commit', '-m', `refactor(i18n): consume web-shared language policy at ${ref.slice(0, 12)}`]);
  run('git', ['push', 'origin', `HEAD:refs/heads/${branch}`]);
}
const commit = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
console.log(`SHARED_LANGUAGE_READY=${commit}`);
if (process.env.GITHUB_STEP_SUMMARY) writeFileSync(process.env.GITHUB_STEP_SUMMARY,
  `Shared package: ${ref}\n\nValidated consumer commit: ${commit}\n\nChanged files:\n\n${changed}\n`, { flag: 'a' });
