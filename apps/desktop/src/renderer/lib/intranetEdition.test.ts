/**
 * Runs under both runners:
 *   node --test apps/desktop/src/renderer/lib/intranetEdition.test.ts
 *   vitest (picked up by the desktop `src/renderer/**\/*.test.ts` glob)
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
// @ts-ignore TS5097: Node's type stripping needs the explicit .ts extension.
import * as edition from './intranetEdition.ts';

const isVitest = Boolean(process.env.VITEST);
const runner = (isVitest ? await import('vitest') : await import('node:test')) as unknown as typeof import('node:test');
const { describe, it, afterEach } = runner;

afterEach(() => edition.setRendererIntranetEditionForTest(undefined));

describe('isRendererIntranetEdition', () => {
  it('is off by default and honours the injected flags', () => {
    assert.equal(edition.isRendererIntranetEdition(), false);
    edition.setRendererIntranetEditionForTest(true);
    assert.equal(edition.isRendererIntranetEdition(), true);
    edition.setRendererIntranetEditionForTest(undefined);
    (globalThis as Record<string, unknown>).__CINDY_INTRANET_EDITION_TEST__ = true;
    try {
      assert.equal(edition.isRendererIntranetEdition(), true);
    } finally {
      delete (globalThis as Record<string, unknown>).__CINDY_INTRANET_EDITION_TEST__;
    }
    assert.equal(edition.isRendererIntranetEdition(), false);
  });
});

describe('validateIntranetModelOrServiceUrl', () => {
  const ok = (url: string) => edition.validateIntranetModelOrServiceUrl(url).ok;
  const code = (url: string) => {
    const r = edition.validateIntranetModelOrServiceUrl(url);
    return r.ok ? 'OK' : r.code;
  };
  it('accepts intranet, private and loopback targets', () => {
    for (const url of [
      'https://llm.corp.internal/v1', 'http://10.24.8.9:8080/v1', 'https://192.168.1.5/v1',
      'http://localhost:11434', 'http://[::1]:8000', 'https://[fd24:8::1]/v1', 'http://127.0.0.1:1234/v1',
    ]) assert.equal(ok(url), true, url);
  });
  it('rejects public, ambiguous and malformed targets', () => {
    const cases: Record<string, string> = {
      'https://api.openai.com/v1': 'DOMAIN_DENIED',
      'https://10.0.0.1.evil.com': 'DOMAIN_DENIED',
      'https://notml.example': 'DOMAIN_DENIED',
      'http://8.8.8.8': 'PUBLIC_OR_RESERVED_IP',
      'https://169.254.169.254': 'PUBLIC_OR_RESERVED_IP',
      'http://2130706433': 'AMBIGUOUS_IP',
      'http://0177.0.0.1': 'AMBIGUOUS_IP',
      'https://0x7f000001': 'AMBIGUOUS_IP',
      'http://[::ffff:8.8.8.8]': 'IPV6_DENIED',
      'https://[64:ff9b::808:808]': 'IPV6_DENIED',
      'https://user:pw@llm.corp.internal': 'USERINFO_FORBIDDEN',
      'https://llm.corp.internal\\@evil.test': 'MALFORMED_CHARS',
      '//evil.test/path': 'PROTOCOL_RELATIVE',
      'ftp://llm.corp.internal': 'SCHEME_DENIED',
      '': 'EMPTY_URL',
    };
    for (const [url, expected] of Object.entries(cases)) assert.equal(code(url), expected, url);
  });
});

describe('intranetProviderUrlsRejection', () => {
  it('is inert outside the intranet edition', () => {
    assert.equal(edition.intranetProviderUrlsRejection(['https://api.openai.com/v1']), null);
  });
  it('returns the friendly message for public URLs and ignores empty entries', () => {
    edition.setRendererIntranetEditionForTest(true);
    assert.equal(
      edition.intranetProviderUrlsRejection(['https://api.openai.com/v1']),
      '内源版仅支持接入内网模型地址，未发起网络请求',
    );
    assert.match(edition.intranetProviderUrlsRejection(['https://llm.corp.internal', 'https://x.example'], 'en') ?? '', /intranet/i);
    assert.equal(edition.intranetProviderUrlsRejection(['', undefined, 'https://llm.corp.internal/v1']), null);
  });
});

describe('provider filtering', () => {
  it('keeps everything when the edition is off', () => {
    const presets = [{ id: 'openai' }, { id: 'vllm' }];
    assert.deepEqual(edition.filterIntranetPresets(presets), presets);
  });
  it('keeps only self-hosted presets and strips commercial/subscription providers', () => {
    edition.setRendererIntranetEditionForTest(true);
    assert.deepEqual(
      edition.filterIntranetPresets([{ id: 'openrouter' }, { id: 'vllm' }, { id: 'opencode-go' }, { id: 'litellm' }]),
      [{ id: 'vllm' }, { id: 'litellm' }],
    );
    const views = [
      { id: 'openai' }, { id: 'xd' }, { id: 'custom-corp-llm' },
      { id: 'pooled', subscriptionPool: 'openai' }, { id: 'sub', access: { kind: 'subscription' } },
    ];
    assert.deepEqual(edition.filterIntranetProviderViews(views).map((v) => v.id), ['custom-corp-llm']);
    assert.equal(edition.isPublicCommercialProviderId('OpenRouter'), true);
    assert.equal(edition.isPublicCommercialProviderId('custom-corp-llm'), false);
  });
  it('filters local-import drafts that point at public endpoints', () => {
    const items = [
      { id: 'a', endpoints: [{ baseUrl: 'https://llm.corp.internal/v1' }] },
      { id: 'b', endpoints: [{ baseUrl: 'https://api.anthropic.com' }] },
      { id: 'c', endpoints: [{ baseUrl: '' }] },
    ];
    assert.equal(edition.filterIntranetImportItems(items).filtered, 0);
    edition.setRendererIntranetEditionForTest(true);
    const result = edition.filterIntranetImportItems(items);
    assert.deepEqual(result.kept.map((i) => i.id), ['a', 'c']);
    assert.equal(result.filtered, 1);
  });
});

describe('UI gating and asset URLs', () => {
  it('hides cloud settings tabs only in the intranet edition', () => {
    assert.equal(edition.isIntranetHiddenSettingsTab('billing'), false);
    edition.setRendererIntranetEditionForTest(true);
    for (const tab of ['billing', 'shared-tasks', 'im-bot', 'feishu-bot', 'slack-bot', 'tina']) assert.equal(edition.isIntranetHiddenSettingsTab(tab), true, tab);
    assert.equal(edition.isIntranetHiddenSettingsTab('providers'), false);
  });
  it('only lets intranet avatar URLs through in the intranet edition', () => {
    assert.equal(edition.isIntranetAllowedAssetUrl('https://cdn.example.com/a.png'), true);
    edition.setRendererIntranetEditionForTest(true);
    assert.equal(edition.isIntranetAllowedAssetUrl('https://cdn.example.com/a.png'), false);
    assert.equal(edition.isIntranetAllowedAssetUrl('https://assets.corp.internal/a.png'), true);
    assert.equal(edition.isIntranetAllowedAssetUrl('data:image/png;base64,AAAA'), true);
    assert.equal(edition.isIntranetAllowedAssetUrl(undefined), false);
  });
});

it('blocks the vendored draw.io viewer before it reads any asset configuration', () => {
  const script = readFileSync(new URL('../vendor/drawio/viewer-static.min.js', import.meta.url), 'utf8');
  const window = new Proxy({}, { get() { assert.fail('The viewer initialized in intranet mode'); } });
  const document = { documentElement: { dataset: { cindyEdition: 'intranet' } } };
  assert.throws(() => runInNewContext(script, { document, window }), /viewer is unavailable in the intranet edition/);
});
