// Same-origin deployment of the family and recovery artifacts with a retained outbox.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const {execFileSync} = require('node:child_process');
const {chromium} = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const {fixture} = require('./import-fixture.cjs');
const {openAccount} = require('./account-navigation.cjs');

async function main() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'hsk-recovery-test-'));
  const compile = mode => {
    const dir = path.join(directory, mode);
    execFileSync(process.execPath, [path.join(__dirname, '../scripts/build-family-release.cjs'), dir], {
      env: {
        ...process.env,
        HSK_RELEASE_MODE: mode,
        HSK_SUPABASE_URL: 'https://qa-placeholder.supabase.co',
        HSK_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_nonfunctional_fixture',
      },
    });
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'offline-manifest.json')));
    const files = new Map(manifest.resources.map(item => [item.url, fs.readFileSync(path.join(dir, item.url))]));
    for (const name of ['sw.js', 'offline-manifest.js', 'offline-manifest.json']) files.set(name, fs.readFileSync(path.join(dir, name)));
    return {manifest, files};
  };
  let browser, server;
  try {
    const family = compile('family'), recovery = compile('recovery');
    assert.notEqual(family.manifest.version, recovery.manifest.version);
    let active = family;
    server = http.createServer((request, response) => {
      const pathname = new URL(request.url, 'http://localhost').pathname;
      if (!pathname.startsWith('/hsk-quest/')) return response.writeHead(404).end();
      const name = decodeURIComponent(pathname.slice('/hsk-quest/'.length)) || 'index.html';
      if (name === '__legacy-fixture') {
        return response.writeHead(200, {'Content-Type':'text/html'}).end('<!doctype html><title>Legacy fixture</title>');
      }
      const bytes = active.files.get(name);
      if (!bytes) return response.writeHead(404).end();
      const contentTypes = {'.js':'text/javascript', '.json':'application/json', '.html':'text/html', '.css':'text/css', '.mp3':'audio/mpeg'};
      response.writeHead(200, {'Content-Type':contentTypes[path.extname(name)] || 'application/octet-stream', 'Cache-Control':'no-store'}).end(bytes);
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const url = `http://127.0.0.1:${server.address().port}/hsk-quest/`;
    browser = await chromium.launch({headless:true, channel:'chrome'});
    const context = await browser.newContext();
    await context.route('https://qa-placeholder.supabase.co/**', request => request.abort());
    let page = await context.newPage();
    const ready = () => page.waitForFunction(() => typeof state !== 'undefined' && !!state && !busy);
    const snapshot = () => page.evaluate(() => HSKStorage.atomic(db, ['state','sync_meta','outbox'], 'readonly', (tx, out) => {
      const requests = [tx.objectStore('state').get('main'), tx.objectStore('sync_meta').getAll(), tx.objectStore('outbox').getAll()];
      let remaining = requests.length;
      for (const request of requests) request.onsuccess = () => {
        if (--remaining === 0) out(requests.map(item => item.result));
      };
    }));
    const install = async () => {
      await openAccount(page);
      const button = page.locator('[data-action="offline-download"]');
      await button.click();
    };
    const installed = () => page.getByText('Доступно без интернета', {exact:true}).waitFor();
    const history = await fixture();
    // This scenario seeds a bound profile after the v1 upgrade. T07 tests cover
    // the ID map for pre-existing attempts whose saved document has no ID.
    history.sessions[0].id = 'qa-legacy-first-attempt';
    const legacy = {...history, session:null};
    await page.goto(url + '__legacy-fixture');
    await page.evaluate(initial => new Promise((resolve, reject) => {
      const request = indexedDB.open('hsk-quest-v1', 1);
      request.onerror = () => reject(request.error);
      request.onupgradeneeded = () => request.result.createObjectStore('state');
      request.onsuccess = () => {
        const connection = request.result;
        const tx = connection.transaction('state', 'readwrite');
        tx.onabort = () => { connection.close(); reject(tx.error); };
        tx.oncomplete = () => { connection.close(); resolve(); };
        tx.objectStore('state').put(initial, 'main');
      };
    }), legacy);
    await page.goto(url);
    await ready();
    assert.equal(await page.evaluate(() => db.version), 3);
    assert.deepEqual((await snapshot())[0], legacy);
    await install();
    await installed();
    await page.waitForFunction(() => !!navigator.serviceWorker.controller);
    await page.evaluate(async () => {
      await HSKQueue.bindForTesting(db, {profile_id:'qa-recovery-student', learner_id:'qa-recovery-learner'});
      await act('start');
      selection = 0;
      await act('check');
      navigate('home');
    });
    const initial = await snapshot();
    assert.ok(initial[2].length >= 2);

    active = recovery;
    await install();
    await page.getByText(/Обновление скачано и проверено/).waitFor();
    await page.close();
    await new Promise(resolve => setTimeout(resolve, 500));
    await context.setOffline(true);
    page = await context.newPage();
    await page.goto(url);
    await ready();
    assert.equal(await page.evaluate(() => HSK_BUILD), recovery.manifest.version);
    assert.equal(await page.evaluate(() => HSK_SYNC_CONFIG), null);
    assert.deepEqual(await snapshot(), initial);
    await page.evaluate(async () => {
      await act('resume');
      await act('next');
      selection = 0;
      await act('check');
    });
    const resumed = await snapshot();
    assert.equal(resumed[0].session.answers.length, initial[0].session.answers.length + 1);
    assert.ok(resumed[2].length > initial[2].length);
    assert.ok(initial[2].every(item => resumed[2].some(saved => saved.operation_id === item.operation_id)));
    console.log('PASS Pages: v1 to v3 preserves history; recovery preserves progress, binding and outbox after offline restart');
  } finally {
    await browser?.close();
    if (server?.listening) await new Promise(resolve => server.close(resolve));
    fs.rmSync(directory, {recursive:true, force:true});
  }
}

main().catch(error => {console.error(error.message); process.exitCode = 1});
