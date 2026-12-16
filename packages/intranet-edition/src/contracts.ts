declare const __CINDY_INTRANET_EDITION__: boolean | undefined;

export type IntranetRole = 'tool' | 'control' | 'model';
export type IntranetRoute =
  | 'DENY'
  | 'LOCAL'
  | 'TOOL_PROXY'
  | 'TOOL_DIRECT'
  | 'SERVICE_DIRECT'
  | 'MODEL_DIRECT';

export interface IntranetCapabilities {
  readonly accountAuth: false;
  readonly cloudBilling: false;
  readonly cindyGatewayXd: false;
  readonly deviceLinkCloud: false;
  readonly publicPluginMarket: false;
  readonly publicSkillHub: false;
  readonly publicAutoUpdate: false;
  readonly telemetryAndLogUpload: false;
  readonly personalPublicIm: false;
  readonly cindyMakeUpstreamMerge: false;
  readonly publicProviderPresets: false;
  readonly publicWebSearch: false;
  readonly localOwnerMode: true;
  readonly customIntranetProviders: true;
  readonly localProviderImport: true;
  readonly offlinePluginInstall: true;
  readonly intranetStaticFeeds: true;
  readonly intranetSsh: true;
  readonly orcaCollaboration: true;
  readonly localMemoryAndScheduler: true;
  readonly toolSplitProxy: true;
}

export const INTRANET_CAPABILITIES: IntranetCapabilities = Object.freeze({
  accountAuth: false,
  cloudBilling: false,
  cindyGatewayXd: false,
  deviceLinkCloud: false,
  publicPluginMarket: false,
  publicSkillHub: false,
  publicAutoUpdate: false,
  telemetryAndLogUpload: false,
  personalPublicIm: false,
  cindyMakeUpstreamMerge: false,
  publicProviderPresets: false,
  publicWebSearch: false,
  localOwnerMode: true,
  customIntranetProviders: true,
  localProviderImport: true,
  offlinePluginInstall: true,
  intranetStaticFeeds: true,
  intranetSsh: true,
  orcaCollaboration: true,
  localMemoryAndScheduler: true,
  toolSplitProxy: true,
});

export const DEFAULT_INTRANET_DOMAIN_SUFFIXES: readonly string[] = Object.freeze([
  '.internal',
  '.intra',
  '.intranet',
  '.corp',
  '.lan',
  '.home.arpa',
]);

export function isIntranetEdition(
  env: Record<string, string | undefined> | undefined = typeof process !== 'undefined'
    ? process.env
    : undefined,
): boolean {
  if (typeof __CINDY_INTRANET_EDITION__ !== 'undefined' && __CINDY_INTRANET_EDITION__ === true) {
    return true;
  }
  if (env?.CINDY_EDITION === 'intranet' || env?.VITE_CINDY_EDITION === 'intranet') {
    return true;
  }
  return false;
}

export function resolveIntranetPolicyRoot(
  platform: string = typeof process !== 'undefined' ? process.platform : 'win32',
  env: Record<string, string | undefined> | undefined = typeof process !== 'undefined'
    ? process.env
    : undefined,
): string {
  const custom = env?.CINDY_INTRANET_POLICY_DIR?.trim();
  if (custom && (/^[A-Za-z]:[\\/]/.test(custom) || custom.startsWith('/'))) {
    return custom;
  }
  if (platform === 'win32') {
    const base = env?.ProgramData?.trim() || 'C:\\ProgramData';
    return `${base.replace(/[\\/]+$/, '')}\\CindyIntranet`;
  }
  if (platform === 'darwin') {
    return '/Library/Application Support/CindyIntranet';
  }
  return '/etc/cindy-intranet';
}

export interface IntranetUrlValidationOptions {
  readonly allowApprovedHttp?: boolean;
  readonly allowedDomainSuffixes?: readonly string[];
  readonly allowLoopback?: boolean;
}

export type IntranetUrlValidationResult =
  | {
      readonly ok: true;
      readonly normalizedOrigin: string;
      readonly hostname: string;
      readonly isLoopback: boolean;
      readonly isPrivateIp: boolean;
    }
  | {
      readonly ok: false;
      readonly code: string;
      readonly reason: string;
    };

function parseStrictIpv4(host: string): number[] | null {
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return null;
  const parts = host.split('.');
  const nums: number[] = [];
  for (const part of parts) {
    if (part.length > 1 && part.startsWith('0')) return null; // reject octal ambiguity
    const n = Number(part);
    if (!Number.isInteger(n) || n < 0 || n > 255) return null;
    nums.push(n);
  }
  return nums;
}

function isAmbiguousNumericHost(host: string): boolean {
  if (/^\d+$/.test(host)) return true; // dword IP like 2130706433
  if (/^0x[0-9a-f]+$/i.test(host)) return true; // hex IP
  if (/^[0-9x.]+$/i.test(host) && parseStrictIpv4(host) === null) return true; // octal/partial IPv4
  return false;
}

function classifyIpv4(octets: readonly number[]): 'loopback' | 'private' | 'denied' | 'public' {
  const [a, b] = octets;
  if (a === 127) return 'loopback';
  if (a === 0 || a === 255 || a >= 224) return 'denied'; // unspecified, broadcast, multicast
  if (a === 169 && b === 254) return 'denied'; // link-local / cloud metadata
  if (a === 10) return 'private';
  if (a === 172 && b >= 16 && b <= 31) return 'private';
  if (a === 192 && b === 168) return 'private';
  if (a === 100 && b >= 64 && b <= 127) return 'private'; // CGNAT / Tailscale enterprise overlay
  return 'public';
}

function classifyIpv6(bracketedOrRaw: string): 'loopback' | 'ula' | 'denied' | 'public' {
  const raw = bracketedOrRaw.replace(/^\[|\]$/g, '').toLowerCase();
  if (raw === '::1') return 'loopback';
  if (raw === '::') return 'denied';
  if (raw.startsWith('fe80:') || raw.startsWith('fe90:') || raw.startsWith('fea0:') || raw.startsWith('feb0:')) {
    return 'denied'; // link-local
  }
  if (raw.startsWith('ff')) return 'denied'; // multicast
  if (raw.startsWith('64:ff9b:')) return 'denied'; // NAT64 public translation
  if (raw.startsWith('::ffff:')) {
    const tail = raw.slice('::ffff:'.length);
    const v4 = parseStrictIpv4(tail);
    if (!v4) return 'denied'; // URL normalized hex ::ffff:808:808 -> deny unless private v4
    const cls = classifyIpv4(v4);
    if (cls === 'loopback') return 'loopback';
    if (cls === 'private') return 'ula';
    return 'denied';
  }
  if (raw.startsWith('fc') || raw.startsWith('fd')) return 'ula';
  return 'public';
}

export function validateIntranetModelOrServiceUrl(
  rawUrl: string,
  options: IntranetUrlValidationOptions = {},
): IntranetUrlValidationResult {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    return { ok: false, code: 'EMPTY_URL', reason: '地址不能为空' };
  }
  if (/[\u0000-\u001f\u007f\\]/.test(rawUrl)) {
    return { ok: false, code: 'MALFORMED_CHARS', reason: '拒绝控制字符或反斜线混淆地址' };
  }
  const trimmed = rawUrl.trim();
  if (trimmed.startsWith('//')) {
    return { ok: false, code: 'PROTOCOL_RELATIVE', reason: '拒绝协议相对地址' };
  }
  // Inspect raw authority before URL normalizes octal/dword/hex IPv4
  const authorityMatch = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/([^/?#]+)/.exec(trimmed);
  if (!authorityMatch) {
    return { ok: false, code: 'INVALID_URL', reason: 'URL 格式无效' };
  }
  const rawAuthority = authorityMatch[1];
  if (rawAuthority.includes('%') || rawAuthority.endsWith(':') || trimmed.includes('#')) {
    return { ok: false, code: 'INVALID_AUTHORITY', reason: '拒绝混淆地址' };
  }
  if (rawAuthority.includes('@')) {
    return { ok: false, code: 'USERINFO_FORBIDDEN', reason: '禁止在 URL 中携带认证信息' };
  }
  const rawHostOnly = rawAuthority.startsWith('[')
    ? rawAuthority.slice(0, rawAuthority.indexOf(']') + 1)
    : rawAuthority.split(':')[0];
  if (!rawHostOnly.startsWith('[') && isAmbiguousNumericHost(rawHostOnly.replace(/\.$/, ''))) {
    return { ok: false, code: 'AMBIGUOUS_IP', reason: '拒绝非标准十进制 IP 表示' };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, code: 'INVALID_URL', reason: 'URL 解析失败' };
  }
  if (parsed.username || parsed.password || parsed.hash) {
    return { ok: false, code: 'URL_COMPONENT_FORBIDDEN', reason: '禁止用户信息或锚点片段' };
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { ok: false, code: 'SCHEME_DENIED', reason: '仅支持 HTTPS 或已批准的内网 HTTP' };
  }

  const hostname = parsed.hostname.toLowerCase().replace(/\.$/, '');
  if (!hostname) {
    return { ok: false, code: 'EMPTY_HOST', reason: '缺少有效主机名' };
  }

  const allowLoopback = options.allowLoopback ?? true;
  const allowHttp = options.allowApprovedHttp ?? true;

  if (hostname === 'localhost') {
    if (!allowLoopback) {
      return { ok: false, code: 'LOOPBACK_DENIED', reason: '当前用途未开放本机回环地址' };
    }
    return {
      ok: true,
      normalizedOrigin: parsed.origin,
      hostname,
      isLoopback: true,
      isPrivateIp: false,
    };
  }

  if (parsed.hostname.startsWith('[')) {
    const v6 = classifyIpv6(parsed.hostname);
    if (v6 === 'loopback') {
      if (!allowLoopback) {
        return { ok: false, code: 'LOOPBACK_DENIED', reason: '当前用途未开放本机回环地址' };
      }
      return { ok: true, normalizedOrigin: parsed.origin, hostname, isLoopback: true, isPrivateIp: false };
    }
    if (v6 === 'ula') {
      if (parsed.protocol === 'http:' && !allowHttp) {
        return { ok: false, code: 'HTTP_NOT_APPROVED', reason: '该内网地址要求使用 HTTPS' };
      }
      return { ok: true, normalizedOrigin: parsed.origin, hostname, isLoopback: false, isPrivateIp: true };
    }
    return { ok: false, code: 'IPV6_DENIED', reason: '地址不在内网许可范围，未发起网络请求' };
  }

  const v4 = parseStrictIpv4(hostname);
  if (v4 && rawHostOnly !== hostname) {
    return { ok: false, code: 'AMBIGUOUS_IP', reason: '拒绝混淆 IP 地址' };
  }
  if (v4) {
    const cls = classifyIpv4(v4);
    if (cls === 'loopback') {
      if (!allowLoopback) {
        return { ok: false, code: 'LOOPBACK_DENIED', reason: '当前用途未开放本机回环地址' };
      }
      return { ok: true, normalizedOrigin: parsed.origin, hostname, isLoopback: true, isPrivateIp: false };
    }
    if (cls === 'private') {
      if (parsed.protocol === 'http:' && !allowHttp) {
        return { ok: false, code: 'HTTP_NOT_APPROVED', reason: '该内网网段未开放明文 HTTP' };
      }
      return { ok: true, normalizedOrigin: parsed.origin, hostname, isLoopback: false, isPrivateIp: true };
    }
    return { ok: false, code: 'PUBLIC_OR_RESERVED_IP', reason: '地址不在内网许可范围，未发起网络请求' };
  }

  if (isAmbiguousNumericHost(hostname)) {
    return { ok: false, code: 'AMBIGUOUS_IP', reason: '拒绝非标准 IP 地址' };
  }

  const suffixes = options.allowedDomainSuffixes ?? DEFAULT_INTRANET_DOMAIN_SUFFIXES;
  if (!hostname.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) {
    return { ok: false, code: 'INVALID_HOSTNAME', reason: '域名格式无效' };
  }
  const matchedSuffix = suffixes.some((suffix) => {
    const clean = suffix.toLowerCase().startsWith('.') ? suffix.toLowerCase() : `.${suffix.toLowerCase()}`;
    return hostname.endsWith(clean) && hostname.length > clean.length;
  });
  if (!matchedSuffix) {
    return { ok: false, code: 'DOMAIN_DENIED', reason: '地址不在内网许可范围，未发起网络请求' };
  }
  if (parsed.protocol === 'http:' && !allowHttp) {
    return { ok: false, code: 'HTTP_NOT_APPROVED', reason: '该内网域名要求使用 HTTPS' };
  }
  return {
    ok: true,
    normalizedOrigin: parsed.origin,
    hostname,
    isLoopback: false,
    isPrivateIp: false,
  };
}

export function mergeCaseInsensitiveNoProxy(
  existingEnv: Record<string, string | undefined>,
  extraHosts: readonly string[],
  allowWildcard = false,
): { NO_PROXY: string; no_proxy: string } {
  const rawExisting = Object.entries(existingEnv).filter(([key]) => key.toUpperCase() === 'NO_PROXY').map(([, value]) => value).filter(Boolean).join(',');
  const tokens = [...rawExisting.split(','), 'localhost', '127.0.0.1', '::1', ...extraHosts]
    .map((item) => item.trim())
    .filter((item) => item.length > 0 && (allowWildcard || item !== '*'));
  const seen = new Set<string>();
  const deduped: string[] = [];
  for (const token of tokens) {
    const key = token.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      deduped.push(token);
    }
  }
  const joined = deduped.join(',');
  return { NO_PROXY: joined, no_proxy: joined };
}
