import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { cliChoices, localCliEnvironment, saveCliChoice } from '../localIntranetCli.js';

it.skipIf(process.platform !== 'win32')('pins a version by path across launches without falling back when removed', () => {
  const root = mkdtempSync(join(tmpdir(), 'Cindy versions '));
  try {
    const versions = ['v1', 'v2', 'desktop'].map(v => join(root, v));
    const paths = versions.map(dir => {
      mkdirSync(dir);
      const exe = join(dir, 'opencode.exe');
      writeFileSync(exe, '');
      return exe;
    });
    mkdirSync(join(versions[2]!, 'resources'));
    writeFileSync(join(versions[2]!, 'resources', 'app.asar'), '');
    const env = { PATH: versions.join(';') };
    const scan = () => cliChoices('opencode-acp', env, root, true);
    expect(scan().choices.map(item => item.file)).toEqual(paths.slice(0, 2));
    expect(scan().binary).toBe(paths[0]);
    expect(() => saveCliChoice('opencode-acp', paths[2]!, root)).toThrow();
    saveCliChoice('opencode-acp', paths[1]!, root);
    expect(localCliEnvironment('opencode-acp', env, root).CINDY_LOCAL_CLI_BINARY).toBe(paths[1]);
    rmSync(paths[1]!);
    expect(scan().binary).toBe('');
    expect(scan().selected).toBe(paths[1]);
    saveCliChoice('opencode-acp', '', root);
    expect(scan().binary).toBe(paths[0]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it.skipIf(process.platform !== 'win32')('finds npm engines without adding the project or inherited secrets to the CLI environment', () => {
  const root = mkdtempSync(join(tmpdir(), 'Cindy 本机 CLI '));
  try {
    const dir = join(root, 'npm');
    const bin = join(dir, 'node_modules', 'opencode-ai', 'bin');
    mkdirSync(bin, { recursive: true });
    for (const file of ['dsh.cmd', 'opencode.cmd', 'node.exe']) writeFileSync(join(dir, file), '');
    writeFileSync(join(bin, 'opencode.exe'), '');
    const env = { APPDATA: root, PATH: '.;relative;\\\\host\\bin;' + dir, OPENAI_API_KEY: 'ignored' };
    const dsh = localCliEnvironment('dsh-acp', env, root);
    expect(dsh.CINDY_LOCAL_CLI_BINARY).toBe(join(dir, 'dsh.cmd'));
    expect(dsh.CINDY_LOCAL_CLI_NODE_DIR).toBe(dir);
    expect(dsh).not.toHaveProperty('OPENAI_API_KEY');
    expect(localCliEnvironment('opencode-acp', env, root).CINDY_LOCAL_CLI_BINARY).toBe(join(bin, 'opencode.exe'));
    expect(localCliEnvironment('opencode-acp', { PATH: '.' }, root).CINDY_LOCAL_CLI_BINARY).toBe('');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
