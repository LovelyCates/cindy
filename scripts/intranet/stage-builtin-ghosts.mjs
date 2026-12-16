import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, lstat, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const repo = fileURLToPath(new URL('../../', import.meta.url));
const required = ['dsh-acp', 'opencode-acp'];
const optional = new Set(['cindy-gitlab', 'cindy-mermaid']);
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

async function copyReviewedTree(source, destination, relative, hashes) {
  const stat = await lstat(source);
  if (stat.isSymbolicLink()) throw new Error('Plugin seed contains a link: ' + relative);
  if (stat.isDirectory()) {
    await mkdir(destination);
    const names = (await readdir(source)).sort();
    const folded = new Set();
    for (const name of names) {
      const key = name.normalize('NFC').toLowerCase();
      if (folded.has(key) || /[<>:"/|?*]/.test(name) || name.includes(String.fromCharCode(92)) || /[. ]$/.test(name)
          || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:[.]|$)/i.test(name)) {
        throw new Error('Invalid portable seed path: ' + relative + '/' + name);
      }
      folded.add(key);
      if (['.git', '.env', 'node_modules'].includes(key) || key.startsWith('.env.')) {
        throw new Error('Private or generated seed content: ' + relative + '/' + name);
      }
      await copyReviewedTree(path.join(source, name), path.join(destination, name), relative + '/' + name, hashes);
    }
    return;
  }
  if (!stat.isFile()) throw new Error('Plugin seed contains a non-regular file: ' + relative);
  const bytes = await readFile(source);
  if (bytes.subarray(0, 64).toString().startsWith('version https://git-lfs.github.com/spec/v1')) {
    throw new Error('Plugin seed contains an LFS pointer: ' + relative);
  }
  await writeFile(destination, bytes, { flag: 'wx', mode: stat.mode & 0o777 });
  hashes[relative] = sha256(bytes);
}

export async function stageBuiltinGhosts({ pluginsDir, destination, include = [] }) {
  for (const id of include) if (!optional.has(id)) throw new Error('Unapproved optional plugin: ' + id);
  const ids = [...new Set([...required, ...include])].sort();
  const parent = path.dirname(destination);
  await mkdir(parent, { recursive: true });
  const workspace = await mkdtemp(path.join(parent, '.intranet-seeds-'));
  const staged = path.join(workspace, 'builtin-ghosts');
  const previous = path.join(workspace, 'previous');
  const hashes = Object.create(null);
  let preserveBackup = false;
  try {
    await mkdir(path.join(staged, 'official'), { recursive: true });
    for (const id of ids) {
      const source = path.join(pluginsDir, id);
      await copyReviewedTree(source, path.join(staged, 'official', id), 'official/' + id, hashes);
      const manifest = JSON.parse(await readFile(path.join(staged, 'official', id, 'ghost.json'), 'utf8'));
      if (manifest.id !== id) throw new Error('Plugin manifest ID does not match its approved directory: ' + id);
    }
    const provisioning = JSON.stringify({ ghosts: Object.fromEntries(ids.map(id => [id, { audience: 'all' }])) }, null, 2) + '\n';
    for (const relative of ['provisioning.json', 'official/provisioning.json']) {
      await writeFile(path.join(staged, relative), provisioning, { flag: 'wx' });
      hashes[relative] = sha256(provisioning);
    }
    await writeFile(path.join(staged, 'sha256.json'), JSON.stringify({ algorithm: 'sha256', files: hashes }, null, 2) + '\n');
    const old = await lstat(destination).catch(error => {
      if (error.code !== 'ENOENT') throw error;
      return null;
    });
    if (old && !old.isDirectory()) throw new Error('Existing seed destination is not a directory: ' + destination);
    if (old) await rename(destination, previous);
    try {
      await rename(staged, destination);
    } catch (error) {
      if (old) {
        preserveBackup = true;
        await rename(previous, destination);
        preserveBackup = false;
      }
      throw error;
    }
    return { ids, files: Object.keys(hashes).length, destination };
  } finally {
    if (!preserveBackup) await rm(workspace, { recursive: true, force: true });
  }
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  try {
    const { values } = parseArgs({ options: { 'plugins-dir': { type: 'string' }, include: { type: 'string', multiple: true } } });
    const result = await stageBuiltinGhosts({
      pluginsDir: values['plugins-dir'] ? path.resolve(values['plugins-dir']) : path.resolve(repo, '../cindy-official-plugins'),
      destination: path.join(repo, 'apps/desktop/resources/builtin-ghosts'),
      include: values.include,
    });
    console.log(JSON.stringify(result, null, 2));
  } catch (error) {
    console.error('[intranet seed] ' + error.message);
    process.exitCode = 1;
  }
}
