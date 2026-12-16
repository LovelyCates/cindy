import { pluginPolicyEnvironment } from '@cindy/intranet-edition/plugin-policy';
import { isIntranetEdition, mergeCaseInsensitiveNoProxy } from '@cindy/intranet-edition/contracts';
import {
  CINDY_CLI_PROXY_BRIDGE_ENV_KEY,
  hasProxyEnvConfig,
  stripInheritedCliProxyBridgeEnv,
} from '@cindy/anthropic-compat-proxy';
import { app, utilityProcess } from 'electron';
import seeds from '../../../../../scripts/intranet/approved-seeds.json';
import { localCliEnvironment } from './localIntranetCli.js';
import { ensureCliProxyBridge } from '../maker-host/cli-proxy-bridge.js';
import { resolveDesktopOutboundProxy } from '../maker-host/outbound-proxy-resolver.js';
import { toolchainThreadCapEnv } from '../maker-host/toolchain-thread-cap.js';
import {
  adaptPluginNodeProcess,
  applyHarnessModelEnv,
  mergeMissingEnv,
  pluginNodeEnvironment,
  resolvePluginProcessCwd,
} from './nodeRuntimeProcessAdapter.js';
import path from 'node:path';
import { GHOST_NODE_CHILD_MODE_FLAG } from '../../shared/ghost.js';
import { GhostNodeRuntimeBroker as SharedGhostNodeRuntimeBroker } from './nodeRuntimeBroker.js';
import type { GhostNodeRuntimeBrokerDeps as SharedBrokerDeps, NodeWorkerProcess,
  NodeWorkerStartupObservation, NodeWorkerStartupState, ResolvePluginChildExtraEnv } from './nodeRuntimeBroker.js';
export type { NodeWorkerProcess, NodeWorkerStartupObservation, NodeWorkerStartupState,
  NodeWorkerStartupStage, NodeRuntimeObservedMainWindowState, NodeRuntimeObservedScreenState,
  NodeRuntimeStartAttemptContext } from './nodeRuntimeBroker.js';
export type GhostNodeRuntimeBrokerDeps = Omit<SharedBrokerDeps, 'spawnProcess' | 'spawnChildProcess'> &
  Partial<Pick<SharedBrokerDeps, 'spawnProcess' | 'spawnChildProcess'>>;
type UtilityFork = typeof utilityProcess.fork;

function desktopPluginEnvironment(
  ghostId: string,
  inheritEnv: boolean,
  harnessProxy?: string,
): NodeJS.ProcessEnv {
  const hostEnv: NodeJS.ProcessEnv = { ...process.env };
  stripInheritedCliProxyBridgeEnv(hostEnv);
  const env = pluginNodeEnvironment(ghostId, hostEnv, inheritEnv);
  if (inheritEnv && (!harnessProxy || hasProxyEnvConfig(hostEnv))) return env;
  const endpoints: NodeJS.ProcessEnv = {};
  const exclusions: NodeJS.ProcessEnv = {};
  const loopback = ['localhost', '127.0.0.1', '::1'];
  for (const key of ['no_proxy', 'NO_PROXY']) {
    const value = hostEnv[key];
    if (!value) continue;
    const entries = value.split(/[,\t ]+/).filter(Boolean);
    if (!entries.every(entry => /^[a-z0-9_.*:[\]-]+(?:\/\d{1,3})?$/i.test(entry))) return env;
    exclusions[key] = [...new Set([...entries, ...loopback])].join(',');
  }
  for (const name of ['http_proxy', 'https_proxy']) {
    const keys = [name, name.toUpperCase()];
    if (keys.every(key => {
      const value = hostEnv[key];
      return !value || (/^https?:\/\/(?:[a-z0-9.-]+|\[[a-f0-9:.]+\])(?::\d+)?\/?$/i.test(value)
        && URL.canParse(value));
    })) {
      for (const key of keys) if (hostEnv[key]) endpoints[key] = hostEnv[key];
    }
  }
  if (harnessProxy && !hasProxyEnvConfig(hostEnv)) {
    endpoints.HTTPS_PROXY = harnessProxy;
    endpoints.https_proxy = harnessProxy;
    endpoints[CINDY_CLI_PROXY_BRIDGE_ENV_KEY] = harnessProxy;
  }
  if (!Object.keys(endpoints).length) return env;
  const fallback = exclusions.no_proxy ?? exclusions.NO_PROXY ?? loopback.join(',');
  return Object.assign(env, endpoints, {
    no_proxy: exclusions.no_proxy ?? fallback,
    NO_PROXY: exclusions.NO_PROXY ?? fallback,
  });
}

function applyIntranetPluginEnvironment(env: NodeJS.ProcessEnv, ghostId: string, cwd: string, entryPath: string): NodeJS.ProcessEnv {
  if (!isIntranetEdition()) return env;
  for (const key of Object.keys(env)) {
    if (/^(?:(?:https?|all|ftp|npm_config_https?)_proxy|NODE_USE_ENV_PROXY|GLOBAL_AGENT_(?:HTTPS?|NO)_PROXY)$/i.test(key)) delete env[key];
  }
  const noProxy = Object.entries(env).filter(([key]) => key.toUpperCase() === 'NO_PROXY').map(([, value]) => value).join(',');
  for (const key of Object.keys(env)) if (key.toUpperCase() === 'NO_PROXY') delete env[key];
  Object.assign(env, mergeCaseInsensitiveNoProxy({ NO_PROXY: noProxy }, []));
  for (const key of Object.keys(env)) {
    if (/^(?:NODE_EXTRA_CA_CERTS|SSL_CERT_FILE|SSL_CERT_DIR|CINDY_INTRANET_POLICY_DIR|NODE_OPTIONS|NODE_TLS_REJECT_UNAUTHORIZED)$/i.test(key)) delete env[key];
  }
  for (const key of Object.keys(env)) if (/^CINDY_LOCAL_CLI/i.test(key)) delete env[key];
  const policy = pluginPolicyEnvironment(ghostId, cwd, entryPath, undefined,
    process.platform === 'win32' ? seeds.files : undefined);
  Object.assign(env, policy);
  if (policy.CINDY_LOCAL_CLI) {
    Object.assign(env, localCliEnvironment(ghostId, process.env, app.getPath('userData')));
  }
  env.CINDY_EDITION = 'intranet';
  return env;
}

export function createUtilityNodeWorkerProcess(
  entryPath: string,
  cwd: string,
  ghostId: string,
  fork: UtilityFork = utilityProcess.fork,
  childArgs?: string[],
  inheritEnv = false,
  harnessProxy?: string,
  resolveExtraEnv?: ResolvePluginChildExtraEnv,
  overrideEnv?: Readonly<Record<string, string>>,
): NodeWorkerProcess {
  const isChild = childArgs !== undefined;
  const env = desktopPluginEnvironment(ghostId, inheritEnv && !isIntranetEdition(), harnessProxy);
  if (!isIntranetEdition()) mergeMissingEnv(env, resolveExtraEnv?.(env));
  if (isChild) applyHarnessModelEnv(env, overrideEnv);
  const workerEntry = path.join(__dirname, 'nodeRuntimeWorkerProcess.desktop.js');
  const forkArgs = isChild
    ? [entryPath, GHOST_NODE_CHILD_MODE_FLAG, ...childArgs]
    : [entryPath];
  const child = fork(workerEntry, forkArgs, {
    cwd: resolvePluginProcessCwd(),
    env: applyIntranetPluginEnvironment(env, ghostId, cwd, entryPath),
    stdio: ['ignore', 'pipe', 'pipe'],
    serviceName: `cindy-ghost-node:${ghostId}${isChild ? ':child' : ''}`,
    ...(process.platform === 'darwin' ? { disclaim: false } : {}),
  });
  return adaptPluginNodeProcess(child, isChild);
}

const defaultSpawnProcess = (entryPath: string, cwd: string, ghostId: string, inheritEnv = false): NodeWorkerProcess =>
  createUtilityNodeWorkerProcess(entryPath, cwd, ghostId, utilityProcess.fork, undefined, inheritEnv);

const defaultSpawnChildProcess = (
  entryPath: string,
  cwd: string,
  ghostId: string,
  args: string[],
  inheritEnv = false,
  harnessProxy?: string,
  resolveExtraEnv?: ResolvePluginChildExtraEnv,
  overrideEnv?: Readonly<Record<string, string>>,
): NodeWorkerProcess =>
  createUtilityNodeWorkerProcess(
    entryPath, cwd, ghostId, utilityProcess.fork, args, inheritEnv, harnessProxy, resolveExtraEnv, overrideEnv,
  );

function prepareLocalHarnessProxy(): Promise<string | undefined> | undefined {
  if (isIntranetEdition() || hasProxyEnvConfig()) return undefined;
  return ensureCliProxyBridge(resolveDesktopOutboundProxy).catch(() => undefined);
}

export class GhostNodeRuntimeBroker extends SharedGhostNodeRuntimeBroker {
  constructor(deps: GhostNodeRuntimeBrokerDeps) {
    super({
      ...deps,
      spawnProcess: deps.spawnProcess ?? defaultSpawnProcess,
      spawnChildProcess: deps.spawnChildProcess ?? defaultSpawnChildProcess,
      prepareLocalHarnessProxy: deps.prepareLocalHarnessProxy ?? (deps.spawnChildProcess ? undefined : prepareLocalHarnessProxy),
      resolveLocalHarnessExtraEnv: deps.resolveLocalHarnessExtraEnv ?? (deps.spawnChildProcess ? undefined : toolchainThreadCapEnv),
    });
  }
}
