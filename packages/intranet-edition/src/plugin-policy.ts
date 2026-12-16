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

export function pluginPolicyEnvironment(id: string, directory: string, entry: string, root = policyRoot): Record<string, string> {
  const policy = JSON.parse(readFileSync(join(root, 'plugin-policy.json'), 'utf8'));
  const name = relative(resolve(directory), resolve(entry)).split(sep).join('/');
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
