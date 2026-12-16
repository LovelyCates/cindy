import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mock, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { mergeCaseInsensitiveNoProxy, validateIntranetModelOrServiceUrl } from '../../../../../../packages/intranet-edition/src/contracts.ts';

const unused = 'data:text/javascript,export default function unused(){throw Error("unexpected mock usage")}';
const hooks = registerHooks({ resolve(specifier, context, next) {
  if (specifier === 'better-sqlite3') return { url: unused, shortCircuit: true };
  if (specifier === 'smol-toml') return { url: 'data:text/javascript,export const parse=()=>{throw Error("unexpected TOML")}', shortCircuit: true };
  if (specifier === '@cindy/model-providers') return { url: 'data:text/javascript,export const pickModelMetadata=()=>undefined,storedCustomProviderId=id=>id.replace(/^custom:/,""),parseModelsListResponse=()=>[],isLoopbackProviderUrl=()=>false,isOpenRouterModelsUrl=()=>false,copilotModelsUrl=()=>null,PROVIDER_MODEL_CATALOG=[],mergeModelMetadata=()=>undefined', shortCircuit: true };
  if (specifier.endsWith('/appSessionState.js')) return { url: 'data:text/javascript,export const activeOwnerScopeKey=()=>"",isAppSessionBoundaryPending=()=>false', shortCircuit: true };
  if (specifier.endsWith('/codexCatalogVersion.js')) return { url: 'data:text/javascript,export const codexCatalogVersion=()=>"fixture"', shortCircuit: true };
  if (specifier.endsWith('betterSqliteFactory.js')) return { url: 'data:text/javascript,export const resolveBetterSqliteNativeBinding=()=>undefined', shortCircuit: true };
  if (specifier.endsWith('sourceEnvironment.js')) return { url: 'data:text/javascript,export const localImportClaudeConfigDirectory=()=>undefined', shortCircuit: true };
  if (specifier.endsWith('theme-import/vscode.js')) return { url: 'data:text/javascript,export const stripJsonComments=x=>x', shortCircuit: true };
  if (specifier.endsWith('/providerErrors.js')) return { url: 'data:text/javascript,export const classifyProviderError=()=>({code:"UNKNOWN"}),providerNetworkErrorCode=()=>undefined', shortCircuit: true };
  if (specifier.endsWith('/ipc-errors.js')) return { url: 'data:text/javascript,export const createIpcError=(code,message)=>Object.assign(new Error(message),{code}),isIpcError=error=>Boolean(error.code)', shortCircuit: true };
  if (specifier.startsWith('.') && specifier.endsWith('.js') && context.parentURL?.startsWith('file:')) {
    const url = new URL(specifier.slice(0, -3) + '.ts', context.parentURL);
    if (existsSync(fileURLToPath(url))) return next(url.href, context);
  }
  return next(specifier, context);
} });
const { readLocalProviderSource } = await import('../../provider-import/local/sources.ts');
const { normalizeOpenCodeGoAdditionalTools } = await import('../../../../../../packages/model-compat/src/upstream/adapters/opencode-go-additional-tools.ts');
const { createProviderModelFetch } = await import('../providerModelFetchCore.ts');
const { createProviderModelRefreshCore } = await import('../../maker-ipc/providerModelRefreshCore.ts');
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

test('intranet model discovery validates supplied and derived URLs before dispatch and refuses redirects', async t => {
  const saved = process.env.CINDY_EDITION;
  process.env.CINDY_EDITION = 'intranet';
  t.after(() => { if (saved === undefined) delete process.env.CINDY_EDITION; else process.env.CINDY_EDITION = saved; });
  const outboundFetch = mock.fn<typeof fetch>(async () => new Response(null, {
    status: 302, headers: { location: 'https://public.example/v1/models' },
  }));
  const derive = mock.fn((baseUrl: string) => baseUrl + '/models');
  const { fetchProviderModels } = createProviderModelFetch({
    outboundFetch, deriveModelsDiscoveryUrl: derive, readGenericOAuthAccessToken: async () => null,
  });
  const spec = { agent: 'pi', baseUrl: 'http://model.corp/v1', apiKey: 'fixture-key' } as const;
  assert.equal((await fetchProviderModels({ ...spec, baseUrl: 'https://public.example' })).ok, false);
  assert.equal((await fetchProviderModels({ ...spec, modelsUrl: 'https://public.example/v1/models' })).ok, false);
  assert.equal(derive.mock.callCount(), 0);
  assert.equal(outboundFetch.mock.callCount(), 0);
  derive.mock.mockImplementationOnce(() => 'https://public.example/models');
  assert.equal((await fetchProviderModels(spec)).ok, false);
  assert.equal(outboundFetch.mock.callCount(), 0);
  assert.equal((await fetchProviderModels(spec)).ok, false);
  assert.equal(outboundFetch.mock.callCount(), 1);
  assert.equal(outboundFetch.mock.calls[0].arguments[1]?.redirect, 'manual');
});

test('intranet refresh rejects an unsafe stored models URL before starting rediscovery', async t => {
  const saved = process.env.CINDY_EDITION;
  process.env.CINDY_EDITION = 'intranet';
  t.after(() => { if (saved === undefined) delete process.env.CINDY_EDITION; else process.env.CINDY_EDITION = saved; });
  const rediscoverModels = mock.fn(async (_providerId: string) => null);
  const readCustomProvider = mock.fn(async (id: string) => ({
    id, name: 'Fixture', runtimes: { pi: {
      baseUrl: 'http://model.corp/v1', models: [], modelsUrl: 'https://public.example/models',
    } },
  }));
  const core = createProviderModelRefreshCore({ rediscoverModels, readCustomProvider,
    refreshBuiltinModels: async () => {}, requestModelsAutoRefresh: async () => {},
  }, { warn() {} });
  await assert.rejects(core.rediscover('custom:fixture'), { code: 'INVALID_PARAMS' });
  assert.deepEqual(readCustomProvider.mock.calls[0].arguments, ['fixture']);
  assert.equal(rediscoverModels.mock.callCount(), 0);
  readCustomProvider.mock.mockImplementationOnce(async id => ({
    id, name: 'Fixture', runtimes: { pi: { baseUrl: 'http://model.corp/v1', models: [], modelsUrl: 'http://model.corp/v1/models' } },
  }));
  assert.deepEqual(await core.rediscover('custom:fixture'), { ok: true });
  assert.equal(rediscoverModels.mock.callCount(), 1);
});

test('desktop preparation and local Codex app-server pass the three native disable flags', async () => {
  const desktop = await readFile(new URL('../codexSpawnConfigCore.ts', import.meta.url), 'utf8');
  const core = await readFile(new URL('../../../../../../packages/maker-core/src/agents/codex/index.ts', import.meta.url), 'utf8');
  for (const source of [desktop, core]) {
    for (const flag of ['check_for_update_on_startup=false', 'analytics.enabled=false', 'web_search="disabled"']) {
      assert.ok(source.includes(flag), flag);
    }
  }
  assert.match(core, /\.\.\.intranetCodexArgs\(\)/);
  assert.match(core, /\.\.\.intranetCodexArgs\(catalogArgs\)/);
});
