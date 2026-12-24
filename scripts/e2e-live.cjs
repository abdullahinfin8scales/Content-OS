// Live documents end to end, in two browsers, against the real Supabase project:
// typing shows on the other screen as it happens, cursors with names, title,
// status, new documents, typing at the same time, offline typing, putting an older
// version back, view only, unsharing, and an outsider who tries to listen in. Three throwaway accounts
// (e2e-<run>-…@example.com), deleted at the end; the owner's data is never touched.
//
// Run: `npm run dev:cloud` (port 5174), then `node scripts/e2e-live.cjs`, with the
// same environment variables as e2e-team.cjs (see its header).
const { chromium } = (() => {
  try {
    return require('playwright');
  } catch {
    return require('playwright-core');
  }
})();
const { execFileSync } = require('child_process');
const crypto = require('crypto');
const zlib = require('zlib');
const { readFileSync } = require('fs');
const { join } = require('path');
const { createClient } = require('@supabase/supabase-js');

const APP = process.env.APP_URL || 'http://localhost:5174/';
const REF = 'hflykhxvnrcuuxsvoffg';
const SUPA = `https://${REF}.supabase.co`;
const KEY = readFileSync(join(__dirname, '../.env.cloud'), 'utf8').match(/VITE_SUPABASE_PUBLISHABLE_KEY=(\S+)/)[1];
const RUN = Date.now().toString(36);
const person = (who, name) => ({ email: `e2e-${RUN}-${who}@example.com`, name, password: 'e2e-' + Math.random().toString(36).slice(2) + '-Pw!' });
const A = person('ann', 'Ann Owner');
const B = person('bob', 'Bob Mate');
const C = person('eve', 'Eve Outside');
const results = [];
const check = (name, ok, extra) => results.push(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra !== undefined ? '  ' + JSON.stringify(extra) : ''}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const auth = process.env.SUPABASE_ACCESS_TOKEN ? ['-H', `Authorization: Bearer ${process.env.SUPABASE_ACCESS_TOKEN}`] : [];
const mgmt = (path, method = 'GET', body) =>
  JSON.parse(
    execFileSync(
      'curl',
      ['-sS', '--max-time', '60', '-X', method, `https://api.supabase.com/v1/projects/${REF}${path}`, '-H', 'Content-Type: application/json', ...auth, ...(body ? ['--data-binary', JSON.stringify(body)] : [])],
      { encoding: 'utf8' },
    ),
  );
const sql = (query) => mgmt('/database/query', 'POST', { query });

/** A PNG of random colours, `size` pixels square (it can't be compressed: 260 is about 200 KB). */
function noisePng(size) {
  const raw = Buffer.alloc(size * (size * 3 + 1));
  crypto.randomFillSync(raw);
  for (let y = 0; y < size; y++) raw[y * (size * 3 + 1)] = 0;
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(zlib.crc32(body), body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(size, 0);
  head.writeUInt32BE(size, 4);
  head.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

/** Joins a channel from outside the app. Resolves with the status and what it heard. */
async function spy(who, topic, { sendAs } = {}) {
  const sb = createClient(SUPA, KEY, { auth: { persistSession: false } });
  await sb.auth.signInWithPassword({ email: who.email, password: who.password });
  const heard = [];
  const ch = sb.channel(topic, { config: { private: true, broadcast: { self: false } } });
  ch.on('broadcast', { event: '*' }, (m) => heard.push(m));
  const status = await new Promise((resolve) => {
    ch.subscribe((s) => resolve(s));
    setTimeout(() => resolve('NO ANSWER'), 12000);
  });
  if (sendAs && status === 'SUBSCRIBED') await ch.send({ type: 'broadcast', event: 'm', payload: sendAs });
  return { status, heard, close: () => sb.removeAllChannels() };
}

async function main() {
  const service = mgmt('/api-keys?reveal=true').find((k) => k.name === 'service_role').api_key;
  const admin = { apikey: service, Authorization: `Bearer ${service}`, 'Content-Type': 'application/json' };
  for (const p of [A, B, C]) {
    const made = await (await fetch(`${SUPA}/auth/v1/admin/users`, { method: 'POST', headers: admin, body: JSON.stringify({ email: p.email, password: p.password, email_confirm: true, user_metadata: { name: p.name } }) })).json();
    p.id = made.id;
  }
  const share = (role) =>
    role === null
      ? fetch(`${SUPA}/rest/v1/space_members?member_id=eq.${B.id}`, { method: 'DELETE', headers: admin })
      : fetch(`${SUPA}/rest/v1/space_members`, { method: 'POST', headers: { ...admin, Prefer: 'resolution=merge-duplicates' }, body: JSON.stringify({ owner_id: A.id, space_id: A.space, member_id: B.id, role }) });

  const browser = await chromium.launch({
    ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}),
    ...(process.env.HTTPS_PROXY ? { proxy: { server: process.env.HTTPS_PROXY, bypass: 'localhost,127.0.0.1' } } : {}),
  });
  const errors = [];
  const signIn = async (who) => {
    const ctx = await browser.newContext({ viewport: { width: 1360, height: 860 } });
    const page = await ctx.newPage();
    page.on('pageerror', (e) => errors.push(`${who.name}: ${e.message}`));
    page.on('crash', () => errors.push(`${who.name}: the test browser crashed (this PC out of memory?), run it again`));
    page.on('console', (m) => {
      if (m.type() === 'error' && !/Failed to load resource|favicon|ERR_INTERNET_DISCONNECTED|WebSocket/.test(m.text())) errors.push(`${who.name}: ${m.text()}`);
    });
    await page.goto(APP);
    await page.fill('#auth-email', who.email);
    await page.fill('#auth-password', who.password);
    await page.click('button:has-text("Sign in")');
    await page.waitForSelector('#auth-email', { state: 'detached', timeout: 30000 });
    await page.evaluate(() => (location.hash = '#content'));
    return page;
  };
  const body = (page) => page.locator('[aria-label="Document body"]');
  /** The text without other people's cursor labels. */
  const read = (page) =>
    body(page).evaluate((el) => {
      const copy = el.cloneNode(true);
      copy.querySelectorAll('.live-caret').forEach((x) => x.remove());
      return [...copy.children].map((x) => x.textContent.replace(/⁠/g, '')).join('\n');
    });
  /** Waits until the page shows it; returns how long that took (ms), or null. */
  const sees = async (page, test, ms = 15000) => {
    const t = Date.now();
    while (Date.now() - t < ms) {
      if (await test(page)) return Date.now() - t;
      await sleep(50);
    }
    return null;
  };
  const seesText = (page, what, ms) => sees(page, async (p) => (await read(p)).includes(what), ms);
  const shot = async (page, name) => {
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/live-${name}.png` });
  };

  try {
    /* ---------------- Ann: a space and a document ---------------- */
    const a = await signIn(A);
    await a.click('button:has-text("Create your first space")');
    await a.fill('[aria-label="Space name"]', 'Live space');
    await a.press('[aria-label="Space name"]', 'Enter');
    await a.waitForSelector('[aria-label="Spaces"] >> text="Live space"');
    await a.getByRole('button', { name: 'New document', exact: true }).first().click();
    await a.getByRole('button', { name: 'Create', exact: true }).click();
    await a.waitForFunction(() => location.hash.startsWith('#doc-'));
    await a.locator('[aria-label="Title"]').fill('Launch post');
    await a.locator('[aria-label="Title"]').press('Enter');
    await a.keyboard.type('First line');
    await a.keyboard.press('Enter');
    await a.keyboard.type('Second line');
    const docHash = await a.evaluate(() => location.hash);
    const docId = docHash.slice('#doc-'.length);
    for (let i = 0; i < 30 && !A.space; i++) {
      await sleep(500);
      A.space = sql(`select r.id from public.records r where r.user_id = '${A.id}' and r.kind = 'space' and exists (select 1 from public.records c where c.user_id = r.user_id and c.kind = 'content' and c.id = '${docId}')`)[0]?.id;
    }

    /* ---------------- shared while Bob is looking: appears by itself ---------------- */
    const b = await signIn(B);
    await b.waitForSelector('button:has-text("Create your first space")');
    await sleep(2500);
    await share('editor');
    const appeared = await sees(b, (p) => p.locator('[aria-label="Shared with me"] >> text="Launch post"').isVisible());
    check('A space shared with Bob appears without reloading', appeared !== null, { ms: appeared });
    await b.locator('[aria-label="Shared with me"] >> text="Launch post"').click();
    await b.waitForFunction(() => location.hash.startsWith('#doc-'));
    check('Both see who else is there', (await sees(a, (p) => p.locator('.live-badge[aria-label^="Bob Mate"]').isVisible())) !== null && (await sees(b, (p) => p.locator('.live-badge[aria-label^="Ann Owner"]').isVisible())) !== null);

    /* ---------------- typing shows live, both ways ---------------- */
    await body(a).click();
    await a.keyboard.press('Control+End');
    await a.keyboard.type(' typed by Ann', { delay: 35 });
    const toB = await seesText(b, 'Second line typed by Ann');
    check('Ann’s typing shows on Bob’s screen as it happens', toB !== null && toB < 1500, { ms: toB });
    check('Bob sees Ann’s name on her cursor', (await sees(b, async (p) => (await p.locator('.live-caret-name').count()) === 1 && (await p.locator('.live-caret-name').innerText()) === 'Ann Owner', 3000)) !== null);
    check('Bob’s status bar says who is writing', await b.locator('text=Ann Owner is writing…').isVisible());
    await shot(b, '1-bob-sees-ann');
    await body(b).click();
    await sleep(100);
    await b.keyboard.press('Control+Home');
    await sleep(60);
    await b.keyboard.press('End');
    await b.keyboard.type(' typed by Bob', { delay: 35 });
    const toA = await seesText(a, 'First line typed by Bob');
    check('Bob’s typing shows on Ann’s screen as it happens', toA !== null && toA < 1500, { ms: toA });
    await shot(a, '2-ann-sees-bob');

    /* ---------------- at the same time, in the same line ---------------- */
    await a.keyboard.press('Control+End');
    await a.keyboard.press('Enter');
    await a.keyboard.type('middle');
    await seesText(b, 'middle');
    await b.keyboard.press('Control+End');
    await b.keyboard.press('Home');
    await Promise.all([a.keyboard.type(' ann ann ann ann ann', { delay: 45 }), b.keyboard.type('bob bob bob bob bob ', { delay: 45 })]);
    await shot(a, '3-same-line');
    if (process.env.SHOTS) {
      // The narrow window and the light theme, for a visual check.
      await b.setViewportSize({ width: 752, height: 884 });
      await b.evaluate(() => (document.documentElement.dataset.theme = 'light'));
      await a.keyboard.type('!');
      await sleep(500);
      await shot(b, '4-narrow-light');
      await a.keyboard.press('Backspace');
      await b.evaluate(() => delete document.documentElement.dataset.theme);
      await b.setViewportSize({ width: 1360, height: 860 });
    }
    const same = await sees(a, async () => (await read(a)) === (await read(b)), 5000);
    const last = (await read(a)).split('\n').pop();
    check('Typing at the same time in the same line keeps everything', same !== null && last === 'bob bob bob bob bob middle ann ann ann ann ann', last);

    /* ---------------- your cursor stays put while someone else types nonstop ---------------- */
    await b.keyboard.press('Control+Home');
    await sleep(100);
    await b.keyboard.press('Home');
    const before = (await read(b)).split('\n')[0];
    let stop = false;
    const nonstop = (async () => {
      for (let i = 0; !stop && i < 400; i++) await a.keyboard.type('z', { delay: 15 });
    })();
    await sleep(300);
    // Few enough that the line doesn't wrap (Home and End go to the ends of the visible line).
    const rounds = 9;
    for (let i = 0; i < rounds; i++) {
      for (const k of ['a', 'b', 'ArrowLeft', 'c', 'End', 'd', 'Home']) {
        await b.keyboard.press(k);
        await sleep(12);
      }
    }
    stop = true;
    await nonstop;
    const settled = await sees(a, async () => (await read(a)) === (await read(b)), 5000);
    // Each round types "acb" at the start of the line and "d" at its end.
    const want = 'acb'.repeat(rounds) + before + 'd'.repeat(rounds);
    const got = (await read(b)).split('\n')[0];
    check('Your cursor stays where you put it while someone else types nonstop', settled !== null && got === want, got === want ? undefined : { got, want });

    /* ---------------- undo takes back only your own ---------------- */
    await sleep(700);
    await a.keyboard.type(' UNDOME');
    await seesText(b, 'UNDOME');
    await b.keyboard.press('End');
    await a.keyboard.press('Control+z');
    await sees(b, async (p) => !(await read(p)).includes('UNDOME'), 4000);
    check('Undo takes back your own typing, not your teammate’s', !(await read(b)).includes('UNDOME') && (await read(b)).includes('bob bob bob bob bob middle'), (await read(b)).split('\n').pop());

    /* ---------------- title, details, new documents ---------------- */
    await a.locator('[aria-label="Title"]').click();
    await a.keyboard.press('End');
    await a.keyboard.type(' v2', { delay: 40 });
    const title = await sees(b, async (p) => (await p.locator('[aria-label="Title"]').inputValue()) === 'Launch post v2');
    check('The title changes live', title !== null && title < 1500, { ms: title });
    const crumb = await sees(b, (p) => p.locator('[aria-label="Shared with me"] >> text="Launch post v2"').isVisible());
    check('…and in the sidebar once saved', crumb !== null, { ms: crumb });
    await a.evaluate(() => (location.hash = '#content'));
    check('Leaving the document takes you off the list', (await sees(b, async (p) => (await p.locator('.live-badge').count()) === 0)) !== null);
    await a.locator('[aria-label="Spaces"] >> text="Live space"').click();
    await a.getByRole('button', { name: 'New document', exact: true }).first().click();
    await a.getByRole('button', { name: 'Create', exact: true }).click();
    await a.waitForFunction((h) => location.hash.startsWith('#doc-') && location.hash !== h, docHash);
    await a.locator('[aria-label="Title"]').fill('Second doc');
    const added = await sees(b, (p) => p.locator('[aria-label="Shared with me"] >> text="Second doc"').isVisible());
    check('A new document appears in Bob’s sidebar without reloading', added !== null, { ms: added });
    await a.evaluate((h) => (location.hash = h), docHash);
    await a.waitForSelector('.live-badge[aria-label^="Bob Mate"]');

    /* ---------------- an image: too big for a live message ---------------- */
    await body(a).click();
    await sleep(100);
    await a.keyboard.press('Control+End');
    await a.locator('input[type="file"]').setInputFiles({ name: 'noise.png', mimeType: 'image/png', buffer: noisePng(260) });
    const image = await sees(b, async (p) => (await body(p).locator('img[src^="data:image/png"]').count()) === 1);
    check('An image reaches the other screen', image !== null, { ms: image });
    await a.keyboard.press('Control+End');
    // The new image is selected until the browser has moved the cursor: typed in the same instant, the text would replace it.
    await sleep(150);
    await a.keyboard.type('after the image');
    const afterImage = await seesText(b, 'after the image');
    check('…and typing after it is live again', afterImage !== null && afterImage < 2500, { ms: afterImage });

    /* ---------------- offline, then back ---------------- */
    await b.context().setOffline(true);
    await body(b).click();
    await b.keyboard.press('Control+End');
    await b.keyboard.type(' [bob offline]');
    await body(a).click();
    await a.keyboard.press('Control+Home');
    await a.keyboard.type('[ann meanwhile] ');
    await sleep(2500);
    await b.context().setOffline(false);
    const merged = await sees(a, async () => (await read(a)) === (await read(b)) && (await read(a)).includes('[bob offline]') && (await read(a)).includes('[ann meanwhile]'), 60000);
    check('Typing done offline is merged when the connection is back', merged !== null, { ms: merged });

    /* ---------------- both leave: it is saved, the same for both ---------------- */
    const final = await read(a);
    await sleep(6000);
    const stored = sql(`select r.data -> 'json' as json from public.records r where r.user_id = '${A.id}' and r.kind = 'content' and r.id = '${docId}'`)[0].json;
    const flat = (n) => (n.type === 'text' ? n.text : (n.content || []).map(flat).join(''));
    check('The cloud has exactly what both see', stored.content.map(flat).join('\n') === final);
    await Promise.all([a.reload(), b.reload()]);
    await Promise.all([a, b].map((p) => body(p).waitFor({ timeout: 30000 })));
    await sleep(2500);
    check('Reloading both shows the same text, once', (await read(a)) === final && (await read(b)) === final, (await read(b)) === final ? undefined : [final, await read(a), await read(b)]);

    /* ---------------- Bob breaks it, Ann puts the older version back ---------------- */
    await body(b).click();
    await b.keyboard.press('Control+a');
    await b.keyboard.type('oops');
    const broken = await sees(a, async (p) => (await read(p)) === 'oops');
    check('Bob’s mistake shows on Ann’s screen', broken !== null, { ms: broken });
    // Kept by the database once Bob's save arrives (a big deletion, so at once).
    for (let i = 0; i < 40 && !(await sql(`select count(*)::int as n from public.doc_versions where owner_id = '${A.id}' and doc_id = '${docId}' and why = 'loss' and json::text like '%after the image%'`)[0].n); i++) await sleep(500);
    await a.getByRole('button', { name: 'More', exact: true }).click();
    await a.getByRole('menuitem', { name: 'Version history' }).click();
    const versions = a.getByRole('dialog');
    await versions.getByText('Before a large part was deleted').first().click();
    await versions.locator('[data-version-text]').getByText('after the image').waitFor();
    await shot(a, '5-version-history');
    await versions.getByRole('button', { name: 'Restore this version' }).click();
    await versions.waitFor({ state: 'detached', timeout: 20000 });
    check('Ann restores the version from before it', (await read(a)) === final, (await read(a)) === final ? undefined : [final, await read(a)]);
    const back = await sees(b, async (p) => (await read(p)) === final && (await body(p).locator('img').count()) === 1);
    check('It comes back on Bob’s screen too, picture included', back !== null, { ms: back });
    await b.keyboard.press('Control+End');
    await b.keyboard.type(' bob again');
    check('Bob can go on writing in it', (await seesText(a, 'bob again')) !== null);
    for (let i = 0; i < 9; i++) await b.keyboard.press('Backspace');
    await b.keyboard.press('Backspace');
    await sees(a, async (p) => (await read(p)) === final);
    const eve = createClient(SUPA, KEY, { auth: { persistSession: false } });
    await eve.auth.signInWithPassword({ email: C.email, password: C.password });
    const peek = await eve.rpc('doc_versions_list', { p_owner: A.id, p_doc: docId });
    const table = await eve.from('doc_versions').select('id');
    check('Someone without access gets no versions', !peek.error && peek.data.length === 0 && !!table.error, [peek.data, table.error?.code]);

    /* ---------------- who may listen, who may send ---------------- */
    const topic = `doc:${A.id}:${docId}`;
    const outsider = await spy(C, topic);
    check('Someone without access can’t join the document', outsider.status !== 'SUBSCRIBED', outsider.status);
    outsider.close();
    const nosy = await spy(C, `user:${A.id}`);
    check('Nor listen to someone else’s changes', nosy.status !== 'SUBSCRIBED', nosy.status);
    nosy.close();

    /* ---------------- view only ---------------- */
    await share('viewer');
    const readOnly = await sees(b, async (p) => (await body(p).getAttribute('contenteditable')) === 'false');
    check('Switching Bob to view only takes effect while he is in the document', readOnly !== null, { ms: readOnly });
    await sleep(2500);
    await body(a).click();
    await a.keyboard.press('Control+End');
    await a.keyboard.type(' for viewers', { delay: 35 });
    const viewer = await seesText(b, 'for viewers');
    check('A viewer still sees the typing live', viewer !== null && viewer < 1500, { ms: viewer });
    check('Ann sees Bob as viewing', await a.locator('.live-badge[aria-label="Bob Mate · viewing"]').isVisible());
    const forged = await spy(B, topic, { sendAs: { p: 'forged', sid: 'x', t: 'HACKED' } });
    await sleep(1500);
    check('The server refuses anything a viewer sends', forged.status === 'SUBSCRIBED' && (await a.locator('[aria-label="Title"]').inputValue()) === 'Launch post v2', forged.status);
    forged.close();

    /* ---------------- unshare ---------------- */
    await share(null);
    const gone = await sees(b, (p) => p.locator('text=This document doesn’t exist').isVisible());
    check('Unsharing closes it on Bob’s screen', gone !== null, { ms: gone });
    check('Ann keeps everything', (await read(a)).includes(final.split('\n')[0]));

    check('No page errors', errors.length === 0, errors.slice(0, 5));
  } catch (err) {
    results.push('ERROR ' + err.message.split('\n')[0]);
    if (errors.length) results.push('Page errors: ' + JSON.stringify(errors.slice(0, 5)));
    if (process.env.SHOTS) for (const [i, ctx] of browser.contexts().entries()) for (const p of ctx.pages()) await p.screenshot({ path: `${process.env.SHOTS}/live-fail-${i}.png` }).catch(() => {});
  } finally {
    const cleanup = () => sql(`with gone as (delete from auth.users where email like 'e2e-${RUN}-%@example.com' returning id) select count(*)::int as users from gone`)[0].users;
    await browser.close();
    let removed = cleanup();
    await sleep(5000);
    removed += cleanup();
    results.push(`CLEANUP deleted ${removed} test account(s)`);
    console.log(results.join('\n'));
    process.exit(results.some((r) => /^(FAIL|ERROR)/.test(r)) ? 1 : 0);
  }
}

main();
