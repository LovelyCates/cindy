// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { BuiltinToolsSection } from '../BuiltinToolsSection';

vi.mock('react-i18next', () => {
  const t = (key: string) => key;
  return { useTranslation: () => ({ t }) };
});
vi.mock('@/lib/recentWorkdirsStore', () => ({
  recentWorkdirsStore: { subscribe: () => () => {}, get: () => null, ensure: async () => {} },
}));

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it('omits external tool switches from intranet settings', async () => {
  vi.stubEnv('CINDY_EDITION', 'intranet');
  const { PluginRegistry } = await import('../../../../main/maker-host/plugins/plugin-registry');
  const registry = new PluginRegistry({ settingsReader: {
    readGlobalPluginSetting: () => undefined,
    readProjectPluginSetting: () => undefined,
  } as never });
  vi.stubGlobal('electronAPI', { maker: { plugins: {
    list: (dir?: string) => registry.listPlugins(dir),
  } } });
  render(<BuiltinToolsSection />);
  await screen.findByText('settings.builtinTools.plugins.docs.name');
  for (const id of ['browser', 'collab']) {
    expect(screen.getByText(`settings.builtinTools.plugins.${id}.name`)).toBeTruthy();
  }
  expect(screen.queryAllByText(/plugins\.(feishu_bot|wechat|slack|ssh)\./)).toHaveLength(0);
});
