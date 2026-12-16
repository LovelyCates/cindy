import { lstatSync, linkSync, mkdirSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { posix, win32, join } from 'node:path';

export const LOCAL_INTRANET_OWNER = 'local-v1';

export function intranetUserDataDir(appData: string, platform: string = process.platform): string {
  const paths = platform === 'win32' ? win32 : posix;
  if (!paths.isAbsolute(appData)) throw new Error('INVALID_APP_DATA');
  return paths.join(appData, 'CindyIntranet');
}

export function initializeLocalProfile(directory: string): string {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  if (!lstatSync(directory).isDirectory()) throw new Error('UNSAFE_PROFILE_DIRECTORY');
  const session = join(directory, 'app-session.json');
  if (!lstatSync(session, { throwIfNoEntry: false })) {
    if (readdirSync(directory).some(name => /^(owners|auth|credentials|cindy-.*\.db)/i.test(name))) {
      throw new Error('INTRANET_PROFILE_RECOVERY_REQUIRED');
    }
    const temporary = join(directory, '.local-' + randomUUID());
    writeFileSync(temporary, JSON.stringify({ activeMode: 'local' }), { mode: 0o600, flag: 'wx', flush: true });
    try {
      linkSync(temporary, session);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    } finally {
      unlinkSync(temporary);
    }
  }
  const file = lstatSync(session);
  if (!file.isFile() || file.size > 65536 || JSON.parse(readFileSync(session, 'utf8'))?.activeMode !== 'local') {
    throw new Error('INTRANET_PROFILE_RECOVERY_REQUIRED');
  }
  return LOCAL_INTRANET_OWNER;
}
