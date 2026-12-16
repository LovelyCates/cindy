import { lookup } from 'node:dns';
import type { LookupFunction } from 'node:net';
import { validateIntranetModelOrServiceUrl } from './contracts.ts';

export function assertPrivateAnswers(host: string, answers: readonly { address: string }[]): void {
  const target = validateIntranetModelOrServiceUrl('https://' + host);
  if (!target.ok || !answers.length || answers.some(({ address }) => {
    const value = address.includes(':') ? '[' + address + ']' : address;
    const answer = validateIntranetModelOrServiceUrl('https://' + value);
    return !answer.ok || !(target.isLoopback ? answer.isLoopback : answer.isPrivateIp);
  })) throw new Error('INTRANET_DNS_DENIED');
}

export const intranetLookup: LookupFunction = (host, options, callback) => {
  if (!validateIntranetModelOrServiceUrl('https://' + host).ok) {
    callback(new Error('INTRANET_TARGET_DENIED'), '', 0);
    return;
  }
  lookup(host, { all: true, verbatim: true }, (error, answers) => {
    if (error) return callback(error, '', 0);
    try { assertPrivateAnswers(host, answers); }
    catch { return callback(new Error('INTRANET_DNS_DENIED'), '', 0); }
    const usable = answers.filter(entry => !options.family || entry.family === options.family);
    if (!usable.length) return callback(new Error('INTRANET_FAMILY_DENIED'), '', 0);
    if (options.all) callback(null, usable);
    else callback(null, usable[0].address, usable[0].family);
  });
};

export async function rejectIntranetRedirect<T extends { status: number; body?: { cancel(): Promise<unknown> } | null }>(response: T): Promise<T> {
  if (response.status < 300 || response.status >= 400) return response;
  await response.body?.cancel().catch(() => undefined);
  throw new Error('INTRANET_REDIRECT_DENIED');
}
