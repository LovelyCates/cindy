import { afterEach, expect, it, vi } from 'vitest';
import { createLiziMcpProviders } from '@cindy/mcps';
import type { SettingsReader } from '../settings-reader.js';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

const externalTools = ['feishu_bot', 'wechat', 'slack', 'ssh'];
it.each(['intranet', 'standard'])('builtin external tools follow the %s edition', async edition => {
  vi.stubEnv('CINDY_EDITION', edition);
  const { PluginRegistry } = await import('../plugin-registry.js');
  const { BUILTIN_LIZI_MCP_IDS } = await import('../builtin-plugins.js');
  const registry = new PluginRegistry({ settingsReader: {
    readGlobalPluginSetting: () => true,
    readProjectPluginSetting: () => true,
  } as unknown as SettingsReader });
  const providers = createLiziMcpProviders({
    enabled: BUILTIN_LIZI_MCP_IDS, feishuBot: {} as never, wechatBot: {} as never, slackHook: {} as never, ssh: {} as never,
  }).map(p => p.name);
  for (const dir of [undefined, '/project']) {
    for (const includeHidden of [false, true]) {
      const ids = (await registry.listPlugins(dir, includeHidden)).map(p => p.id);
      expect(ids).toContain('docs');
      for (const id of externalTools) {
        expect(ids.includes(id)).toBe(edition !== 'intranet');
        expect(registry.isEnabled(id, dir)).toBe(edition !== 'intranet');
        expect((await registry.getEnableState(id, dir)).effectiveEnabled).toBe(edition !== 'intranet');
        expect(providers.some(name => name === 'cindy_' + id)).toBe(edition !== 'intranet');
        if (edition === 'intranet') {
          expect(await registry.setEnabled(id, true)).toBe(false);
          expect(await registry.setProjectEnabled(id, '/project', true)).toBe(false);
        }
      }
    }
  }
});
