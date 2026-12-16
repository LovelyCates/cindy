import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { win32 as path } from 'node:path';
import { atomicWriteFileSync } from '../utils/atomicWriteFile.js';

type Candidate = { file: string; source: string; version?: string };
const local = (file: string) => /^[a-z]:[\\/]/i.test(file) && !/["%&|<>^!\r\n]/.test(file);
function isFile(file: string): boolean {
  try { return statSync(file).isFile(); } catch { return false; }
}

function cliName(id: string) {
  if (id === 'dsh-acp') return 'dsh';
  if (id === 'opencode-acp') return 'opencode';
  throw new Error('不支持的执行引擎');
}

function allowed(cli: string, file: string) {
  if (!local(file) || !isFile(file)) return false;
  const name = path.basename(file).toLowerCase();
  if (cli === 'opencode' && name === 'opencode.exe' && isFile(path.join(path.dirname(file), 'resources', 'app.asar'))) return false;
  return [cli + '.cmd', cli + '.exe', cli + '-cli.exe'].includes(name);
}

function desktopInstalls(cli: string, root?: string): Candidate[] {
  if (!root || process.platform !== 'win32') return [];
  const guid = cli === 'dsh' ? '1bf39983-50d0-5fe0-9ef4-cece76f67c5e' : 'd074f30d-5f88-5885-b075-be1348cc7676';
  const found: Candidate[] = [];
  for (const hive of ['HKCU', 'HKLM']) {
    try {
      const key = hive + '\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\' + guid;
      const data = execFileSync(path.join(root, 'System32', 'reg.exe'), ['query', key],
        { windowsHide: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 1500 });
      const value = (name: string) => data.match(new RegExp('^\\s*' + name + '\\s+REG_SZ\\s+(.+)$', 'im'))?.[1].trim();
      const icon = value('DisplayIcon')?.replace(/,\d+$/, '').replace(/^"|"$/g, '');
      const dir = value('InstallLocation') || (icon && path.dirname(icon));
      if (!dir || !local(dir)) continue;
      for (const bin of cli === 'dsh' ? ['resources/runtime/cli/bin/dsh.cmd'] : ['opencode-cli.exe', 'resources/opencode-cli.exe']) {
        found.push({ file: path.join(dir, bin), source: '桌面版内置 CLI', version: value('DisplayVersion') });
      }
    } catch { /* Not registered in this hive. */ }
  }
  return found;
}

function version(file: string): string | undefined {
  try {
    const dir = path.dirname(file);
    const manifest = file.endsWith('.cmd') ? path.join(dir, 'node_modules', '@deepseek-ai', 'dsh', 'package.json')
      : path.join(dir, '..', 'package.json');
    if (statSync(manifest).size > 128 * 1024) return;
    const pkg = JSON.parse(readFileSync(manifest, 'utf8'));
    if (['opencode-ai', '@deepseek-ai/dsh'].includes(pkg.name) && typeof pkg.version === 'string') return pkg.version;
  } catch { /* Standalone binaries report their version on activation. */ }
}

export function cliChoices(id: string, env: NodeJS.ProcessEnv, userData: string, includeExtras = false) {
  const cli = cliName(id);
  const home = path.join(userData, 'local-engines', cli);
  const pref = path.join(userData, 'local-engines', cli + '-selection.json');
  let selected = '';
  try {
    const saved = JSON.parse(readFileSync(pref, 'utf8'));
    if (typeof saved.file !== 'string') throw new Error('无效的 CLI 选择');
    selected = saved.file;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  const dirs = [...new Set([
    ...(env.PATH ?? env.Path ?? '').split(';'),
    env.APPDATA && path.join(env.APPDATA, 'npm'),
    env.USERPROFILE && path.join(env.USERPROFILE, '.opencode', 'bin'),
    env.USERPROFILE && path.join(env.USERPROFILE, '.local', 'bin'),
    env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'pnpm'),
    env.ProgramFiles && path.join(env.ProgramFiles, 'nodejs'),
  ].filter((dir): dir is string => !!dir && local(dir)))];
  const choices: Candidate[] = [];
  const add = (file: string, source: string, label?: string) => {
    if (choices.some(item => item.file.toLowerCase() === file.toLowerCase()) || !allowed(cli, file)) return;
    choices.push({ file, source, version: label ?? (includeExtras ? version(file) : undefined) });
  };
  const npmBin = (dir: string) => path.join(dir, 'node_modules', 'opencode-ai', 'bin', 'opencode.exe');
  for (const dir of dirs) {
    add(path.join(dir, cli + '.exe'), '本机 CLI');
    if (cli === 'opencode') add(npmBin(dir), 'npm');
  }
  for (const dir of dirs) {
    if (cli === 'opencode' && isFile(npmBin(dir))) continue;
    add(path.join(dir, cli + '.cmd'), isFile(path.join(dir, 'node_modules', '@deepseek-ai', 'dsh', 'package.json')) ? 'npm' : '命令行');
  }
  if (includeExtras || (!choices.length && !selected)) {
    for (const item of desktopInstalls(cli, env.SystemRoot)) add(item.file, item.source, item.version);
  }
  const automatic = choices[0]?.file ?? '';
  // Version switch staging directories are opt-in, never an automatic fallback.
  if (includeExtras && cli === 'opencode' && env.LOCALAPPDATA) {
    const base = path.join(env.LOCALAPPDATA, 'OpenCodeVersionSwitch');
    try {
      for (const dir of readdirSync(base, { withFileTypes: true })) {
        if (dir.isDirectory()) add(npmBin(path.join(base, dir.name, 'cli-stage')), '版本切换工具副本');
      }
    } catch { /* optional */ }
  }
  if (selected) add(selected, '手动选择');
  const binary = selected ? (allowed(cli, selected) ? selected : '') : automatic;
  return { choices, automatic, selected, binary, pref, home, dirs };
}

export function saveCliChoice(id: string, file: string, userData: string) {
  if (file && !allowed(cliName(id), file)) throw new Error('请选择本机对应的 CLI 程序，不能选择桌面图标或安装器。');
  atomicWriteFileSync(path.join(userData, 'local-engines', cliName(id) + '-selection.json'), JSON.stringify({ file }));
}

export function localCliEnvironment(id: string, env: NodeJS.ProcessEnv, userData: string): Record<string, string> {
  const { home, dirs, binary } = cliChoices(id, env, userData);
  const nodeDir = dirs.find(dir => isFile(path.join(dir, 'node.exe')));
  mkdirSync(home, { recursive: true });
  return {
    CINDY_LOCAL_CLI_HOME: home,
    CINDY_LOCAL_CLI_BINARY: binary,
    CINDY_LOCAL_CLI_PROFILE: env.USERPROFILE || env.HOME || '',
    ...Object.fromEntries((id === 'dsh-acp' ? ['DSH_HOME'] :
      ['XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_STATE_HOME', 'XDG_CACHE_HOME', 'OPENCODE_CONFIG'])
      .filter(key => env[key] && local(env[key]!))
      .map(key => ['CINDY_LOCAL_CLI_' + key, env[key]!])),

    CINDY_LOCAL_CLI_NODE_DIR: nodeDir ?? '',
  };
}
