import { app, session } from 'electron';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { isIntranetEdition } from '@cindy/intranet-edition/contracts';
import { installChromiumSwitches, installSessionWebRequestGuard } from '@cindy/intranet-edition/chromium-guard';
import { initializeLocalProfile, intranetUserDataDir } from '@cindy/intranet-edition/local-bootstrap';
import { isolateControlEnvironment } from '@cindy/intranet-edition/split-proxy';

function abortStartup(): void {
  app.exit(1);
}

if (isIntranetEdition()) {
  isolateControlEnvironment(process.env);
  delete process.env.XDT_UI_MOCK;
  installChromiumSwitches(app.commandLine);
  app.on('session-created', ses => {
    void installSessionWebRequestGuard(ses).catch(abortStartup);
  });
  void app.whenReady().then(() => {
    app.configureHostResolver({ secureDnsMode: 'off' });
    return installSessionWebRequestGuard(session.defaultSession);
  }).catch(abortStartup);
  if (process.argv.some(value => /^--(?:user-data-dir|isolated)(?:=|$)/.test(value))) {
    throw new Error('INTRANET_PROFILE_OVERRIDE_DENIED');
  }
  const smokeRoot = process.argv.includes('--smoke-test')
    ? mkdtempSync(join(app.getPath('temp'), 'cindy-intranet-smoke-'))
    : undefined;
  if (smokeRoot) {
    process.on('exit', () => {
      try { rmSync(smokeRoot, { recursive: true, force: true }); } catch { /* Windows may still hold locks. */ }
    });
  }
  const directory = intranetUserDataDir(smokeRoot ?? app.getPath('appData'));
  process.env.XDT_USER_DATA_DIR = directory;
  process.argv.push('--user-data-dir=' + directory);
  initializeLocalProfile(directory);
  app.setPath('userData', directory);
  app.setPath('sessionData', directory);
}

void import('../main/index.js').catch(abortStartup);
