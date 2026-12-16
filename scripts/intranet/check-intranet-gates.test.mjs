import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { scan, selfTest } from './check-intranet-gates.mjs';
import { stageBuiltinGhosts } from './stage-builtin-ghosts.mjs';

function fixture(t) {
  const root = mkdtempSync(path.join(tmpdir(), 'cindy intranet 门禁-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

function write(root, file, data) {
  const target = path.join(root, file);
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, data);
}

function commitBaseline(root) {
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' });
  git('init', '-q');
  git('add', '.');
  git('-c', 'core.hooksPath=' + path.join(root, 'no-hooks'), '-c', 'commit.gpgSign=false', '-c', 'user.name=Test', '-c', 'user.email=test@example.test', 'commit', '-qm', 'Fixture');
  return git('rev-parse', 'HEAD').trim();
}

const trapFiles = {
  T1: ['packages/agent-net/src/webrtcOverlay.ts', "const ice = 'stun:fixture.test:3478';"],
  T2: ['apps/desktop/src/shared/endpoints.ts', "const target = 'https://e.tapdb.com/event';"],
  T6: ['apps/desktop/src/renderer/vendor/drawio/a.js', "const font = 'https://fonts.googleapis.com/css';"],
  T9: ['apps/desktop/src/main/cindy-make/upstreamMergeRuntime.ts', 'net.fetch(url);'],
};
const packageFile = 'packages/intranet-edition/package.json';
const forgeFile = 'apps/desktop/forge.config.ts';
const guardedForge = [
  "const intranet = process.env.CINDY_EDITION === 'intranet';",
  'const windows = !intranet && windowsUpdaterRuntimeExtraResourceForTarget(targetPlatform, targetArch);',
  "if (!intranet && targetPlatform === 'win32') { buildCindyUpdater(targetArch); }",
].join('\n');

test('companion checks pass against an isolated Git fixture', () => assert.equal(selfTest().ok, true));

test('edition verification requires all hazard guards and a real string export target', t => {
  const root = fixture(t);
  for (const [file, source] of Object.values(trapFiles)) write(root, file, source);
  write(root, forgeFile, 'buildCindyUpdater(targetArch);');
  write(root, packageFile, JSON.stringify({ exports: { './contracts': { import: './contracts.ts' } } }));
  write(root, 'packages/intranet-edition/contracts.ts', 'export const a = 1;');
  const base = commitBaseline(root);
  const verify = () => scan(root, base, { edition: true });
  assert.deepEqual(Object.keys(verify().byRule), ['EDITION_EXPORTS', 'T1', 'T15', 'T2', 'T6', 'T9']);
  for (const [file, source] of Object.values(trapFiles)) write(root, file, ['if (!isIntranetEdition()) {', source, '}'].join(String.fromCharCode(10)));
  write(root, forgeFile, guardedForge);
  write(root, packageFile, JSON.stringify({ exports: { './contracts': './contracts.ts' } }));
  assert.deepEqual(verify().findings, []);
  assert.equal(scan(root, base).ok, false);
  write(root, trapFiles.T9[0], '// if (!isIntranetEdition()) {}\n' + trapFiles.T9[1]);
  assert.equal(verify().byRule.T9, 1);
  write(root, packageFile, JSON.stringify({ exports: { './contracts': './../index.ts' } }));
  assert.equal(verify().byRule.EDITION_EXPORTS, 1);
});

test('rejects added registrations for all three Electron events in a listed file', t => {
  const root = fixture(t);
  const file = 'apps/desktop/src/main/security/csp.ts';
  const original = 'ses.webRequest.onHeadersReceived(existing);\n';
  write(root, file, original);
  const base = commitBaseline(root);
  assert.equal(scan(root, base).ok, true);
  write(root, file, original + 'ses.webRequest.onBeforeRequest(a);\nses["webRequest"]["onHeadersReceived"](b);\nses.webRequest.onBeforeSendHeaders(c);');
  const result = scan(root, base);
  assert.equal(result.byRule.WEB_REQUEST, 3);
  assert.equal(result.webRequestRegistrations[0].classification, 'production');
});

test('stages only approved seeds and writes stable SHA-256 and both audience manifests', async t => {
  const root = fixture(t);
  const pluginsDir = path.join(root, 'reviewed plugins');
  const destination = path.join(root, 'out', 'builtin-ghosts');
  for (const id of ['opencode-acp', 'dsh-acp', 'cindy-mermaid', 'unapproved']) {
    write(pluginsDir, id + '/ghost.json', JSON.stringify({ id }));
    write(pluginsDir, id + '/assets/example.txt', id);
  }
  const args = { pluginsDir, destination };
  await assert.rejects(stageBuiltinGhosts({ ...args, include: ['cindy-mermaid'] }), /Unapproved/);
  const result = await stageBuiltinGhosts(args);
  const expected = ['dsh-acp', 'opencode-acp'];
  assert.deepEqual(result.ids, expected);
  const provisioning = readFileSync(path.join(destination, 'provisioning.json'), 'utf8');
  assert.equal(readFileSync(path.join(destination, 'official/provisioning.json'), 'utf8'), provisioning);
  assert.deepEqual(JSON.parse(provisioning).ghosts, Object.fromEntries(expected.map(id => [id, { audience: 'all' }])));
  const manifestFile = path.join(destination, 'sha256.json');
  const manifest = readFileSync(manifestFile, 'utf8');
  for (const [rel, hash] of Object.entries(JSON.parse(manifest).files)) {
    assert.equal(createHash('sha256').update(readFileSync(path.join(destination, rel))).digest('hex'), hash);
  }
  await stageBuiltinGhosts(args);
  assert.equal(readFileSync(manifestFile, 'utf8'), manifest);
  await assert.rejects(stageBuiltinGhosts({ ...args, include: ['unapproved'] }), /Unapproved/);
  write(pluginsDir, 'dsh-acp/binary', 'version https://git-lfs.github.com/spec/v1');
  await assert.rejects(stageBuiltinGhosts(args), /LFS pointer/);
  assert.equal(readFileSync(manifestFile, 'utf8'), manifest);
});

test('intranet endpoint build values override inherited settings without opening manifests', () => {
  const helper = new URL('../shared/client-endpoint-build-env.mjs', import.meta.url).href;
  const result = spawnSync(process.execPath, ['--input-type=module', '-e',
    'import { desktopClientBuildEnv } from ' + JSON.stringify(helper) + '; console.log(JSON.stringify(desktopClientBuildEnv({ repoRoot: "nonexistent" })));'], {
    encoding: 'utf8', env: { ...process.env, CINDY_EDITION: 'intranet', CINDY_AUTH_REGION: 'global', VITE_ENDPOINT_MANIFEST_BASE_URL: 'https://fixture.test' },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), { VITE_CINDY_AUTH_REGION: 'global', VITE_CINDY_EDITION: 'intranet',
    VITE_ENDPOINT_MANIFEST_BASE_URL: '', VITE_ENDPOINT_MANIFEST_PEER_BASE_URL: '' });
});

test('intranet missing binary fails locally even with best-effort and skip env enabled', () => {
  const binaryScript = fileURLToPath(new URL('../ensure-agent-binaries.mjs', import.meta.url));
  const result = spawnSync(process.execPath, [binaryScript, '--platform=win32-test-missing', '--kinds=ripgrep', '--best-effort'], {
    encoding: 'utf8', env: { ...process.env, CINDY_EDITION: 'intranet', XDT_SKIP_AGENT_BIN_INSTALL: '1' },
  });
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /downloads are disabled/);
});
