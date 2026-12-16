import { win32 } from 'node:path';
import { mergeCaseInsensitiveNoProxy, validateIntranetModelOrServiceUrl } from './contracts.ts';
import type { IntranetRole, IntranetRoute, IntranetUrlValidationOptions } from './contracts.ts';

type Environment = Readonly<Record<string, string | undefined>>;
export interface ProxyPolicy extends IntranetUrlValidationOptions {
  proxyOrigins?: readonly string[];
  directToolOrigins?: readonly string[];
  modelOrigins?: readonly string[];
  serviceOrigins?: readonly string[];
}

export function checkBeforeProxy(role: IntranetRole, raw: string, policy: ProxyPolicy = {}): IntranetRoute {
  const target = validateIntranetModelOrServiceUrl(raw, policy);
  if (!target.ok || policy.proxyOrigins?.includes(target.normalizedOrigin)) return 'DENY';
  if (role === 'tool') {
    if (target.isLoopback) return 'LOCAL';
    return policy.directToolOrigins?.includes(target.normalizedOrigin) ? 'TOOL_DIRECT' : 'TOOL_PROXY';
  }
  if (role !== 'control' && role !== 'model') return 'DENY';
  const allowed = role === 'model' ? policy.modelOrigins : policy.serviceOrigins;
  if (allowed && !allowed.includes(target.normalizedOrigin)) return 'DENY';
  if (target.isLoopback) return 'LOCAL';
  return role === 'model' ? 'MODEL_DIRECT' : 'SERVICE_DIRECT';
}

export function assertIntranetTarget(url: string): void {
  if (checkBeforeProxy('control', url, { proxyOrigins: managedProxyOrigins }) === 'DENY') {
    throw new Error('INTRANET_TARGET_DENIED');
  }
}

const proxyNames = ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY'];
const configFiles = new Set(['NPM_CONFIG_USERCONFIG', 'NPM_CONFIG_GLOBALCONFIG', 'PIP_CONFIG_FILE',
  'UV_CONFIG_FILE', 'NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE', 'REQUESTS_CA_BUNDLE', 'CURL_CA_BUNDLE',
  'GIT_SSL_CAINFO', 'NPM_CONFIG_CAFILE', 'PIP_CERT']);
const registries = new Set(['NPM_CONFIG_REGISTRY', 'PIP_INDEX_URL', 'PIP_EXTRA_INDEX_URL', 'UV_INDEX_URL',
  'UV_DEFAULT_INDEX', 'UV_EXTRA_INDEX_URL', 'PNPM_REGISTRY']);
const sensitive = /^(?:https?_proxy|all_proxy|no_proxy|node_options|node_use_env_proxy|node_tls_reject_unauthorized|npm_config_.*|pip_.*|uv_.*|git_config_.*|git_ssl_no_verify|pnpm_registry|.*_api_key|.*_auth_token|.*_access_token)$/i;

function clean(env: Environment): Record<string, string> {
  return Object.fromEntries(Object.entries(env).filter((entry): entry is [string, string] =>
    typeof entry[1] === 'string' && !sensitive.test(entry[0]) && !configFiles.has(entry[0].toUpperCase())));
}

function toolConfigPath(key: string, value: string, source: Environment): string {
  if (!/^%ProgramData%[\\/]/i.test(value)) return value;
  const root = Object.entries(source).find(([name]) => name.toUpperCase() === 'PROGRAMDATA')?.[1];
  const suffix = value.slice(14);
  if (!root || !/^[a-z]:[\\/]/i.test(root) || /["%\r\n\0]/.test(root) ||
      !suffix || /[:"%]/.test(suffix) || /^[\\/]/.test(suffix)) throw new Error('INVALID_TOOL_PATH: ' + key);
  const file = win32.resolve(root, suffix);
  const rel = win32.relative(root, file);
  if (!rel || rel === '..' || rel.startsWith('..\\') || win32.isAbsolute(rel)) throw new Error('INVALID_TOOL_PATH: ' + key);
  return file;
}

function toolSettings(source: Environment): Record<string, string> {
  const settings: Record<string, string> = {};
  for (const [name, value] of Object.entries(source)) {
    const key = name.toUpperCase();
    const raw = value && configFiles.has(key) ? toolConfigPath(key, value, source) : value;
    if (!raw || /[\r\n\0]/.test(raw)) continue;
    if (proxyNames.includes(key)) {
      const target = validateIntranetModelOrServiceUrl(raw);
      if (!target.ok || new URL(raw).pathname !== '/' || new URL(raw).search) continue;
    } else if (registries.has(key)) {
      if (!raw.split(/\s+/).every(url => validateIntranetModelOrServiceUrl(url).ok)) continue;
    } else if (!configFiles.has(key) || !/^(?:[a-z]:[\\/]|\/)/i.test(raw)) continue;
    if (settings[key] && settings[key] !== raw) throw new Error('CONFLICTING_TOOL_SETTING: ' + key);
    settings[key] = raw;
    if (proxyNames.includes(key) || key.startsWith('NPM_CONFIG_')) settings[key.toLowerCase()] = raw;
  }
  return settings;
}

let managedToolSettings: Environment | undefined;
let managedProxyOrigins: string[] = [];

export function buildRoleEnvironment(role: IntranetRole, source: Environment, extraHosts: readonly string[] = [],
  managed: Environment = managedToolSettings ?? source): Record<string, string> {
  return {
    ...clean(source),
    ...(role === 'tool' ? toolSettings(managed) : {}),
    ...mergeCaseInsensitiveNoProxy(managed, extraHosts),
  };
}

export function isolateControlEnvironment(env: Record<string, string | undefined>): void {
  if (!managedToolSettings) {
    managedToolSettings = Object.freeze({ ...toolSettings(env), ...mergeCaseInsensitiveNoProxy(env, []) });
    managedProxyOrigins = proxyNames.flatMap(key => managedToolSettings?.[key] ? [new URL(managedToolSettings[key]).origin] : []);
  }
  for (const key of Object.keys(env)) {
    if (sensitive.test(key) || configFiles.has(key.toUpperCase())) delete env[key];
  }
  Object.assign(env, mergeCaseInsensitiveNoProxy(managedToolSettings, []));
}

export function generateManagedShellWrapper(platform: string, shell: string, settings: Environment = managedToolSettings ?? {}) {
  const windows = platform === 'win32';
  const env = { ...toolSettings(settings), ...mergeCaseInsensitiveNoProxy(settings, []) };
  if (!(windows ? /^[a-z]:[\\/]/i : /^\//).test(shell)) throw new Error('ABSOLUTE_SHELL_REQUIRED');
  const quote = (value: string) => {
    if (/[\r\n\0]/.test(value) || (windows && /["%]/.test(value))) throw new Error('UNSAFE_SHELL_VALUE');
    return windows ? value : "'" + value.replaceAll("'", "'\\''") + "'";
  };
  const lines = windows ? ['@echo off', 'setlocal DisableDelayedExpansion'] : ['#!/bin/sh', 'set -eu'];
  for (const [name, value] of Object.entries(env)) {
    lines.push(windows ? 'set "' + name + '=' + quote(value) + '"' : 'export ' + name + '=' + quote(value));
  }
  lines.push(windows ? '"' + quote(shell) + '"' : 'exec ' + quote(shell) + ' "$@"', '');
  return { extension: windows ? '.cmd' : '.sh', content: lines.join(windows ? '\r\n' : '\n') };
}
