const { files } = require('./approved-seeds.json');
const plugins = {};
for (const [id, entries] of Object.entries({
  'dsh-acp': ['worker.js', 'dsh-acp.js'],
  'opencode-acp': ['worker.cjs', 'harness.cjs'],
})) {
  const prefix = 'official/' + id + '/';
  plugins[id] = { entries, files: Object.fromEntries(Object.entries(files)
    .filter(([name]) => name.startsWith(prefix) && (name.endsWith('.js') || name.endsWith('.cjs') || name.endsWith('.mjs') || name.endsWith('/ghost.json')))
    .map(([name, hash]) => [name.slice(prefix.length), hash])) };
}
console.log(JSON.stringify({ version: 1, plugins }, null, 2));
