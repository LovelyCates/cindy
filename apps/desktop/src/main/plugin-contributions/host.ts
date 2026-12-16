import { isIntranetEdition } from '@cindy/intranet-edition/contracts';
import { assertIntranetTarget } from '@cindy/intranet-edition/split-proxy';
import { outboundFetch } from '../maker-host/outbound-fetch.desktop.js';
import { app, net } from 'electron';
import * as auth from '../authManager.js';
import { getResolvedMainLocale } from '../i18n.desktop.js';
import { createLogger } from '../logger.js';
import { ownerScopedUserDataPath } from '../appSessionState.js';
import { isPassiveSharedUserDataInstance, onAuthStateChange } from '../authManager.js';
import { getGhostManager } from '../cindy-brain/index.js';
import { getClientEndpoint } from '../clientEndpointsService.js';
import { onQuit } from '../lifecycle.js';
import { putLocalFile } from '../plugin-publisher/putObject.js';
import { ServerApiError } from '../serverApiClient.desktop.js';
import { ContributionApi } from './api.js';
import { createContributionsRuntime } from './contributionsRuntimeCore.js';
import {
  assertContributionOwner,
  assertPreparedInstallation,
  assertPreparedContent,
  contributionAccountKey,
  getPreparedContribution,
  prepareInstalledContribution,
  releasePreparedContribution,
  readContributionInstallation,
} from './prepared.js';

const runtime = createContributionsRuntime({
  api: (assertCaller, scope) => new ContributionApi(assertCaller, scope),
  prepared: {
    assertContributionOwner: owner => assertContributionOwner(owner),
    assertPreparedInstallation: entry => assertPreparedInstallation(entry),
    assertPreparedContent: entry => assertPreparedContent(entry),
    contributionAccountKey: () => contributionAccountKey(),
    getPreparedContribution: id => getPreparedContribution(id),
    prepareInstalledContribution: (id, source, expected, assertCurrent) => prepareInstalledContribution(id, source, expected, assertCurrent),
    releasePreparedContribution: id => releasePreparedContribution(id),
    readContributionInstallation: (id, expected) => readContributionInstallation(id, expected),
  },
  manager: () => getGhostManager(),
  contributionPath: name => ownerScopedUserDataPath('plugin-contributions', name),
  ledgerPath: () => ownerScopedUserDataPath('plugin-market', 'ledger.v1.json'),
  passive: () => isPassiveSharedUserDataInstance(),
  endpoint: () => getClientEndpoint('pluginApiBaseUrl'),
  development: () => !app.isPackaged,
  putLocalFile: (handle, options) => putLocalFile(handle, options),
  isServerApiError: (error): error is ServerApiError => error instanceof ServerApiError,
  clientVersion: () => app.getVersion(),
  queryTransport: { auth, locale: getResolvedMainLocale, log: createLogger('plugin-contributions') },
  outboundFetch: (url, init) => {
    if (!isIntranetEdition()) return net.fetch(url instanceof URL ? url.href : url, init);
    const target = typeof url === 'string' ? url : url instanceof URL ? url.href : url.url;
    assertIntranetTarget(target);
    return outboundFetch(url, { ...init, redirect: 'error' });
  },
  watch({ authChanged, quit }) {
    onAuthStateChange(authChanged);
    onQuit('plugin-contributions', quit, 'sync');
  },
});

export const {
  mapContributionError,
  prepareContribution,
  submitContribution,
  contributionTransferStatus,
  cancelContribution,
  listMyPlugins,
  myPluginDetail,
  setPluginAnonymity,
  myPluginSubmission,
  myPluginReleases,
  cancelPluginReview,
  myPluginReviewTarget,
} = runtime;

export function discardContribution(preparedId: string): Promise<void> {
  return runtime.discardContribution(preparedId);
}
