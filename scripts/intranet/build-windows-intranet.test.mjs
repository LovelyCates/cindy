import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { artifactRelDir, parsePackageArgs } from '../../apps/desktop/scripts/ci/package-lib.mjs';

const read = file => readFileSync(new URL(file, import.meta.url), 'utf8').replaceAll('\r\n', '\n');
const driver = read('./build-windows-intranet.ps1');
const workflow = read('../../.github/workflows/intranet-windows-package.yml');
const desktop = JSON.parse(read('../../apps/desktop/package.json'));
const root = JSON.parse(read('../../package.json'));
const fetchPhase = driver.slice(driver.indexOf('function Invoke-Fetch'), driver.indexOf('function Write-ArtifactManifest'));
const packagePhase = driver.slice(driver.indexOf('function Invoke-OfflinePackage'), driver.indexOf('$environmentNames'));
const windowsJob = workflow.slice(workflow.indexOf('  package-windows-intranet:'));

test('OpenCode forwards virtual desktop stdin to ACP and drains its reply before exit', t => {
  const dir = mkdtempSync(join(tmpdir(), 'cindy virtual input '));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const source = read('./plugins.patch').split('+++ b/opencode-acp/opencode-acp.mjs\n')[1]
    .split('\ndiff --git ')[0].split('\n').slice(1).map(line => line.slice(1)).join('\n') + '\n';
  const sha = bytes => createHash('sha256').update(bytes).digest('hex');
  assert.equal(sha(source), JSON.parse(read('./approved-seeds.json')).files['official/opencode-acp/opencode-acp.mjs']);
  writeFileSync(join(dir, 'wrapper.mjs'), source);
  // Node stands in for the managed executable. The "acp" argument loads this echo fixture.
  writeFileSync(join(dir, 'acp'), 'process.stdin.pipe(process.stdout);');
  const policy = {
    binary: process.execPath, sha256: sha(readFileSync(process.execPath)), mode: 'host',
    home: dir, configHome: dir, dataHome: dir, stateHome: dir, cacheHome: dir,
  };
  const script = [
    "import { PassThrough } from 'node:stream';",
    "import { start } from './wrapper.mjs';",
    'const virtual = new PassThrough();',
    "Object.defineProperty(process, 'stdin', { value: virtual });",
    'start(' + JSON.stringify(policy) + ', {',
    "  SystemRoot: process.env.SystemRoot, CINDY_HOST_MODEL_PROXY_URL: 'http://127.0.0.1:12345/v1',",
    "  CINDY_HOST_MODEL_PROXY_TOKEN: 'fixture', CINDY_HOST_MODEL_PROTOCOL: 'openai-chat', CINDY_HOST_MODEL_ID: 'fixture'",
    '});',
    "virtual.end('initialize\\nprompt\\n');",
  ].join('\n');
  writeFileSync(join(dir, 'desktop.mjs'), script);
  const reply = execFileSync(process.execPath, ['desktop.mjs'], {
    cwd: dir, input: '', encoding: 'utf8', timeout: 12000, windowsHide: true,
  });
  assert.equal(reply, 'initialize\nprompt\n');
});

function assertInOrder(source, ...fragments) {
  let offset = 0;
  for (const fragment of fragments) {
    const index = source.indexOf(fragment, offset);
    assert.ok(index >= offset, 'Missing or out of order: ' + fragment);
    offset = index + fragment.length;
  }
}

test('intranet startup waits for the default session before creating the first window', () => {
  const main = read('../../apps/desktop/src/main/bootstrap-electron.ts');
  assertInOrder(main, 'async function initializeReadyDesktop()',
    'await installSessionWebRequestGuard(session.defaultSession)',
    'startupWindowCreationAllowed = true', 'createWindow();');
});

test('intranet packages leave the standard desktop protocols and shell integrations alone', () => {
  const main = read('../../apps/desktop/src/main/bootstrap-electron.ts');
  const forge = read('../../apps/desktop/forge.config.ts');
  assert.match(main, /!isIntranetEdition\(\)\) registerDeepLinkProtocol\(\)/);
  assertInOrder(main, 'registerPackagedOsIntegrations: () => {', 'if (isIntranetEdition()) return;',
    'registerFolderContextMenu()', 'registerCindyFileAssociation()', 'healWindowsShortcuts()');
  assert.ok(forge.includes("intranet ? 'CindyIntranet' : brandExecutableName"));
  assert.ok(forge.includes("include: intranet ? null : 'resources/installer.nsh'"));
  assert.ok(forge.includes('protocols: intranet ? [] :'));
});

test('connected fetch clears the fail-closed setting before touching pnpm and pinned material', () => {
  assertInOrder(fetchPhase, 'Remove-Item Env:CINDY_EDITION', 'Assert-PeFile $sqlite 10KB',
    "@('install', '--frozen-lockfile')", 'scripts/ensure-agent-binaries.mjs', 'scripts/ensure-dev-runtime-assets.mjs',
    'ensure-android-platform-tools.mjs', "cargo @('fetch', '--locked'", 'node-gyp/bin/node-gyp.js', 'NSIS_PATH()');
  assert.doesNotMatch(fetchPhase, /\$env:CINDY_EDITION\s*=\s*'intranet'/);
  assertInOrder(driver, "if ($Mode -ne 'OfflinePackage') { Invoke-Fetch }", "if ($Mode -ne 'FetchOnly') { Invoke-OfflinePackage }",
    'Pop-Location', '[Environment]::SetEnvironmentVariable($name, $originalEnvironment[$name])');
});

test('offline Electron check resolves hoisted and desktop-local packages without executing their installers', t => {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'electron workspace ')));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const desktop = join(cwd, 'apps', 'desktop');
  mkdirSync(desktop, { recursive: true });
  const expression = packagePhase.match(/\$electronManifest = & node -p "([^"]+)"/)[1];
  for (const base of [cwd, desktop]) {
    const dir = join(base, 'node_modules', 'electron');
    mkdirSync(dir, { recursive: true });
    const manifest = join(dir, 'package.json');
    writeFileSync(manifest, '{}');
    writeFileSync(join(dir, 'index.js'), 'throw Error("unexpected Electron runtime load")');
    assert.equal(execFileSync(process.execPath, ['-p', expression], { cwd, encoding: 'utf8' }).trim(), manifest);
  }
  assertInOrder(packagePhase, '$electronManifest =', 'if ($LASTEXITCODE -ne 0 -or !$electronManifest)',
    "Assert-PeFile (Join-Path (Split-Path -Parent $electronManifest) 'dist/electron.exe') 10KB");
});

test('offline replay enables edition guards and validates inputs before staging and packaging', () => {
  assertInOrder(packagePhase, "$env:CINDY_EDITION = 'intranet'", "$env:CARGO_NET_OFFLINE = 'true'", "$env:GIT_LFS_SKIP_SMUDGE = '1'",
    'if ($AllowUnsigned)', 'Remove-Item Env:CINDY_WIN_SIGN_CMD', "if ($Mode -eq 'OfflinePackage')",
    "@('install', '--offline', '--frozen-lockfile', '--ignore-scripts')", 'Assert-PeFile $sqlite 10KB',
    'scripts/ensure-agent-binaries.mjs', 'scripts/ensure-dev-runtime-assets.mjs', "verifyInstalled('win32-x64')",
    'stage-builtin-ghosts.mjs', 'Invoke-Checked node $stageArguments', 'verify-seeds.cjs', "'--self-test'",
    "'--edition-verify', '.'", "@('intranet:package:win', '--version', $Version)", "@('--allow-unsigned', '--no-sign')",
    'Invoke-Checked pnpm $packageArguments', 'Write-ArtifactManifest');
});

test('verified installer comes from the actual Forge output layout and rejects updater resources', () => {
  assert.match(root.scripts['intranet:package:win'], /--filter desktop intranet:package:win/);
  const script = desktop.scripts['intranet:package:win'];
  assert.match(script, /--platform win32 --arch x64 --region global$/);
  const cliArgs = script.slice(script.indexOf('--platform')).split(' ');
  for (const version of ['0.0.0', '1.2.3']) {
    const cli = parsePackageArgs([...cliArgs, '--version', version, '--allow-unsigned', '--no-sign'], { arch: 'x64' });
    assert.equal(cli.versionSpec, version);
    assert.equal(cli.noSign, true);
    const versionless = version === '0.0.0';
    assert.equal(artifactRelDir({ region: cli.region, version, versionless, platformKey: 'win32-x64' }),
      ['artifacts', 'global', versionless ? 'unversioned' : version, 'win32-x64'].join('/'));
  }
  assertInOrder(driver, "$versionDirectory = if ($Version -eq '0.0.0') { 'unversioned' }", '$release/artifacts/global/$versionDirectory/win32-x64',
    "-Filter '*-Setup.exe'", 'if ($installers.Count -ne 1)', "-like '*updater*.exe'", "-ieq 'windows-installation-version.ps1'",
    'if ($forbidden.Count) { throw', 'builtin-ghosts/official/provisioning.json',
    'app.asar.unpacked/native/sqlite-vec/win32-x64/vec0.dll', 'sha256 = (Get-FileHash', 'Set-Content -LiteralPath $artifactManifest');
});

test('every selected revision runs Linux gates, while Windows packaging stays opt-in', () => {
  assertInOrder(workflow, '  push:\n    branches: [intranet-dev]', '  workflow_dispatch:', "default: '0.0.0'", 'run_windows_installer:',
    'default: true', 'plugins_repo:', 'plugins_ref:', 'default: intranet-dev', '  intranet-gates:', 'runs-on: ubuntu-latest',
    'fetch-depth: 0', 'node-version-file: .nvmrc', 'node scripts/check-endpoint-literals.mjs', '--self-test', '--edition-verify',
    'node --test scripts/intranet/*.test.mjs', 'packages/intranet-edition/src/core.test.ts');
  assertInOrder(windowsJob, 'needs: intranet-gates', "github.event_name == 'workflow_dispatch' && inputs.run_windows_installer",
    "github.event_name == 'push' && contains(github.event.head_commit.message, '[build-win]')", 'runs-on: windows-2022');
});

test('checkout destinations are workspace children and installer uploads use verified paths', () => {
  const checkouts = windowsJob.slice(0, windowsJob.indexOf('      - name: Explain an unavailable plugin checkout'));
  const destinations = [...checkouts.matchAll(/^ {10}path: (\S+)$/gm)].map(match => match[1]);
  assert.deepEqual(destinations, ['cindy', 'cindy-official-plugins']);
  assertInOrder(windowsJob, 'working-directory: cindy', 'path: cindy\n', 'lfs: true', 'fetch-depth: 0',
    "inputs.plugins_repo || 'makecindy/cindy-official-plugins'", "inputs.plugins_repo && inputs.plugins_ref || '1d7caa982524a19ed53a3e4249a2ff2ab1ce1350'",
    'path: cindy-official-plugins', "steps.plugins.outcome == 'failure'", 'package_json_file: cindy/package.json',
    'node-version-file: cindy/.nvmrc', 'targets: x86_64-pc-windows-msvc', 'BUILD_VERSION:',
    '-Mode Full -Version $env:BUILD_VERSION -PluginsDir ../cindy-official-plugins -AllowUnsigned',
    '"installer=cindy/$($manifest.installer.path)"', 'if ($manifest.buildInfo)', 'actions/upload-artifact@',
    'steps.package.outputs.installer', 'steps.package.outputs.build_info', 'cindy/apps/desktop/release/intranet-artifact-manifest.json');
});
