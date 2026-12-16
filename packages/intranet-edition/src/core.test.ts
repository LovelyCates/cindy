import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { checkBeforeProxy, buildRoleEnvironment, generateManagedShellWrapper, isolateControlEnvironment } from './split-proxy.ts';
import { assertPrivateAnswers } from './direct.ts';
import { initializeLocalProfile, intranetUserDataDir } from './local-bootstrap.ts';
import { installChromiumSwitches, installSessionWebRequestGuard } from './chromium-guard.ts';

test('Windows desktop verifies pinned built-ins independently of machine policy files', async t => {
  const { pluginPolicyEnvironment } = await import('./plugin-policy.ts');
  const { createHash } = await import('node:crypto');
  const dir = mkdtempSync(join(tmpdir(), 'desktop-seeds-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const [id, worker, harness] of [['dsh-acp', 'worker.js', 'dsh-acp.js'], ['opencode-acp', 'worker.cjs', 'harness.cjs']]) {
    const files: Record<string, string> = {};
    for (const name of ['ghost.json', worker, harness, 'main.js']) {
      const data = name === 'ghost.json' ? JSON.stringify({ id }) : name;
      writeFileSync(join(dir, name), data);
      files['official/' + id + '/' + name] = createHash('sha256').update(data).digest('hex');
    }
    const check = (name = worker) => pluginPolicyEnvironment(id, dir, join(dir, name), dir, files);
    assert.equal(check().CINDY_LOCAL_CLI, id);
    assert.equal(check(harness).CINDY_LOCAL_CLI, id);
    assert.throws(() => check('main.js'), /NOT_APPROVED/);
    assert.throws(() => pluginPolicyEnvironment('other', dir, join(dir, worker), dir, files), /NOT_APPROVED/);
    assert.throws(() => pluginPolicyEnvironment(id, dir, join(dir, worker), dir));
    for (const policy of ['plugin-policy.json', 'dsh-acp.json', 'opencode-acp.json', 'service-ca.pem']) {
      writeFileSync(join(dir, policy), '{');
      assert.equal(check().CINDY_LOCAL_CLI, id);
      rmSync(join(dir, policy));
    }
    writeFileSync(join(dir, 'plugin-policy.json'), JSON.stringify({ version: 1, plugins: {} }));
    assert.equal(check().CINDY_LOCAL_CLI, id);
    rmSync(join(dir, 'plugin-policy.json'));
    writeFileSync(join(dir, 'main.js'), 'changed');
    assert.throws(() => check(), /DIGEST/);
  }
});

const denied = [
  'https://api.openai.com', 'https://10.0.0.1.evil.com', 'https://a.corp.evil.test', 'https://notcorp',
  'http://[::ffff:8.8.8.8]', 'https://169.254.169.254', 'https://[fe80::1]', 'https://[64:ff9b::808:808]',
  'http://2130706433', 'http://0177.0.0.1', 'https://0x7f000001', 'https://0.0.0.0',
  'https://user@model.corp', 'https://evil.test\\@model.corp', 'https://model.\tcorp', '//model.corp',
  'https://%31%30.0.0.1', 'https://10.1', 'https://0x0a.0.0.1', 'https://[::]',
  'https://8.8.8.8', 'https://172.32.1.1', 'https://[ff02::1]', 'http://[2001:4860:4860::8888]',
  'https://a..corp', 'https://-bad.corp', 'https://model.corp#frag', 'https://model.corp:99999',
  'file:///tmp', 'ftp://model.corp', 'https://model.corp:', 'https://１０.０.０.１',
  'https://[::ffff:808:808]', 'https://224.0.0.1', 'https://255.255.255.255', 'https://127.1',
];
for (const url of denied) {
  test('deny before proxy ' + url, () => {
    for (const role of ['model', 'control', 'tool'] as const) assert.equal(checkBeforeProxy(role, url), 'DENY');
  });
}

test('direct and tool proxy routes enforce identity, HTTP and port', () => {
  const url = 'https://model.corp:8443/v1';
  assert.equal(checkBeforeProxy('model', url), 'MODEL_DIRECT');
  assert.equal(checkBeforeProxy('control', url), 'SERVICE_DIRECT');
  assert.equal(checkBeforeProxy('tool', url), 'TOOL_PROXY');
  assert.equal(checkBeforeProxy('model', url, { modelOrigins: ['https://model.corp'] }), 'DENY');
  assert.equal(checkBeforeProxy('control', url, { proxyOrigins: ['https://model.corp:8443'] }), 'DENY');
  assert.equal(checkBeforeProxy('tool', url, { directToolOrigins: ['https://model.corp:8443'] }), 'TOOL_DIRECT');
  assert.equal(checkBeforeProxy('model', 'http://10.1.2.3', { allowApprovedHttp: false }), 'DENY');
  assert.equal(checkBeforeProxy('model', 'http://[::1]:8888'), 'LOCAL');
  assert.equal(checkBeforeProxy('model', 'https://[fd24:8::1]'), 'MODEL_DIRECT');
});

test('all DNS answers must match the authority', () => {
  const privateIp = { address: '10.1.2.3' };
  assertPrivateAnswers('model.corp', [privateIp, { address: 'fd24:8::1' }]);
  for (const ip of ['127.0.0.1', '8.8.8.8', '::1', '2001:4860:4860::8888']) {
    assert.throws(() => assertPrivateAnswers('model.corp', [privateIp, { address: ip }]));
  }
  assert.throws(() => assertPrivateAnswers('localhost', [privateIp]));
  assert.throws(() => assertPrivateAnswers('model.corp', []));
});

const enterprise = {
  https_proxy: 'http://proxy.corp:3128', Http_Proxy: 'http://proxy.corp:3128',
  NO_PROXY: 'registry.corp,*,localhost', no_proxy: 'REGISTRY.corp,build.corp',
  npm_config_userconfig: 'C:\\Program Data\\.npmrc', PIP_CONFIG_FILE: 'C:\\Program Data\\pip.conf',
  NODE_EXTRA_CA_CERTS: 'C:\\Certs\\org.pem', SSL_CERT_FILE: 'C:\\Certs\\org.pem',
  PIP_INDEX_URL: 'https://pip.corp/simple', UV_INDEX_URL: 'https://uv.corp',
  OPENAI_API_KEY: 'dummy', NODE_USE_ENV_PROXY: '1', NODE_OPTIONS: '--inspect',
};

test('mixed Windows casing and tool-only proxy and CA restoration', () => {
  for (const role of ['model', 'control', 'tool'] as const) {
    const result = buildRoleEnvironment(role, enterprise, ['model.corp'], enterprise);
    assert.equal(result.NO_PROXY, result.no_proxy);
    assert.equal(result.NO_PROXY, 'registry.corp,localhost,build.corp,127.0.0.1,::1,model.corp');
    assert.equal(result.OPENAI_API_KEY, undefined);
    assert.equal(result.NODE_OPTIONS, undefined);
    assert.equal(result.NODE_USE_ENV_PROXY, undefined);
    assert.equal(result.HTTPS_PROXY, result.https_proxy);
    assert.equal(result.HTTP_PROXY, result.http_proxy);
    assert.equal(result.HTTP_PROXY, role === 'tool' ? enterprise.Http_Proxy : undefined);
    assert.equal(result.NODE_EXTRA_CA_CERTS, role === 'tool' ? enterprise.NODE_EXTRA_CA_CERTS : undefined);
    assert.equal(result.NPM_CONFIG_USERCONFIG, role === 'tool' ? enterprise.npm_config_userconfig : undefined);
    assert.equal(result.PIP_CONFIG_FILE, role === 'tool' ? enterprise.PIP_CONFIG_FILE : undefined);
  }
  const env = { ...enterprise };
  isolateControlEnvironment(env);
  assert.equal(env.https_proxy, undefined);
  assert.equal(buildRoleEnvironment('tool', { HTTPS_PROXY: 'http://outside.test' }).HTTPS_PROXY, enterprise.https_proxy);
});

test('wrapper rendering, no external endpoints or shell injection', () => {
  const cli = generateManagedShellWrapper('win32', 'C:\\Shell\\cmd.exe', enterprise);
  assert.equal(cli.extension, '.cmd');
  assert.ok(cli.content.includes('set "HTTPS_PROXY=http://proxy.corp:3128"\r\n'));
  assert.ok(cli.content.includes('set "no_proxy='));
  assert.ok(!cli.content.includes('dummy'));
  assert.throws(() => generateManagedShellWrapper('win32', 'C:\\bad"path', enterprise));
  const posix = generateManagedShellWrapper('linux', '/bin/sh', { ...enterprise, PIP_INDEX_URL: 'https://outside.test' });
  assert.ok(!posix.content.includes('outside.test'));
  assert.equal(posix.extension, '.sh');
  if (process.platform !== 'win32') {
    const result = spawnSync('/bin/sh', ['-s', '--', '-c', 'printf %s "$HTTPS_PROXY"'], { input: posix.content, encoding: 'utf8', env: {} });
    assert.equal(result.stdout, enterprise.https_proxy);
  }
});

test('local bootstrap is idempotent, rejects nonlocal sessions and preserves unrelated data', t => {
  assert.equal(intranetUserDataDir('C:\\Users\\Name\\AppData\\Roaming', 'win32'), 'C:\\Users\\Name\\AppData\\Roaming\\CindyIntranet');
  assert.equal(intranetUserDataDir('/home/user/.config', 'linux'), '/home/user/.config/CindyIntranet');
  const root = mkdtempSync(join(tmpdir(), 'intranet-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = intranetUserDataDir(root);
  assert.equal(initializeLocalProfile(dir), 'local-v1');
  const file = join(dir, 'app-session.json');
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { activeMode: 'local' });
  assert.equal(initializeLocalProfile(dir), 'local-v1');
  writeFileSync(file, '{"activeMode":"cloud"}');
  assert.throws(() => initializeLocalProfile(dir));
  assert.equal(readFileSync(file, 'utf8'), '{"activeMode":"cloud"}');
});

test('Chromium flags retain existing component flags', () => {
  const switches = new Map([['disable-features', 'SkiaGraphite'], ['remote-debugging-port', '9222']]);
  installChromiumSwitches({ getSwitchValue: k => switches.get(k) ?? '', appendSwitch: (k,v) => switches.set(k,v ?? ''), removeSwitch: k => switches.delete(k) });
  assert.match(switches.get('disable-features')!, /SkiaGraphite,DnsOverHttps/);
  assert.match(switches.get('host-resolver-rules')!, /~NOTFOUND/);
  assert.ok(switches.has('no-proxy-server'));
  assert.ok(!switches.has('remote-debugging-port'));
});

type Receiver = (details: { url: string }, reply: (result: { cancel: boolean }) => void) => void;
function fixture(failure = '') {
  let native!: Receiver;
  let binds = 0;
  let reentrant!: Promise<void>;
  const session = {
    webRequest: { onBeforeRequest(listener: Receiver) { native = listener; binds++; } },
    setSpellCheckerEnabled(enabled: boolean) {
      assert.equal(enabled, false);
      reentrant = installSessionWebRequestGuard(session);
      if (failure === 'sync') throw new Error('sync');
    },
    async setProxy(config: object) {
      assert.deepEqual(config, { mode: 'direct' });
      if (failure === 'async') throw new Error('async');
    },
    async closeAllConnections() {},
  };
  const send = (url: string) => new Promise<boolean>(resolve => native({ url }, result => resolve(result.cancel)));
  return { session, send, binds: () => binds, reentrant: () => reentrant };
}

test('late listener cannot overwrite or relax the single native slot', async () => {
  const f = fixture();
  const pending = installSessionWebRequestGuard(f.session);
  assert.equal(pending, f.reentrant());
  assert.equal(await f.send('file:///pending'), true);
  await pending;
  assert.equal(await f.send('file:///allowed'), false);
  assert.equal(await f.send('https://example.invalid'), true);
  assert.equal(await f.send('file://remote/share'), true);
  const wr = f.session.webRequest;
  wr.onBeforeRequest((_d, reply) => reply({ cancel: true }));
  wr.onBeforeRequest((_d, reply) => reply({ cancel: false }));
  assert.equal(await f.send('file:///denied'), true);
  assert.throws(() => wr.onBeforeRequest(null as never));
  assert.throws(() => Object.defineProperty(wr, 'onBeforeRequest', { value: () => {} }));
  assert.equal(f.binds(), 1);
});

for (const kind of ['sync', 'async']) {
  test('sticky guard failure ' + kind, async () => {
    const f = fixture(kind);
    const first = installSessionWebRequestGuard(f.session);
    await assert.rejects(first, new RegExp(kind));
    assert.equal(first, f.reentrant());
    assert.equal(first, installSessionWebRequestGuard(f.session));
    assert.equal(await f.send('file:///never'), true);
    assert.equal(f.binds(), 1);
  });
}

test('hanging and throwing rules deny requests', async () => {
  for (const rule of [() => {}, () => { throw new Error('rule'); }]) {
    const f = fixture();
    await installSessionWebRequestGuard(f.session);
    f.session.webRequest.onBeforeRequest(rule);
    assert.equal(await f.send('file:///denied'), true);
  }
});

test('failed slot freeze leaves the native deny rule active', async () => {
  const f = fixture();
  Object.freeze(f.session.webRequest);
  const first = installSessionWebRequestGuard(f.session);
  await assert.rejects(first, TypeError);
  assert.equal(first, installSessionWebRequestGuard(f.session));
  assert.equal(await f.send('file:///blocked'), true);
  assert.equal(f.binds(), 1);
});

test('tool config resolves ProgramData once and rejects traversal', () => {
  const config = (value: string) => buildRoleEnvironment('tool', {}, [], {
    pRogramDATA: 'C:\\Program Data', PIP_CONFIG_FILE: value,
  });
  assert.equal(config('%programDATA%\\Company\\pip.ini').PIP_CONFIG_FILE, 'C:\\Program Data\\Company\\pip.ini');
  for (const path of ['..\\escape', 'D:\\escape', '%USERPROFILE%', '"quoted"']) {
    assert.throws(() => config('%ProgramData%\\' + path), /PIP_CONFIG_FILE/);
  }
  assert.ok(!generateManagedShellWrapper('win32', 'C:\\Shell\\cmd.exe').content.includes('%*'));
});

test('direct transport rejects all 3xx and cancels pending bodies', async () => {
  const { rejectIntranetRedirect } = await import('./direct.ts');
  for (const status of [300, 304, 307, 399]) {
    let cancelled = false;
    await assert.rejects(rejectIntranetRedirect({ status, body: { async cancel() { cancelled = true; } } }), /REDIRECT_DENIED/);
    assert.equal(cancelled, true);
  }
  assert.equal((await rejectIntranetRedirect({ status: 200 })).status, 200);
});

test('plugin policy checks approved entries, companion code and service CA', async t => {
  const { createHash } = await import('node:crypto');
  const { pluginPolicyEnvironment } = await import('./plugin-policy.ts');
  const dir = mkdtempSync(join(tmpdir(), 'intranet-policy-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const save = (name: string, data: string) => {
    writeFileSync(join(dir, name), data);
    return createHash('sha256').update(data).digest('hex');
  };
  const entry = join(dir, 'worker.js');
  const check = () => pluginPolicyEnvironment('demo', dir, entry, dir);
  assert.throws(check);
  const files = { 'ghost.json': save('ghost.json', '{"id":"demo"}'), 'worker.js': save('worker.js', 'entry'), 'lib.js': save('lib.js', 'code') };
  save('plugin-policy.json', JSON.stringify({ version: 1, serviceCaSha256: save('service-ca.pem', 'ca'),
    plugins: { demo: { entries: ['worker.js'], files } } }));
  assert.equal(check().NODE_EXTRA_CA_CERTS, join(dir, 'service-ca.pem'));
  assert.throws(() => pluginPolicyEnvironment('demo', dir, join(dir, 'lib.js'), dir));
  save('service-ca.pem', 'wrong');
  assert.throws(check, /DIGEST/);
  save('service-ca.pem', 'ca');
  save('lib.js', 'changed');
  assert.throws(check, /DIGEST/);
});
