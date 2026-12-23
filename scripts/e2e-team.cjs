// Teams end to end, in two browsers, against the real Supabase project:
// invite → join → share a space to edit → the edit reaches the owner (live, in
// the open document) → switch to view only → unshare. Two throwaway accounts
// (e2e-<run>-…@example.com), deleted at the end; the owner's data is never touched.
//
// Run: `npm run dev:cloud` (port 5174), then `node scripts/e2e-team.cjs`.
// Cloud sessions: `playwright` is installed and the proxy adds the Supabase token.
// On the user's PC: put playwright-core on NODE_PATH, point CHROMIUM_PATH at
// Chromium, and set SUPABASE_ACCESS_TOKEN from %USERPROFILE%\supabase-token.txt
// inside the same command (never print it; mistake 021).
const { chromium } = (() => {
  try {
    return require('playwright');
  } catch {
    return require('playwright-core');
  }
})();
const { execFileSync } = require('child_process');

const APP = process.env.APP_URL || 'http://localhost:5174/';
const REF = 'hflykhxvnrcuuxsvoffg';
const SUPA = `https://${REF}.supabase.co`;
const RUN = Date.now().toString(36);
const OWNER = { email: `e2e-${RUN}-owner@example.com`, name: 'Owner A', password: 'e2e-' + Math.random().toString(36).slice(2) + '-Pw!' };
const MEMBER = { email: `e2e-${RUN}-member@example.com`, name: `Member ${RUN}`, password: 'e2e-' + Math.random().toString(36).slice(2) + '-Pw!' };
const results = [];
const check = (name, ok, extra) => results.push(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra !== undefined ? '  ' + JSON.stringify(extra) : ''}`);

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

async function main() {
  const service = mgmt('/api-keys?reveal=true').find((k) => k.name === 'service_role').api_key;
  const admin = { apikey: service, Authorization: `Bearer ${service}`, 'Content-Type': 'application/json' };
  // The owner is a throwaway account made team admin for the test; the member joins through the invite.
  const made = await (await fetch(`${SUPA}/auth/v1/admin/users`, { method: 'POST', headers: admin, body: JSON.stringify({ email: OWNER.email, password: OWNER.password, email_confirm: true, user_metadata: { name: OWNER.name } }) })).json();
  await fetch(`${SUPA}/rest/v1/profiles?id=eq.${made.id}`, { method: 'PATCH', headers: admin, body: JSON.stringify({ is_admin: true }) });

  const browser = await chromium.launch({
    ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}),
    ...(process.env.HTTPS_PROXY ? { proxy: { server: process.env.HTTPS_PROXY, bypass: 'localhost,127.0.0.1' } } : {}),
  });
  const errors = [];
  const open = async (who) => {
    const ctx = await browser.newContext({ viewport: { width: 1360, height: 860 } });
    await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(APP).origin });
    const page = await ctx.newPage();
    page.on('pageerror', (e) => errors.push(`${who}: ${e.message}`));
    page.on('console', (m) => {
      if (m.type() === 'error' && !/Failed to load resource|favicon/.test(m.text())) errors.push(`${who}: ${m.text()}`);
    });
    return page;
  };
  const synced = (page) =>
    page.waitForFunction(() => [...document.querySelectorAll('aside button, aside a, aside span')].some((b) => /^Synced/.test(b.textContent.trim())), null, { timeout: 30000 });
  const syncNow = async (page) => {
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await page.getByRole('button', { name: 'Sync now' }).click();
    await page.waitForTimeout(400);
    await page.getByRole('button', { name: 'Sync now' }).waitFor({ state: 'visible' });
    await page.waitForFunction(() => ![...document.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Sync now' && b.disabled), null, { timeout: 30000 });
    await page.keyboard.press('Escape');
  };
  const body = (page) => page.locator('[aria-label="Document body"]');
  // With SHOTS=<folder>, screenshots of the new screens for a visual check.
  const shot = async (page, name) => {
    if (!process.env.SHOTS) return;
    await page.waitForTimeout(450);
    await page.screenshot({ path: `${process.env.SHOTS}/team-${name}.png` });
  };

  try {
    /* ---------------- owner: sign in, a space and a doc ---------------- */
    const a = await open('owner');
    await a.goto(APP);
    await a.fill('#auth-email', OWNER.email);
    await a.fill('#auth-password', OWNER.password);
    await a.click('button:has-text("Sign in")');
    await a.waitForSelector('#auth-email', { state: 'detached', timeout: 30000 });
    await a.evaluate(() => (location.hash = '#content'));
    await a.click('button:has-text("Create your first space")');
    await a.fill('[aria-label="Space name"]', 'Team space');
    await a.press('[aria-label="Space name"]', 'Enter');
    await a.waitForSelector('[aria-label="Spaces"] >> text="Team space"');
    await a.getByRole('button', { name: 'New document', exact: true }).first().click();
    await a.getByRole('button', { name: 'Create', exact: true }).click();
    await a.waitForFunction(() => location.hash.startsWith('#doc-'));
    await a.locator('[aria-label="Title"]').fill('Shared doc');
    await a.locator('[aria-label="Title"]').press('Enter');
    await a.keyboard.type('Original text from A');
    await a.waitForTimeout(1200);
    await synced(a);
    const docHash = await a.evaluate(() => location.hash);

    /* ---------------- owner invites the member ---------------- */
    await a.getByRole('button', { name: 'Settings', exact: true }).click();
    await a.getByRole('button', { name: 'Invite', exact: true }).click();
    await a.fill('[aria-label="Their name"]', MEMBER.name);
    await a.fill('[aria-label="Their email"]', MEMBER.email);
    await a.click('button:has-text("Make invite link")');
    const link = await a.locator('input[aria-label="Link"]').inputValue({ timeout: 30000 });
    check('Admin gets an invite link to copy', link.startsWith(new URL(APP).origin + '/?invite='), link.slice(0, 40));
    check('The team list shows the new teammate', await a.locator(`text=${MEMBER.name}`).first().isVisible());
    await a.locator('text=Team').first().scrollIntoViewIfNeeded().catch(() => {});
    await shot(a, '1-settings-team');
    await a.keyboard.press('Escape');

    /* ---------------- member joins with the link ---------------- */
    const b = await open('member');
    await b.goto(link);
    await b.waitForSelector('text=Join the team');
    await shot(b, '2-join');
    await b.fill('#auth-link-password', MEMBER.password);
    await b.click('button:has-text("Join")');
    await b.waitForSelector('#auth-link-password', { state: 'detached', timeout: 30000 });
    await b.waitForSelector('aside', { timeout: 30000 });
    check('The invite link opens “Join the team” and signs the teammate in', !(await b.url()).includes('invite='), await b.url());
    await b.evaluate(() => (location.hash = '#content'));
    check('The teammate starts with an empty workspace of their own', await b.locator('button:has-text("Create your first space")').isVisible());

    /* ---------------- owner shares the space to edit ---------------- */
    await a.locator('[aria-label="Spaces"] >> text="Team space"').click({ button: 'right' });
    await a.getByRole('menuitem', { name: 'Share…' }).click();
    await a.selectOption(`[aria-label="Access for ${MEMBER.name}"]`, 'editor');
    await a.waitForSelector('text=Shared with 1 person');
    await shot(a, '3-share-dialog');
    await a.getByRole('button', { name: 'Done' }).click();

    /* ---------------- member sees it and edits ---------------- */
    await b.reload();
    await b.waitForSelector('text=Shared with me', { timeout: 30000 });
    check('“Shared with me” lists the space with its owner', await b.locator('[aria-label="Shared with me"] >> text="Team space"').isVisible() && (await b.locator('[aria-label="Shared with me"] >> text="Owner A"').count()) > 0);
    await b.locator('[aria-label="Shared with me"] >> text="Shared doc"').click();
    await b.waitForFunction(() => location.hash.startsWith('#doc-'));
    check('The shared document opens with its text', (await body(b).innerText()).includes('Original text from A'));
    check('An editor can type in it', (await body(b).getAttribute('contenteditable')) === 'true');
    await body(b).click();
    await b.keyboard.press('Control+End');
    await b.keyboard.type(' + edited by M');
    await b.waitForTimeout(2500);
    await synced(b);

    /* ---------------- the owner's open document updates ---------------- */
    await a.evaluate((h) => (location.hash = h), docHash);
    await syncNow(a);
    await a.waitForFunction(() => document.querySelector('[aria-label="Document body"]')?.textContent.includes('edited by M'), null, { timeout: 20000 }).catch(() => {});
    check('The editor’s change reaches the owner’s open document', (await body(a).innerText()).includes('+ edited by M'));
    const rows = sql(
      `select u.email, r.kind, count(*)::int n from public.records r join auth.users u on u.id = r.user_id where u.email like 'e2e-${RUN}-%' and r.kind in ('space','folder','doc','content') group by 1, 2 order by 1, 2`,
    );
    check('Everything in the shared space stays under the owner', rows.every((r) => r.email === OWNER.email), rows);

    /* ---------------- view only ---------------- */
    await a.locator('[aria-label="Spaces"] >> text="Team space"').click({ button: 'right' });
    await a.getByRole('menuitem', { name: 'Share…' }).click();
    await a.selectOption(`[aria-label="Access for ${MEMBER.name}"]`, 'viewer');
    await a.waitForTimeout(800);
    await a.getByRole('button', { name: 'Done' }).click();
    await syncNow(b);
    await b.waitForSelector('text=View only · shared by Owner A', { timeout: 20000 });
    await shot(b, '4-view-only');
    check('View only: the editor is read-only', (await body(b).getAttribute('contenteditable')) === 'false');
    check('View only: the title is read-only', (await b.locator('[aria-label="Title"]').getAttribute('readonly')) !== null);
    check('View only: no formatting toolbar', (await b.locator('[aria-label="Bold"]').count()) === 0);
    await b.locator('[aria-label="Shared with me"] >> text="Shared doc"').click({ button: 'right' });
    const items = await b.getByRole('menuitem').allInnerTexts();
    check('View only: the document menu only opens and copies', items.map((t) => t.trim()).filter(Boolean).every((t) => /^(Open|Copy as plain text)$/.test(t)), items);
    await b.keyboard.press('Escape');

    /* ---------------- unshare ---------------- */
    await a.locator('[aria-label="Spaces"] >> text="Team space"').click({ button: 'right' });
    await a.getByRole('menuitem', { name: 'Share…' }).click();
    await a.selectOption(`[aria-label="Access for ${MEMBER.name}"]`, 'none');
    await a.waitForSelector('text=Only you can see it');
    await a.getByRole('button', { name: 'Done' }).click();
    await syncNow(b);
    await b.waitForSelector('text=This document doesn’t exist', { timeout: 20000 });
    check('Unsharing removes the space from the teammate', (await b.locator('text=Shared with me').count()) === 0);
    const after = sql(`select count(*)::int n from public.records r join auth.users u on u.id = r.user_id where u.email = '${OWNER.email}' and r.kind = 'doc' and not r.deleted`);
    check('The owner keeps the document', after[0].n === 1, after);

    check('No page errors', errors.length === 0, errors.slice(0, 5));
  } catch (err) {
    results.push('ERROR ' + err.message.split('\n')[0]);
    if (errors.length) results.push('Page errors: ' + JSON.stringify(errors.slice(0, 5)));
    if (process.env.SHOTS) {
      for (const [i, ctx] of browser.contexts().entries()) for (const p of ctx.pages()) await p.screenshot({ path: `${process.env.SHOTS}/team-fail-${i}.png` }).catch(() => {});
    }
  } finally {
    // Twice, a few seconds apart: an invite still in flight when a step failed creates its account late.
    const cleanup = () => sql(`with gone as (delete from auth.users where email like 'e2e-${RUN}-%@example.com' returning id) select count(*)::int as users from gone`)[0].users;
    await new Promise((r) => setTimeout(r, 3000));
    let removed = cleanup();
    await new Promise((r) => setTimeout(r, 5000));
    removed += cleanup();
    results.push(`CLEANUP deleted ${removed} test account(s)`);
    console.log(results.join('\n'));
    await browser.close();
  }
}

main();
