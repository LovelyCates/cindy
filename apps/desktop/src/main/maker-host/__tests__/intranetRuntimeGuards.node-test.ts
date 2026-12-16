import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { mergeCaseInsensitiveNoProxy, validateIntranetModelOrServiceUrl } from '../../../../../../packages/intranet-edition/src/contracts.ts';

const unused = 'data:text/javascript,export default function unused(){throw Error("unexpected mock usage")}';
const hooks = registerHooks({ resolve(specifier, context, next) {
  if (specifier === 'better-sqlite3') return { url: unused, shortCircuit: true };
  if (specifier === 'smol-toml') return { url: 'data:text/javascript,export const parse=()=>{throw Error("unexpected TOML")}', shortCircuit: true };
  if (specifier === '@cindy/model-providers') return { url: 'data:text/javascript,export const pickModelMetadata=()=>undefined', shortCircuit: true };
  if (specifier.endsWith('betterSqliteFactory.js')) return { url: 'data:text/javascript,export const resolveBetterSqliteNativeBinding=()=>undefined', shortCircuit: true };
  if (specifier.endsWith('sourceEnvironment.js')) return { url: 'data:text/javascript,export const localImportClaudeConfigDirectory=()=>undefined', shortCircuit: true };
  if (specifier.endsWith('theme-import/vscode.js')) return { url: 'data:text/javascript,export const stripJsonComments=x=>x', shortCircuit: true };
  if (specifier.startsWith('.') && specifier.endsWith('.js') && context.parentURL?.startsWith('file:')) {
    const url = new URL(specifier.slice(0, -3) + '.ts', context.parentURL);
    if (existsSync(fileURLToPath(url))) return next(url.href, context);
  }
  return next(specifier, context);
} });
const { readLocalProviderSource } = await import('../../provider-import/local/sources.ts');
const { normalizeOpenCodeGoAdditionalTools } = await import('../../../../../../packages/model-compat/src/upstream/adapters/opencode-go-additional-tools.ts');
hooks.deregister();

test('URL policy rejects public and ambiguous targets without emitting any transport side effects', () => {
  for (const target of ['https://openai.com/v1', 'http://169.254.169.254/token', 'http://0x7f000001',
    'https://model.corp@outside.test/v1', 'https://model.corp.outside.test/v1', '//model.corp/v1']) {
    assert.equal(validateIntranetModelOrServiceUrl(target).ok, false, target);
  }
  for (const target of ['http://10.70.1.5/v1', 'https://ai.internal/v1', 'http://127.0.0.1:5000/v1']) {
    assert.equal(validateIntranetModelOrServiceUrl(target).ok, true, target);
  }
});

test('NO_PROXY merges both cases, drops wildcard, and preserves required loopback', () => {
  assert.deepEqual(mergeCaseInsensitiveNoProxy({ NO_PROXY: 'model.corp,*', no_proxy: 'MODEL.CORP,cache.corp' }, ['10.0.0.2']),
    { NO_PROXY: 'model.corp,cache.corp,localhost,127.0.0.1,::1,10.0.0.2', no_proxy: 'model.corp,cache.corp,localhost,127.0.0.1,::1,10.0.0.2' });
});

test('OpenCode local import only returns explicit internal API endpoints', async () => {
  const home = await mkdtemp(join(tmpdir(), 'cindy-intranet-import-'));
  try {
    const config = join(home, '.config', 'opencode');
    await mkdir(config, { recursive: true });
    const options = (baseURL?: string) => ({ options: { apiKey: 'fixture-key', baseURL }, npm: '@ai-sdk/openai-compatible' });
    await writeFile(join(config, 'opencode.json'), JSON.stringify({ provider: {
      openai: options(), public: options('https://outside.test/v1'), internal: options('http://10.20.30.40/v1'),
    } }));
    const result = await readLocalProviderSource('opencode', { home, platform: 'win32', env: { CINDY_EDITION: 'intranet' } });
    assert.equal(result.issue, undefined);
    assert.deepEqual(result.entries.map(entry => [entry.ref, entry.endpoints[0]?.baseUrl]), [['internal', 'http://10.20.30.40/v1']]);
  } finally { await rm(home, { recursive: true, force: true }); }
});

test('model adapter accepts internal gateways and retains public edition matching', () => {
  const body = { input: [{ type: 'additional_tools', tools: [{ type: 'function', name: 'fixture' }] }] };
  const saved = process.env.CINDY_EDITION;
  try {
    process.env.CINDY_EDITION = 'intranet';
    assert.deepEqual(normalizeOpenCodeGoAdditionalTools(body, 'https://model.corp/api/responses'), { input: [], tools: body.input[0].tools });
    assert.equal(normalizeOpenCodeGoAdditionalTools(body, 'https://outside.test/v1/responses'), body);
  } finally { if (saved === undefined) delete process.env.CINDY_EDITION; else process.env.CINDY_EDITION = saved; }
});
