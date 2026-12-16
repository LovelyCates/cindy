import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';

const policyRoot = process.platform === 'win32' ? 'C:\\ProgramData\\CindyIntranet'
  : process.platform === 'darwin' ? '/Library/Application Support/CindyIntranet' : '/etc/cindy-intranet';

function verifyFile(root: string, name: string, expected: unknown): string {
  if (!/^[\w.-]+(?:\/[\w.-]+)*$/.test(name) || name.split('/').some(part => part === '..' || part === '.')) {
    throw new Error('INTRANET_PLUGIN_PATH_DENIED');
  }
  const file = join(root, name);
  if (!lstatSync(file).isFile() || realpathSync(file) !== join(realpathSync(root), name) ||
      createHash('sha256').update(readFileSync(file)).digest('hex') !== expected) {
    throw new Error('INTRANET_PLUGIN_DIGEST_DENIED');
  }
  return file;
}

export function pluginPolicyEnvironment(id: string, directory: string, entry: string, root = policyRoot,
  desktopSeeds?: Readonly<Record<string, string>>): Record<string, string> {
  const name = relative(resolve(directory), resolve(entry)).split(sep).join('/');
  // Windows desktop always verifies its bundled CLI adapters against the build manifest.
  // A leftover machine deployment file must not change their configuration source.
  if (desktopSeeds) {
    const entries = id === 'dsh-acp' ? ['worker.js', 'dsh-acp.js']
      : id === 'opencode-acp' ? ['worker.cjs', 'harness.cjs'] : [];
    const prefix = 'official/' + id + '/';
    if (!entries.includes(name) || !desktopSeeds[prefix + name] || !desktopSeeds[prefix + 'ghost.json']) {
      throw new Error('INTRANET_PLUGIN_NOT_APPROVED');
    }
    for (const [file, digest] of Object.entries(desktopSeeds)) {
      if (file.startsWith(prefix)) verifyFile(directory, file.slice(prefix.length), digest);
    }
    return { CINDY_LOCAL_CLI: id };
  }
  const policy = JSON.parse(readFileSync(join(root, 'plugin-policy.json'), 'utf8'));
  const plugin = policy?.plugins?.[id];
  if (policy?.version !== 1 || !Object.hasOwn(policy.plugins ?? {}, id) ||
      !Array.isArray(plugin?.entries) || !plugin.entries.includes(name) ||
      !Object.hasOwn(plugin.files ?? {}, name) || !Object.hasOwn(plugin.files, 'ghost.json')) {
    throw new Error('INTRANET_PLUGIN_NOT_APPROVED');
  }
  for (const [file, digest] of Object.entries(plugin.files)) verifyFile(directory, file, digest);
  if (JSON.parse(readFileSync(join(directory, 'ghost.json'), 'utf8')).id !== id) throw new Error('INTRANET_PLUGIN_ID_DENIED');
  const env: Record<string, string> = { CINDY_INTRANET_POLICY_DIR: root };
  if (policy.serviceCaSha256 !== undefined) {
    env.NODE_EXTRA_CA_CERTS = verifyFile(root, 'service-ca.pem', policy.serviceCaSha256);
  }
  return env;
}
