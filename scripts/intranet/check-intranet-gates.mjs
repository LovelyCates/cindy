import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { lstatSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const pinnedBase = '14bb2f329c13dd81a0fd77bd26c6a060f8e0fb84';
const requestRegistrations = new Map([
  ['apps/desktop/src/main/remote-desktop/privacyScreen.ts', 'production'],
  ['apps/desktop/src/main/remote-desktop/controlledOverlay.ts', 'production'],
  ['apps/desktop/src/main/cindy-brain/remotePluginSettingsController.ts', 'production'],
  ['apps/desktop/src/main/cindy-brain/runtime/electronSandboxAdapter.ts', 'production'],
  ['apps/desktop/src/main/doc-tools/offscreenHtmlWindow.ts', 'production'],
  ['apps/desktop/src/main/security/csp.ts', 'production'],
  ['apps/desktop/src/main/webview-security.ts', 'production'],
  ['apps/desktop/src/main/mcp-apps/sandboxProtocol.ts', 'production'],
  ['scripts/__tests__/check-engineering-guards.test.mjs', 'fixture'],
  ['apps/desktop/scripts/ui-page/electron.cjs', 'development'],
  ['apps/desktop/scripts/desktop-blur.perf.mjs', 'development'],
  ['apps/desktop/scripts/check-ghost-wallpaper-theme.mjs', 'development'],
]);
const stun = /\bstuns?:[a-z0-9][a-z0-9.-]*(?::\d+)?/gi;
const httpsLiteral = /https:\/\/[a-z0-9][^\s"'\x60<>\\)\]}]*/gi;
const rawNetwork = /(?<![\w$])(?:(?:(?:globalThis|window|net|electron\.net)\s*\.\s*)?fetch|(?:(?:https?|undici)\s*\.\s*)(?:request|get|connect)|(?:net|tls|dgram|session(?:\.defaultSession)?)\s*\.\s*(?:connect|createConnection|createSocket|fetch)|(?:WebSocket|XMLHttpRequest|EventSource))\s*\(/g;
const inventoryFixtures = new Set([
  'scripts/intranet/check-intranet-gates.mjs',
  'scripts/intranet/check-intranet-gates.test.mjs',
  'packages/intranet-edition/src/core.test.ts',
  'apps/desktop/src/main/maker-host/__tests__/intranetRuntimeGuards.node-test.ts',
  'apps/desktop/src/renderer/lib/intranetEdition.test.ts',
]);
const known = [
  ['T1', /^packages\/(agent-net\/src\/webrtcOverlay|device-link\/src\/remoteDesktopIce)\.ts$/, stun],
  ['T2', /^apps\/desktop\/src\/shared\/endpoints\.ts$/, /https:\/\/e\.tapdb[\w.-]*\/event/g],
  ['T6', /^apps\/desktop\/src\/renderer\/vendor\/drawio\//, /\bfonts\.googleapis\.com\b/g],
  ['T9', /^apps\/desktop\/src\/main\/cindy-make\//, /\bnet\s*\.\s*fetch\s*\(/g],
];
// Matches method calls after webRequest, including bracket notation and multiline receivers.
const registrations = /(?:\.\s*webRequest|\[\s*['"]webRequest['"]\s*\]|(?<![\w$.])webRequest)\s*(?:\??\.\s*(?:onBeforeRequest|onHeadersReceived|onBeforeSendHeaders)|(?:\?\.)?\s*\[\s*['"](?:onBeforeRequest|onHeadersReceived|onBeforeSendHeaders)['"]\s*\])\s*(?:\?\.)?\s*\(/g;

function occurrences(source, pattern, rule, file) {
  let cursor = 0;
  let line = 1;
  return [...source.matchAll(pattern)].map(match => {
    for (; cursor < match.index; cursor++) if (source[cursor] === '\n') line++;
    const tailStart = match.index + match[0].length;
    const tail = source.slice(tailStart, tailStart + 160).split('\n', 1)[0];
    return { rule, file, line, match: match[0], tail };
  });
}

function networkInventory(file, source) {
  if (file === 'scripts/intranet/plugins.patch') source = source.replace(/^-.*$/gm, '');
  const targets = [
    ...occurrences(source, httpsLiteral, 'NEW_HTTPS', file).filter(hit => {
      if (hit.match !== 'https://git-lfs.github.com/spec/v1') return true;
      const line = source.split(String.fromCharCode(10))[hit.line - 1];
      return !line.includes(".startsWith('version " + hit.match + "')");
    }),
    ...occurrences(source, stun, 'NEW_STUN', file),
  ];
  if (/\.[cm]?[jt]sx?$/.test(file)) targets.push(...occurrences(source, rawNetwork, 'NEW_RAW_NETWORK', file));
  return targets;
}

function signature(hit) {
  const scoped = hit.rule === 'WEB_REQUEST' || hit.rule === 'NEW_RAW_NETWORK';
  return JSON.stringify([hit.rule, hit.match.replace(/\s+/g, ''), scoped ? hit.tail.trim() : '']);
}

function additions(current, previous) {
  const counts = new Map();
  for (const hit of previous) counts.set(signature(hit), (counts.get(signature(hit)) ?? 0) + 1);
  return current.filter(hit => {
    const key = signature(hit);
    const count = counts.get(key) ?? 0;
    if (count === 0) return true;
    counts.set(key, count - 1);
    return false;
  });
}

function reportHit({ rule, file, line, match }) {
  let evidence = match.replace(/\s+/g, ' ').slice(0, 72);
  if (/^https:\/\//i.test(match)) {
    try {
      const url = new URL(match);
      evidence = url.protocol + '//' + url.host;
    } catch { evidence = 'HTTPS literal'; }
  }
  return { rule, file, line, evidence };
}

function git(repo, ...args) {
  return execFileSync('git', ['--no-optional-locks', '-C', repo, ...args], {
    env: { ...process.env, GIT_NO_LAZY_FETCH: '1' }, maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'],
  });
}
const list = buffer => buffer.toString().split('\0').filter(Boolean);


function hasEditionBranch(source) {
  const executable = source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
  if (/\bif\s*\(\s*!?\s*isIntranetEdition\s*\(\s*\)/.test(executable)
      || /isIntranetEdition\s*\(\s*\)\s*\?/.test(executable)) return true;
  const binding = executable.match(/\bconst\s+([\w$]+)\s*=\s*isIntranetEdition\s*\(\s*\)/)?.[1];
  return Boolean(binding && /[a-zA-Z_]\w*/.test(binding) && new RegExp('if\\s*\\(\\s*!?' + binding + '\\b').test(executable));

}

function validateEdition(repo, findings) {
  const flag = (rule, file, match) => findings.push({ rule, file, line: 1, match });
  const forge = 'apps/desktop/forge.config.ts';
  const source = readFileSync(join(repo, forge), 'utf8');
  if (!/process\.env\.CINDY_EDITION\s*===\s*['"]intranet['"]/.test(source)
      || !/!intranet\s*&&\s*windowsUpdaterRuntimeExtraResourceForTarget\s*\(/.test(source)
      || !/if\s*\(\s*!intranet\s*&&\s*targetPlatform\s*===\s*['"]win32['"]\s*\)\s*\{(?:(?!\n {6}\}).)*?buildCindyUpdater\(targetArch\)/s.test(source)) {
    flag('T15', forge, 'Windows updater compile and resource paths require edition guards');
  }
  const file = 'packages/intranet-edition/package.json';
  const root = join(repo, 'packages/intranet-edition');
  try {
    const { exports: mapping } = JSON.parse(readFileSync(join(repo, file), 'utf8'));
    if (!mapping || typeof mapping !== 'object' || Array.isArray(mapping) || !Object.keys(mapping).length) {
      throw new Error('Expected a nonempty exports object');
    }
    for (const [key, value] of Object.entries(mapping)) {
      if (!(key === '.' || key.startsWith('./')) || typeof value !== 'string' || !value.startsWith('./')
          || value.includes('\\') || value.slice(2).split('/').some(part => !part || part === '..' || part === '.')
          || !lstatSync(join(root, value)).isFile()) throw new Error('Expected a local string export for ' + key);
    }
  } catch (error) {
    flag('EDITION_EXPORTS', file, error.message);
  }
}

export function scan(repo, base = pinnedBase, { edition = false } = {}) {
  repo = git(resolve(repo), 'rev-parse', '--show-toplevel').toString().trim();
  if (!/^[a-f0-9]{40}$/.test(base)) throw new Error('--base must be a full commit SHA');
  git(repo, 'cat-file', '-e', base + '^{commit}');
  const untracked = list(git(repo, 'ls-files', '--others', '--exclude-standard', '-z'));
  const changed = new Set([...untracked, ...list(git(repo, 'diff', '--no-ext-diff', '--name-only', '--no-renames', '-z', base, '--'))]);
  const files = new Set([...untracked, ...list(git(repo, 'ls-files', '--cached', '-z'))]);
  const priorNames = changed.size ? new Set(list(git(repo, 'ls-tree', '-r', '--name-only', '-z', base))) : new Set();
  const findings = [];
  const listeners = [];
  let inspected = 0;
  for (const file of files) {
    const path = join(repo, file);
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (!stat?.isFile()) continue;
    const bytes = readFileSync(path);
    if (bytes.includes(0)) continue;
    inspected++;
    const source = bytes.toString('utf8');
    for (const [rule, scope, pattern] of known) {
      if (!scope.test(file)) continue;
      const hazards = occurrences(source, pattern, rule, file);
      if (!edition || !hasEditionBranch(source)) findings.push(...hazards);
    }
    const tracked = changed.has(file);
    const before = tracked && priorNames.has(file) ? git(repo, 'show', base + ':' + file).toString('utf8') : '';
    const found = !inventoryFixtures.has(file) && /\.[cm]?[jt]sx?$/.test(file) && /onBeforeRequest|onHeadersReceived|onBeforeSendHeaders/.test(source)
      ? occurrences(source, registrations, 'WEB_REQUEST', file) : [];
    const extra = new Set(requestRegistrations.has(file)
      ? tracked ? additions(found, occurrences(before, registrations, 'WEB_REQUEST', file)) : []
      : found);
    for (const hit of found) {
      const classification = extra.has(hit) ? 'unregistered' : requestRegistrations.get(file);
      listeners.push({ ...reportHit(hit), classification });
      if (extra.has(hit)) findings.push(hit);
    }
    if (tracked && !inventoryFixtures.has(file) && !file.endsWith('.md')) {
      findings.push(...additions(networkInventory(file, source), networkInventory(file, before)));
    }
  }
  if (edition) validateEdition(repo, findings);
  const byRule = Object.fromEntries([...new Set(findings.map(hit => hit.rule))].sort()
    .map(rule => [rule, findings.filter(hit => hit.rule === rule).length]));
  return { ok: findings.length === 0, repo, base, inspected, byRule,
    findings: findings.map(reportHit), webRequestRegistrations: listeners };
}

function testWorkingTreeScan() {
  const fixture = mkdtempSync(join(tmpdir(), 'cindy-intranet-gates-'));
  try {
    git(fixture, 'init', '-q');
    const source = join(fixture, 'source.ts');
    writeFileSync(source, "intranetTransport.send('https://approved.test/v1');\n");
    git(fixture, 'add', '--', 'source.ts');
    git(fixture, '-c', 'core.hooksPath=' + join(fixture, 'no-hooks'), '-c', 'commit.gpgSign=false', '-c', 'user.name=Fixture',
      '-c', 'user.email=fixture@example.test', 'commit', '-qm', 'Protected baseline');
    const base = git(fixture, 'rev-parse', 'HEAD').toString().trim();
    assert.equal(scan(fixture, base).ok, true);
    writeFileSync(source, "intranetTransport.send('https://approved.test/v1');\nnet.fetch(target);\n");
    writeFileSync(join(fixture, 'new.ts'), "const bad = 'https://added.test/v2';\nconst ice = 'stun:remote.test:3478';\nnewSession.webRequest.onBeforeRequest(listener);\n");
    const result = scan(fixture, base);
    assert.equal(result.ok, false);
    assert.deepEqual(result.byRule, { NEW_HTTPS: 1, NEW_RAW_NETWORK: 1, NEW_STUN: 1, WEB_REQUEST: 1 });
    assert.deepEqual(result.webRequestRegistrations.map(({ file, line, classification }) => [file, line, classification]),
      [['new.ts', 3, 'unregistered']]);
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
}

export function selfTest() {
  testWorkingTreeScan();
  const file = 'fixture.ts';
  const before = "const previous = 'https://known.test/v1';\n";
  const positive = before + 'const result = await intranetTransport.send(target);\n';
  const cases = [
    ['https', "const next = 'https://new.test/v1';", ['NEW_HTTPS']],
    ['stun', "const ice = 'stun:external.test:3478';", ['NEW_STUN']],
    ['unified-egress-bypass', 'const response = await net.fetch(computedTarget);', ['NEW_RAW_NETWORK']],
    ['duplicate-literal', before, ['NEW_HTTPS']],
  ];
  assert.deepEqual(additions(networkInventory(file, positive), networkInventory(file, before)), []);
  for (const [name, fragment, expected] of cases) {
    const actual = additions(networkInventory(file, positive + fragment), networkInventory(file, before));
    assert.deepEqual(actual.map(hit => hit.rule), expected, name);
  }
  const beforeListener = 'ses.webRequest.onBeforeRequest((details, cb) => cb({cancel:true}));\n';
  const afterListener = beforeListener + 'ses["webRequest"]\n ["onHeadersReceived"](other);\n';
  const extra = additions(occurrences(afterListener, registrations, 'WEB_REQUEST', file),
    occurrences(beforeListener, registrations, 'WEB_REQUEST', file));
  assert.equal(extra.length, 1);
  assert.equal(extra[0].line, 2);
  assert.equal(occurrences('({ webRequest: { onBeforeRequest() {} } })', registrations, 'WEB_REQUEST', file).length, 0);
  const hazardCases = ["const ice = 'stun:stun.cloudflare.com:3478';", "const x = 'https://e.tapdb.com/event';",
    "const fonts = 'https://fonts.googleapis.com/css2';", 'net.fetch(target);'];
  for (const [[rule, , pattern], fragment] of known.map((item, i) => [item, hazardCases[i]])) {
    assert.equal(occurrences(fragment, pattern, rule, file).length, 1, rule);
  }
  return { ok: true, passed: ['working-tree-merge-fixture', 'approved-transport', ...cases.map(([name]) => name),
    'additional-listener', 'mock-is-not-a-registration', ...known.map(([rule]) => rule)] };
}

export function runCli(args) {
  try {
    if (args.length === 1 && args[0] === '--self-test') {
      console.log(JSON.stringify(selfTest(), null, 2));
    } else if (args[0] === '--edition-verify' && (args.length <= 2 || (args.length === 4 && args[2] === '--base'))) {
      const result = scan(args[1] ?? '.', args[3] ?? pinnedBase, { edition: true });
      console.log(JSON.stringify(result, null, 2));
      process.exitCode = result.ok ? 0 : 1;
    } else if ((args.length === 2 || (args.length === 4 && args[2] === '--base')) && args[0] === '--scan-repo') {
      const result = scan(args[1], args[3] ?? pinnedBase);
      console.log(JSON.stringify(result, null, 2));
      process.exitCode = result.ok ? 0 : 1;
    } else {
      throw new Error('Usage: --self-test | --scan-repo <repo> [--base <commit-sha>] | --edition-verify [repo] [--base <commit-sha>]');
    }
  } catch (error) {
    console.error(JSON.stringify({ ok: false, error: error.message }));
    process.exitCode = 2;
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) runCli(process.argv.slice(2));
