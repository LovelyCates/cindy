import { defineConfig, type ConfigEnv, type Plugin, type UserConfig } from 'vite';
import main from './vite.main.config';
import preload from './vite.preload.config';
import ghostPreload from './vite.ghost-preload.config';
import renderer from './vite.renderer.config';
import capture from './vite.capture.config';

type ForgeConfigEnv = ConfigEnv & { forgeConfigSelf?: { entry?: string; name?: string } };
const sidecarName = 'cindy-main-provider-models-sidecar';
const emptyCatalog = { schemaVersion: 1, generatedAt: '1970-01-01T00:00:00.000Z', source: 'intranet', providers: {} };

export default defineConfig(async (env: ForgeConfigEnv): Promise<UserConfig> => {
  const target = env.forgeConfigSelf;
  const entry = target?.entry?.replaceAll('\\', '/');
  const base = target?.name === 'main_window' ? renderer
    : target?.name === 'desktop_capture' ? capture
    : entry?.endsWith('/ghostPreload.ts') || entry?.endsWith('/ghostPagePreload.ts') ? ghostPreload
    : !target || entry?.endsWith('src/intranet/index.ts') ? main
    : entry ? preload : undefined;
  if (!base) throw new Error('[intranet] Unknown Forge Vite target: ' + JSON.stringify(target));
  const config: UserConfig = await (typeof base === 'function' ? base(env) : base);
  const define = {
    ...config.define,
    __CINDY_INTRANET_EDITION__: 'true',
    'import.meta.env.VITE_CINDY_EDITION': JSON.stringify('intranet'),
    'import.meta.env.VITE_ENDPOINT_MANIFEST_BASE_URL': JSON.stringify(''),
    'import.meta.env.VITE_ENDPOINT_MANIFEST_PEER_BASE_URL': JSON.stringify(''),
    'process.env.XDT_LOG_UPLOAD_TARGET': JSON.stringify(''),
    'process.env.TRIAGE_BOT_TOKEN': JSON.stringify(''),
    'process.env.XDT_FILO_GOOGLE_CLIENT_ID': JSON.stringify(''),
    'process.env.XDT_FILO_GOOGLE_CLIENT_SECRET': JSON.stringify(''),
  };
  if (base !== main) return { ...config, define };
  const plugins = config.plugins ?? [];
  if (plugins.filter(plugin => plugin && !Array.isArray(plugin) && typeof plugin === 'object' && 'name' in plugin && plugin.name === sidecarName).length !== 1) {
    throw new Error('[intranet] Expected exactly one upstream provider catalog sidecar emitter');
  }
  return {
    ...config,
    define,
    plugins: plugins.map(plugin => {
      if (!plugin || Array.isArray(plugin) || !('name' in plugin) || plugin.name !== sidecarName) return plugin;
      return {
        ...plugin,
        load(id, options) {
          if (env.command === 'serve' && id === '\0cindy-main-provider-models') {
            return 'export default ' + JSON.stringify(emptyCatalog);
          }
          const hook = plugin.load;
          if (typeof hook !== 'function') throw new Error('[intranet] Unexpected upstream catalog load hook');
          return hook.call(this, id, options);
        },
        generateBundle() {
          this.emitFile({ type: 'asset', fileName: 'catalog/provider-models.json', source: JSON.stringify(emptyCatalog) });
        },
      } satisfies Plugin;
    }),
  };
});
