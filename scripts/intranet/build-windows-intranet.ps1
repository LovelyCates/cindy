#Requires -Version 7.0
[CmdletBinding()]
param(
    [ValidateSet('Full', 'FetchOnly', 'OfflinePackage')]
    [string] $Mode = 'Full',
    [ValidatePattern('\A(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\z')]
    [string] $Version = '0.0.0',
    [string] $PluginsDir = '../cindy-official-plugins',
    [switch] $AllowUnsigned
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false
$repo = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../..'))
$sqlite = 'apps/desktop/native/sqlite-vec/win32-x64/vec0.dll'
$release = 'apps/desktop/release'
$artifactManifest = Join-Path $release 'intranet-artifact-manifest.json'
$rustTarget = 'x86_64-pc-windows-msvc'

function Invoke-Checked([string] $Command, [string[]] $Arguments) {
    & $Command @Arguments
    if ($LASTEXITCODE -ne 0) {
        throw "$Command $($Arguments[0]) failed (exit $LASTEXITCODE). See the preceding output."
    }
}

function Assert-PeFile([string] $Path, [long] $MinimumSize) {
    if (!(Test-Path -LiteralPath $Path -PathType Leaf)) {
        throw "Missing required Windows binary: $Path"
    }
    $item = Get-Item -LiteralPath $Path
    $stream = $item.OpenRead()
    try {
        if ($item.Length -le $MinimumSize -or $stream.ReadByte() -ne 77 -or $stream.ReadByte() -ne 90) {
            throw "Invalid Windows binary (too small, no PE header, or Git LFS pointer): $Path"
        }
    } finally {
        $stream.Dispose()
    }
}

function Invoke-Fetch {
    Write-Host '==> Fetching pinned Windows build inputs'
    Remove-Item Env:CINDY_EDITION, Env:CARGO_NET_OFFLINE, Env:npm_config_offline -ErrorAction SilentlyContinue
    Assert-PeFile $sqlite 10KB
    Invoke-Checked pnpm @('install', '--frozen-lockfile')
    Invoke-Checked node @('scripts/ensure-agent-binaries.mjs', '--platform=win32-x64')
    Invoke-Checked node @('scripts/ensure-dev-runtime-assets.mjs')
    Invoke-Checked node @('apps/desktop/scripts/ensure-android-platform-tools.mjs', '--platform-key=win32-x64')

    $rustCrates = @(
        'apps/desktop/native/region-screenshot/windows-snapshot',
        'apps/desktop/native/remote-desktop/windows-host',
        'apps/desktop/native/remote-desktop/windows-input',
        'apps/desktop/native/voice-input/windows-function-key-listener',
        'apps/desktop/native/windows-taskbar',
        'apps/desktop/native/worklouder/windows-micro-helper',
        'apps/desktop/native/xbox-gamepad/windows-gamepad-helper',
        'packages/agent-net-native/node'
    )
    foreach ($crate in $rustCrates) {
        Invoke-Checked cargo @('fetch', '--locked', '--target', $rustTarget, '--manifest-path', "$crate/Cargo.toml")
    }

    $primeElectronHeaders = @'
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const buildPath = path.resolve('apps/desktop');
const desktop = createRequire(path.join(buildPath, 'package.json'));
const electronVersion = desktop('electron/package.json').version;
const rebuildDir = path.dirname(desktop.resolve('@electron/rebuild'));
const { Rebuilder } = await import(pathToFileURL(path.join(rebuildDir, 'rebuild.js')));
const { ELECTRON_GYP_DIR } = await import(pathToFileURL(path.join(rebuildDir, 'constants.js')));
const { headerURL } = new Rebuilder({ buildPath, electronVersion, headerURL: process.env.ELECTRON_HEADERS_DIST_URL });
const result = spawnSync(process.execPath, [
    'node_modules/node-gyp/bin/node-gyp.js', 'install', '--ensure', '--arch=x64',
    '--target=' + electronVersion, '--dist-url=' + headerURL, '--devdir=' + ELECTRON_GYP_DIR,
], { stdio: 'inherit' });
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
'@
    $primeElectronHeaders | & node --input-type=module -
    if ($LASTEXITCODE -ne 0) { throw 'Failed to prewarm Electron headers.' }

    $primeInstallerTools = @'
const { createRequire } = require('node:module');
const desktop = createRequire(require('node:path').resolve('apps/desktop/package.json'));
const maker = createRequire(desktop.resolve('@felixrieseberg/electron-forge-maker-nsis'));
const builder = createRequire(maker.resolve('app-builder-lib/package.json'));
if (builder('./package.json').version !== '24.13.3') throw new Error('Review Windows installer cache pins after updating app-builder-lib.');
const { NSIS_PATH, NsisTargetOptions } = builder('./out/targets/nsis/nsisUtil.js');
const { getBinFromUrl } = builder('./out/binDownload.js');
const { getSignVendorPath } = builder('./out/codeSign/windowsCodeSign.js');
NsisTargetOptions.resolve({});
Promise.all([
    NSIS_PATH(),
    getBinFromUrl('nsis-resources', '3.4.1', 'Dqd6g+2buwwvoG1Vyf6BHR1b+25QMmPcwZx40atOT57gH27rkjOei1L0JTldxZu4NFoEmW4kJgZ3DlSWVON3+Q=='),
    getSignVendorPath(),
]).catch(error => { console.error(error); process.exitCode = 1; });
'@
    $primeInstallerTools | & node --input-type=commonjs -
    if ($LASTEXITCODE -ne 0) { throw 'Failed to prewarm Windows installer tools.' }
}

function Write-ArtifactManifest {
    $versionDirectory = if ($Version -eq '0.0.0') { 'unversioned' } else { $Version }
    $artifactDirectory = "$release/artifacts/global/$versionDirectory/win32-x64"
    if (!(Test-Path -LiteralPath $artifactDirectory -PathType Container)) {
        throw "Package output directory missing: $artifactDirectory"
    }
    $installers = @(Get-ChildItem -LiteralPath $artifactDirectory -File -Filter '*-Setup.exe')
    if ($installers.Count -ne 1) { throw "Expected one *-Setup.exe under $artifactDirectory" }
    Assert-PeFile $installers[0].FullName 0

    $out = 'apps/desktop/out'
    $forbidden = @(Get-ChildItem -LiteralPath $out -Recurse -File -Force | Where-Object {
        $_.Name -like '*updater*.exe' -or $_.Name -ieq 'windows-installation-version.ps1'
    })
    if ($forbidden.Count) { throw "Forbidden updater payload: $($forbidden.FullName -join ', ')" }

    $appDirectories = @(Get-ChildItem -LiteralPath $out -Directory -Filter '*-win32-x64')
    if ($appDirectories.Count -ne 1) { throw "Expected one expanded Windows x64 app under $out" }
    $resources = Join-Path $appDirectories[0].FullName 'resources'
    $provisioning = 'builtin-ghosts/official/provisioning.json'
    $packagedSeeds = Join-Path $resources $provisioning
    $stagedSeeds = Join-Path 'apps/desktop/resources' $provisioning
    if (!(Test-Path -LiteralPath $packagedSeeds -PathType Leaf) -or
        (Get-FileHash -LiteralPath $packagedSeeds).Hash -ne (Get-FileHash -LiteralPath $stagedSeeds).Hash) {
        throw "Packaged provisioning.json is missing or differs from the staged seed: $packagedSeeds"
    }
    Assert-PeFile (Join-Path $resources 'app.asar.unpacked/native/sqlite-vec/win32-x64/vec0.dll') 10KB

    $buildInfo = "$artifactDirectory/build-info.json"
    $manifest = [ordered]@{
        target = 'win32-x64'
        version = $Version
        installer = [ordered]@{
            path = "$artifactDirectory/$($installers[0].Name)"
            size = $installers[0].Length
            sha256 = (Get-FileHash -LiteralPath $installers[0].FullName -Algorithm SHA256).Hash.ToLowerInvariant()
        }
        buildInfo = if (Test-Path -LiteralPath $buildInfo -PathType Leaf) { $buildInfo } else { $null }
    }
    $manifest | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $artifactManifest -Encoding utf8
    Write-Host "Verified installer and wrote $artifactManifest"
}

function Invoke-OfflinePackage {
    Write-Host '==> Packaging Windows x64 in intranet mode'
    $env:CINDY_EDITION = 'intranet'
    $env:CARGO_NET_OFFLINE = 'true'
    $env:GIT_LFS_SKIP_SMUDGE = '1'
    $env:npm_config_offline = 'true'
    if ($AllowUnsigned) {
        Remove-Item Env:CINDY_WIN_SIGN_CMD -ErrorAction SilentlyContinue
    } elseif ($Version -ne '0.0.0' -and !$env:CINDY_WIN_SIGN_CMD) {
        throw 'Set CINDY_WIN_SIGN_CMD for a versioned release, or explicitly pass -AllowUnsigned for internal testing.'
    }
    if ($Mode -eq 'OfflinePackage') {
        Invoke-Checked pnpm @('install', '--offline', '--frozen-lockfile', '--ignore-scripts')
    }
    Assert-PeFile $sqlite 10KB
    $electronManifest = & node -p "require('node:module').createRequire(require('node:path').resolve('apps/desktop/package.json')).resolve('electron/package.json')"
    if ($LASTEXITCODE -ne 0 -or !$electronManifest) { throw 'Cannot resolve the Desktop Electron package.' }
    Assert-PeFile (Join-Path (Split-Path -Parent $electronManifest) 'dist/electron.exe') 10KB
    Invoke-Checked node @('scripts/ensure-agent-binaries.mjs', '--platform=win32-x64')
    Invoke-Checked node @('scripts/ensure-dev-runtime-assets.mjs')
    $checkAndroid = @'
import { verifyInstalled } from './apps/desktop/scripts/ensure-android-platform-tools.mjs';
const result = verifyInstalled('win32-x64');
if (!result.ok) throw new Error('Prestage Android platform-tools: ' + result.reason);
'@
    $checkAndroid | & node --input-type=module -
    if ($LASTEXITCODE -ne 0) { throw 'Invalid Windows Android platform-tools snapshot.' }

    $stageArguments = @('scripts/intranet/stage-builtin-ghosts.mjs', '--plugins-dir', $PluginsDir)
    Invoke-Checked node $stageArguments
    Invoke-Checked node @('scripts/intranet/verify-seeds.cjs', 'apps/desktop/resources/builtin-ghosts')
    Invoke-Checked node @('scripts/intranet/check-intranet-gates.mjs', '--self-test')
    Invoke-Checked node @('scripts/intranet/check-intranet-gates.mjs', '--edition-verify', '.')
    $packageArguments = @('intranet:package:win', '--version', $Version)
    if ($AllowUnsigned) { $packageArguments += @('--allow-unsigned', '--no-sign') }
    Remove-Item -LiteralPath $artifactManifest -ErrorAction SilentlyContinue
    Invoke-Checked pnpm $packageArguments
    Write-ArtifactManifest
}

$environmentNames = @('CINDY_EDITION', 'CARGO_NET_OFFLINE', 'GIT_LFS_SKIP_SMUDGE', 'CINDY_WIN_SIGN_CMD', 'npm_config_offline')
$originalEnvironment = @{}
foreach ($name in $environmentNames) { $originalEnvironment[$name] = [Environment]::GetEnvironmentVariable($name) }
Push-Location -LiteralPath $repo
try {
    Invoke-Checked node @('-e', "if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('Use PowerShell on Windows with x64 Node.js');")
    $PluginsDir = [IO.Path]::GetFullPath($PluginsDir, $repo)
    if ($Mode -ne 'FetchOnly') {
        foreach ($plugin in @('dsh-acp', 'opencode-acp')) {
            $ghost = Join-Path $PluginsDir "$plugin/ghost.json"
            if (!(Test-Path -LiteralPath $ghost -PathType Leaf)) { throw "Missing reviewed plugin manifest: $ghost" }
        }
    }
    if ($Mode -ne 'OfflinePackage') { Invoke-Fetch }
    if ($Mode -ne 'FetchOnly') { Invoke-OfflinePackage }
} finally {
    Pop-Location
    foreach ($name in $environmentNames) { [Environment]::SetEnvironmentVariable($name, $originalEnvironment[$name]) }
}
