/**
 * Renderer-side helpers for the intranet ("内源") edition.
 *
 * Self-contained on purpose: `apps/desktop` does not (yet) declare a dependency on
 * `@cindy/intranet-edition`, and the renderer must stay free of Node/Electron imports.
 * `validateIntranetModelOrServiceUrl` is kept behaviour-aligned with
 * `packages/intranet-edition/src/contracts.ts` (same codes and reasons); the
 * main-process / host side stays the authority, this only gives early, local feedback.
 */

declare const __CINDY_INTRANET_EDITION__: boolean | undefined;

type RendererEnv = { VITE_CINDY_EDITION?: string } | undefined;

let editionOverride: boolean | undefined;

/** Test hook: force the edition flag (pass `undefined` to restore detection). */
export function setRendererIntranetEditionForTest(value: boolean | undefined): void {
  editionOverride = value;
}

export function isRendererIntranetEdition(): boolean {
  if (editionOverride !== undefined) return editionOverride;
  if (typeof __CINDY_INTRANET_EDITION__ !== 'undefined' && __CINDY_INTRANET_EDITION__ === true) return true;
  const metaEnv = (import.meta as unknown as { env?: RendererEnv }).env;
  if (metaEnv?.VITE_CINDY_EDITION === 'intranet') return true;
  const injected = (globalThis as { __CINDY_INTRANET_EDITION_TEST__?: unknown }).__CINDY_INTRANET_EDITION_TEST__;
  return injected === true;
}

/* ------------------------------------------------------------------ */
/* URL validation (aligned with @cindy/intranet-edition/renderer)      */
/* ------------------------------------------------------------------ */

export const DEFAULT_INTRANET_DOMAIN_SUFFIXES: readonly string[] = Object.freeze([
  '.internal', '.intra', '.intranet', '.corp', '.lan', '.home.arpa',
]);

export interface IntranetUrlValidationOptions {
  readonly allowApprovedHttp?: boolean;
  readonly allowedDomainSuffixes?: readonly string[];
  readonly allowLoopback?: boolean;
}

export type IntranetUrlValidationResult =
  | { readonly ok: true; readonly normalizedOrigin: string; readonly hostname: string; readonly isLoopback: boolean; readonly isPrivateIp: boolean }
  | { readonly ok: false; readonly code: string; readonly reason: string };

function parseStrictIpv4(host: string): number[] | null {
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return null;
  const nums: number[] = [];
  for (const part of host.split('.')) {
    if (part.length > 1 && part.startsWith('0')) return null;
    const n = Number(part);
    if (!Number.isInteger(n) || n < 0 || n > 255) return null;
    nums.push(n);
  }
  return nums;
}

function isAmbiguousNumericHost(host: string): boolean {
  if (/^\d+$/.test(host)) return true;
  if (/^0x[0-9a-f]+$/i.test(host)) return true;
  return /^[0-9x.]+$/i.test(host) && parseStrictIpv4(host) === null;
}

function classifyIpv4(o: readonly number[]): 'loopback' | 'private' | 'denied' | 'public' {
  const [a, b] = o;
  if (a === 127) return 'loopback';
  if (a === 0 || a === 255 || a >= 224) return 'denied';
  if (a === 169 && b === 254) return 'denied';
  if (a === 10) return 'private';
  if (a === 172 && b >= 16 && b <= 31) return 'private';
  if (a === 192 && b === 168) return 'private';
  if (a === 100 && b >= 64 && b <= 127) return 'private';
  return 'public';
}

function classifyIpv6(value: string): 'loopback' | 'ula' | 'denied' | 'public' {
  const raw = value.replace(/^\[|\]$/g, '').toLowerCase();
  if (raw === '::1') return 'loopback';
  if (raw === '::') return 'denied';
  if (/^fe[89ab]/.test(raw) || raw.startsWith('ff') || raw.startsWith('64:ff9b:')) return 'denied';
  if (raw.startsWith('::ffff:')) {
    const v4 = parseStrictIpv4(raw.slice('::ffff:'.length));
    if (!v4) return 'denied';
    const cls = classifyIpv4(v4);
    return cls === 'loopback' ? 'loopback' : cls === 'private' ? 'ula' : 'denied';
  }
  return raw.startsWith('fc') || raw.startsWith('fd') ? 'ula' : 'public';
}

export function validateIntranetModelOrServiceUrl(
  rawUrl: string,
  options: IntranetUrlValidationOptions = {},
): IntranetUrlValidationResult {
  const deny = (code: string, reason: string): IntranetUrlValidationResult => ({ ok: false, code, reason });
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return deny('EMPTY_URL', '地址不能为空');
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f\\]/.test(rawUrl)) return deny('MALFORMED_CHARS', '拒绝控制字符或反斜线混淆地址');
  const trimmed = rawUrl.trim();
  if (trimmed.startsWith('//')) return deny('PROTOCOL_RELATIVE', '拒绝协议相对地址');
  const authorityMatch = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/([^/?#]+)/.exec(trimmed);
  if (!authorityMatch) return deny('INVALID_URL', 'URL 格式无效');
  const rawAuthority = authorityMatch[1];
  if (rawAuthority.includes('@')) return deny('USERINFO_FORBIDDEN', '禁止在 URL 中携带认证信息');
  const rawHostOnly = rawAuthority.startsWith('[')
    ? rawAuthority.slice(0, rawAuthority.indexOf(']') + 1)
    : rawAuthority.split(':')[0];
  if (!rawHostOnly.startsWith('[') && isAmbiguousNumericHost(rawHostOnly.replace(/\.$/, ''))) {
    return deny('AMBIGUOUS_IP', '拒绝非标准十进制 IP 表示');
  }
  let parsed: URL;
  try { parsed = new URL(trimmed); } catch { return deny('INVALID_URL', 'URL 解析失败'); }
  if (parsed.username || parsed.password || parsed.hash) return deny('URL_COMPONENT_FORBIDDEN', '禁止用户信息或锚点片段');
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return deny('SCHEME_DENIED', '仅支持 HTTPS 或已批准的内网 HTTP');
  const hostname = parsed.hostname.toLowerCase().replace(/\.$/, '');
  if (!hostname) return deny('EMPTY_HOST', '缺少有效主机名');
  const allowLoopback = options.allowLoopback ?? true;
  const allowHttp = options.allowApprovedHttp ?? true;
  const loopback = (): IntranetUrlValidationResult => allowLoopback
    ? { ok: true, normalizedOrigin: parsed.origin, hostname, isLoopback: true, isPrivateIp: false }
    : deny('LOOPBACK_DENIED', '当前用途未开放本机回环地址');
  const privateOk = (isPrivateIp: boolean, httpReason: string): IntranetUrlValidationResult =>
    parsed.protocol === 'http:' && !allowHttp
      ? deny('HTTP_NOT_APPROVED', httpReason)
      : { ok: true, normalizedOrigin: parsed.origin, hostname, isLoopback: false, isPrivateIp };
  if (hostname === 'localhost') return loopback();
  if (parsed.hostname.startsWith('[')) {
    const v6 = classifyIpv6(parsed.hostname);
    if (v6 === 'loopback') return loopback();
    if (v6 === 'ula') return privateOk(true, '该内网地址要求使用 HTTPS');
    return deny('IPV6_DENIED', '地址不在内网许可范围，未发起网络请求');
  }
  const v4 = parseStrictIpv4(hostname);
  if (v4) {
    const cls = classifyIpv4(v4);
    if (cls === 'loopback') return loopback();
    if (cls === 'private') return privateOk(true, '该内网网段未开放明文 HTTP');
    return deny('PUBLIC_OR_RESERVED_IP', '地址不在内网许可范围，未发起网络请求');
  }
  if (isAmbiguousNumericHost(hostname)) return deny('AMBIGUOUS_IP', '拒绝非标准 IP 地址');
  const suffixes = options.allowedDomainSuffixes ?? DEFAULT_INTRANET_DOMAIN_SUFFIXES;
  const matched = suffixes.some((suffix) => {
    const lower = suffix.toLowerCase();
    const clean = lower.startsWith('.') ? lower : `.${lower}`;
    return hostname.endsWith(clean) && hostname.length > clean.length;
  });
  if (!matched) return deny('DOMAIN_DENIED', '地址不在内网许可范围，未发起网络请求');
  return privateOk(false, '该内网域名要求使用 HTTPS');
}

/* ------------------------------------------------------------------ */
/* Friendly copy                                                       */
/* ------------------------------------------------------------------ */

const isZh = (language?: string): boolean => !language || language.toLowerCase().startsWith('zh');

export function intranetUrlRejectionMessage(language?: string): string {
  return isZh(language)
    ? '内源版仅支持接入内网模型地址，未发起网络请求'
    : 'The intranet edition only accepts intranet model endpoints. No network request was made.';
}

export function intranetCustomProviderCopy(language?: string): { name: string; meta: string } {
  return isZh(language)
    ? { name: '自定义模型供应商', meta: '内网 URL + API Key，手填或自动发现模型' }
    : { name: 'Custom model provider', meta: 'Intranet URL + API key, enter or discover models' };
}

/**
 * Returns a friendly message when `urls` (non-empty entries) include an address the
 * intranet edition must reject; `null` when everything is acceptable or the edition is off.
 */
export function intranetProviderUrlsRejection(
  urls: readonly (string | undefined | null)[],
  language?: string,
): string | null {
  if (!isRendererIntranetEdition()) return null;
  for (const url of urls) {
    const value = url?.trim();
    if (!value) continue;
    if (!validateIntranetModelOrServiceUrl(value).ok) return intranetUrlRejectionMessage(language);
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* Public commercial provider filtering                                */
/* ------------------------------------------------------------------ */

/** Built-in providers backed by public vendors, Cindy cloud pools or subscription logins. */
export const PUBLIC_COMMERCIAL_PROVIDER_IDS: ReadonlySet<string> = new Set([
  'anthropic', 'openai', 'xd', 'gemini', 'xai', 'copilot', 'github-copilot', 'google', 'openrouter',
  'deepseek', 'zhipu-glm-cn', 'zhipu-glm-global', 'moonshot-kimi-cn', 'moonshot-kimi-global',
  'moonshot-kimi-code', 'minimax-cn', 'minimax-global', 'aliyun-bailian-coding',
  'aliyun-bailian-token-plan-cn', 'aliyun-bailian-token-plan-team-cn', 'google-gemini-api',
  'longcat', 'zhipu-coding-plan-cn', 'zai-coding-plan-global', 'xiaomi-mimo-api-cn',
  'xiaomi-mimo-token-plan-cn', 'volcengine-api', 'siliconflow-cn', 'siliconflow-global',
  'volcengine-agent-plan', 'volcengine-coding-plan', 'tencentcloud-coding-plan', 'opencode',
  'opencode-go', 'opencode-zen', 'vercel-ai-gateway', 'stepfun', 'stepfun-plan-cn', 'agnes',
  'openhubs', 'hinoki', 'ollama-cloud', 'magpie', 'iflytek-maas', 'open-design', 'command-code',
  'tokenrhythm', 'elevenlabs-api',
]);

/** Self-hosted / local gateways that stay available as presets (the user supplies the endpoint). */
export const INTRANET_SELF_HOSTED_PRESET_IDS: ReadonlySet<string> = new Set([
  'sub2api', 'litellm', 'vllm', 'lmstudio', 'llamacpp', 'ollama',
]);

export function isPublicCommercialProviderId(id: string | undefined | null): boolean {
  if (!id) return false;
  return PUBLIC_COMMERCIAL_PROVIDER_IDS.has(id.toLowerCase());
}

export function filterIntranetPresets<T extends { id: string }>(presets: readonly T[]): T[] {
  if (!isRendererIntranetEdition()) return presets as T[];
  return presets.filter((preset) => INTRANET_SELF_HOSTED_PRESET_IDS.has(preset.id));
}

type ProviderViewLike = {
  id: string;
  subscriptionPool?: unknown;
  subscriptionAccountPool?: unknown;
  access?: { kind?: string } | null;
};

export function filterIntranetProviderViews<T extends ProviderViewLike>(providers: readonly T[]): T[] {
  if (!isRendererIntranetEdition()) return providers as T[];
  return providers.filter((provider) =>
    !isPublicCommercialProviderId(provider.id)
    && !provider.subscriptionPool
    && !provider.subscriptionAccountPool
    && provider.access?.kind !== 'subscription');
}

/** Drops local-import drafts that point to non-intranet endpoints; reports how many were hidden. */
export function filterIntranetImportItems<T extends { endpoints: readonly { baseUrl: string }[] }>(
  items: readonly T[],
): { kept: T[]; filtered: number } {
  if (!isRendererIntranetEdition()) return { kept: items as T[], filtered: 0 };
  const kept = items.filter((item) =>
    item.endpoints.every((endpoint) => !endpoint.baseUrl || validateIntranetModelOrServiceUrl(endpoint.baseUrl).ok));
  return { kept, filtered: items.length - kept.length };
}

/* ------------------------------------------------------------------ */
/* Cloud / account UI gating                                           */
/* ------------------------------------------------------------------ */

const INTRANET_HIDDEN_SETTINGS_TABS: ReadonlySet<string> = new Set([
  'billing', 'shared-tasks', 'im-bot', 'feishu-bot', 'slack-bot', 'tina',
]);

export function isIntranetHiddenSettingsTab(tab: string | null | undefined): boolean {
  return isRendererIntranetEdition() && !!tab && INTRANET_HIDDEN_SETTINGS_TABS.has(tab);
}

/* ------------------------------------------------------------------ */
/* Remote asset URLs                                                   */
/* ------------------------------------------------------------------ */

/** True when a remote avatar/image URL may be loaded: always outside intranet mode, intranet hosts inside it. */
export function isIntranetAllowedAssetUrl(url: string | undefined | null): boolean {
  if (!url) return false;
  if (!isRendererIntranetEdition()) return true;
  if (/^(data:image\/|blob:|cindy-)/i.test(url)) return true;
  return validateIntranetModelOrServiceUrl(url).ok;
}
