import { checkBeforeProxy } from './split-proxy.ts';

interface CommandLine {
  appendSwitch(name: string, value?: string): void;
  getSwitchValue(name: string): string;
  removeSwitch(name: string): void;
}

export function installChromiumSwitches(commandLine: CommandLine): void {
  for (const key of ['proxy-server', 'proxy-pac-url', 'proxy-auto-detect', 'remote-debugging-port', 'remote-debugging-pipe']) {
    commandLine.removeSwitch(key);
  }
  for (const key of ['no-proxy-server', 'disable-background-networking', 'disable-component-update',
    'disable-domain-reliability', 'disable-sync', 'disable-quic', 'dns-prefetch-disable', 'disable-spell-checking']) {
    commandLine.appendSwitch(key);
  }
  const features = new Set(commandLine.getSwitchValue('disable-features').split(',').filter(Boolean));
  for (const feature of ['DnsOverHttps', 'NetworkTimeServiceQuerying', 'CaptivePortalDetection', 'OptimizationHints']) {
    features.add(feature);
  }
  commandLine.appendSwitch('disable-features', [...features].join(','));
  commandLine.appendSwitch('host-resolver-rules', 'MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1, EXCLUDE [::1]');
  commandLine.appendSwitch('force-webrtc-ip-handling-policy', 'disable_non_proxied_udp');
}

type Details = { url: string };
type Reply = (result: { cancel?: boolean; redirectURL?: string }) => void;
type Listener = (details: Details, callback: Reply) => void;
interface GuardSession {
  readonly webRequest: object;
  setSpellCheckerEnabled(enabled: boolean): void;
  setProxy(config: { mode: 'direct' }): Promise<void>;
  closeAllConnections(): Promise<void>;
}

const sessions = new WeakMap<GuardSession, Promise<void>>();
const localProtocols = new Set(['about:', 'data:', 'blob:', 'cindy-ghost:', 'cindy-media:', 'cindy-mcp-app:',
  'xdt-image:', 'xdt-video:', 'xdt-audio:', 'xdt-model:', 'xdt-file:', 'cindy-desktop-capture:', 'devtools:']);

function permitted(raw: string): boolean {
  try {
    const url = new URL(raw);
    if (url.protocol === 'file:') return !url.host;
    if (localProtocols.has(url.protocol)) return true;
    return checkBeforeProxy('control', raw.replace(/^ws(s?):/i, 'http$1:')) === 'LOCAL';
  } catch {
    return false;
  }
}

function evaluate(rule: Listener, details: Details): Promise<boolean> {
  return new Promise(resolve => {
    const timer = setTimeout(() => resolve(false), 500);
    const settle = (allowed: boolean) => { clearTimeout(timer); resolve(allowed); };
    try {
      Promise.resolve(rule(details, result => settle(result?.cancel === false && !result.redirectURL)))
        .catch(() => settle(false));
    } catch { settle(false); }
  });
}

export function installSessionWebRequestGuard(ses: GuardSession): Promise<void> {
  const prior = sessions.get(ses);
  if (prior) return prior;
  let resolve!: () => void;
  let reject!: (error: unknown) => void;
  const initialized = new Promise<void>((ok, fail) => { resolve = ok; reject = fail; });
  sessions.set(ses, initialized);
  const rules = new Set<Listener>();
  let ready = false;
  const dispatch: Listener = (details, callback) => {
    if (!ready || !permitted(details.url)) return callback({ cancel: true });
    const url = details.url;
    void Promise.all([...rules].map(rule => evaluate(rule, { ...details }))).then(
      answers => callback({ cancel: !answers.every(Boolean) || details.url !== url || !permitted(url) }),
      () => callback({ cancel: true }),
    );
  };
  try {
    const request = ses.webRequest as { onBeforeRequest: (listener: Listener) => void };
    const bind = request.onBeforeRequest.bind(request);
    const register = (...args: unknown[]) => {
      if (args.length !== 1 || typeof args[0] !== 'function') throw new Error('INVALID_REQUEST_GUARD');
      rules.add(args[0] as Listener);
    };
    bind(dispatch);
    Object.defineProperty(request, 'onBeforeRequest', { value: register, writable: false, configurable: false });
    if (ses.webRequest !== request || request.onBeforeRequest !== register) throw new Error('UNSTABLE_WEB_REQUEST');
    ses.setSpellCheckerEnabled(false);
    void ses.setProxy({ mode: 'direct' }).then(() => ses.closeAllConnections()).then(() => {
      ready = true;
      resolve();
    }, reject);
  } catch (error) { reject(error); }
  return initialized;
}
