import { app, session } from 'electron';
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
  const directory = intranetUserDataDir(app.getPath('appData'));
  if (process.argv.some(value => /^--(?:user-data-dir|isolated)(?:=|$)/.test(value))) {
    throw new Error('INTRANET_PROFILE_OVERRIDE_DENIED');
  }
  process.env.XDT_USER_DATA_DIR = directory;
  process.argv.push('--user-data-dir=' + directory);
  initializeLocalProfile(directory);
  app.setPath('userData', directory);
  app.setPath('sessionData', directory);
}

void import('../main/index.js').catch(abortStartup);
