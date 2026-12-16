import { pluginPolicyEnvironment } from '@cindy/intranet-edition/plugin-policy';
import { isIntranetEdition, mergeCaseInsensitiveNoProxy } from '@cindy/intranet-edition/contracts';
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import type { Duplex } from 'node:stream';
import {
  adaptPluginNodeProcess, applyHarnessModelEnv, mergeMissingEnv, pluginNodeEnvironment,
  resolvePluginProcessCwd, type PluginNodeProcess,
} from '../../../desktop/src/main/cindy-brain/nodeRuntimeProcessAdapter.js';
import { createPluginControlPipe } from '../../../desktop/src/main/cindy-brain/nodeRuntimePipe.js';
import {
  GhostNodeRuntimeBroker, type GhostNodeRuntimeBrokerDeps, type ResolvePluginChildExtraEnv,
} from '../../../desktop/src/main/cindy-brain/nodeRuntimeBroker.js';
import { toolchainThreadCapEnv } from '../../../desktop/src/main/maker-host/toolchain-thread-cap.js';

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
  Object.assign(env, pluginPolicyEnvironment(ghostId, cwd, entryPath));
  env.CINDY_EDITION = 'intranet';
  return env;
}

export function createNodePluginProcessFactory(workerEntry: string, assertNewWork?: () => void) {
  return (
    entryPath: string,
    cwd: string,
    ghostId: string,
    childArgs?: string[],
    inheritEnv = false,
    _harnessProxy?: string,
    resolveExtraEnv?: ResolvePluginChildExtraEnv,
    overrideEnv?: Readonly<Record<string, string>>,
  ) => {
    assertNewWork?.();
    if (childArgs !== undefined) {
      const env = pluginNodeEnvironment(ghostId, process.env, inheritEnv && !isIntranetEdition());
      if (!isIntranetEdition()) mergeMissingEnv(env, resolveExtraEnv?.(env));
      applyHarnessModelEnv(env, overrideEnv);
      const child = spawn(process.execPath, [entryPath, ...childArgs], {
        cwd: resolvePluginProcessCwd(), env: applyIntranetPluginEnvironment(env, ghostId, cwd, entryPath),
        stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
      });
      const events = new EventEmitter();
      const native = Object.assign(events, {
        stdout: child.stdout, stderr: child.stderr,
        postMessage(message: unknown) {
          const value = message as { type?: string; chunk?: string };
          if (value.type === 'stdin-b64' && typeof value.chunk === 'string') {
            child.stdin.write(Buffer.from(value.chunk, 'base64'));
          } else if (value.type === 'stdin-end') child.stdin.end();
        },
        kill: () => child.kill(),
      }) as PluginNodeProcess;
      Object.defineProperty(native, 'pid', { get: () => child.pid });
      child.once('spawn', () => { events.emit('spawn'); events.emit('message', { type: 'ready' }); });
      child.once('error', () => events.emit('error', 'spawn-failed', 'plugin child'));
      child.once('exit', code => events.emit('exit', code));
      child.stdin.on('error', () => events.emit('error', 'stdin-closed', 'plugin child'));
      return adaptPluginNodeProcess(native, true);
    }
    const child = spawn(process.execPath, [workerEntry, entryPath], {
      cwd: resolvePluginProcessCwd(), env: applyIntranetPluginEnvironment(pluginNodeEnvironment(ghostId, process.env, inheritEnv && !isIntranetEdition()), ghostId, cwd, entryPath),
      stdio: ['ignore', 'pipe', 'pipe', 'overlapped'], windowsHide: true,
    });
    const control = child.stdio[3] as Duplex;
    const events = new EventEmitter();
    const pipe = createPluginControlPipe(control,
      message => events.emit('message', message),
      () => { child.kill(); events.emit('error', 'control-disconnected', 'plugin worker'); });
    const native = Object.assign(events, {
      stdout: child.stdout, stderr: child.stderr,
      postMessage: pipe.send,
      kill: () => child.kill(),
    }) as PluginNodeProcess;
    Object.defineProperty(native, 'pid', { get: () => child.pid });
    child.once('spawn', () => events.emit('spawn'));
    child.once('error', () => { pipe.dispose(); events.emit('error', 'spawn-failed', 'plugin worker'); });
    child.once('exit', code => { pipe.dispose(); events.emit('exit', code); });
    return adaptPluginNodeProcess(native, childArgs !== undefined);
  };
}

export function createHostNodeRuntimeBroker(
  workerEntry: string,
  deps: Omit<GhostNodeRuntimeBrokerDeps, 'spawnProcess' | 'spawnChildProcess'>,
  assertNewWork?: () => void,
) {
  const spawn = createNodePluginProcessFactory(workerEntry, assertNewWork);
  return new GhostNodeRuntimeBroker({
    ...deps,
    spawnProcess: (entryPath, cwd, ghostId, inheritEnv) => spawn(entryPath, cwd, ghostId, undefined, inheritEnv),
    spawnChildProcess: spawn,
    resolveLocalHarnessExtraEnv: deps.resolveLocalHarnessExtraEnv ?? toolchainThreadCapEnv,
  });
}
