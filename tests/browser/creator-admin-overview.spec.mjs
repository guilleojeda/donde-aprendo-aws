import assert from 'node:assert/strict';
import { addCookie, createProfile, expect, test } from '../fixtures/creator-browser-test.mjs';
import { adminPath, loginAsSeparateOwner, prepareAdmin, resource, row, submitCreatorClaim } from '../fixtures/creator-admin.mjs';

test.use({ actionTimeout: 7_500 });

// Acceptance for the approved admin inventory. Only the external browser
// clipboard is substituted; SSR, queries, commands and receipts remain real.
const profiles = (page) => page.getByRole('region', { name: 'Perfiles', exact: true });
const resources = (page) => page.getByRole('region', { name: 'Recursos', exact: true });
const profileRow = (page, id) => page.locator(`[data-admin-profile="${id}"]`);
const profileSearch = (page) => profiles(page).getByRole('search');
const queryInput = (page) => profileSearch(page).getByLabel('Buscar por nombre, dirección o ID');
const profileIds = (page) => profiles(page).locator('[data-admin-profile]').evaluateAll((rows) => rows.map((row) => row.dataset.adminProfile));
const readMarker = (page) => page.locator('[data-admin-read-at]');

async function expectLinkCount(page, id, count) {
  const headings = await profiles(page).getByRole('columnheader').allTextContents();
  const column = headings.findIndex((text) => /^Enlaces(?: actuales)?$/iu.test(text.trim()));
  assert.ok(column >= 0, 'the table identifies the current-link count');
  await expect(profileRow(page, id).getByRole('cell').nth(column)).toHaveText(String(count));
}

async function expectSectionAnchor(page, section) {
  const id = await section.getAttribute('id');
  assert.ok(id, 'the section is an anchor destination');
  assert.equal(new URL(page.url()).hash, `#${id}`);
}

async function seedProfile(fixture, id, overrides = {}) {
  const value = {
    recordType: 'creatorState', schemaVersion: 2, id, version: 1,
    displayName: id, slug: id, published: false, hidden: false,
    createdAt: Date.UTC(2026, 10, 1), updatedAt: Date.UTC(2026, 10, 25),
    programs: [], socials: {}, placements: {}, order: { featured: [], ordinary: [] }, series: {},
    ...overrides,
  };
  const puts = [{ key: `profile:${id}`, value }];
  if (value.slug && /^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(value.slug)) {
    puts.push({ key: `alias:${value.slug}`, value: {
      recordType: 'profileAlias', slug: value.slug, profileId: id, version: 1,
    } });
  }
  assert.equal(await fixture.creatorStore.transact({ puts }), true);
  return value;
}

async function seedManyProfiles(fixture, count = 30) {
  for (let index = 0; index < count; index += 1) {
    const id = `inventory-${String(index).padStart(2, '0')}`;
    await seedProfile(fixture, id, {
      displayName: index === 0 ? 'Ángela Única' : `Persona ${index}`,
      slug: index === 0 ? 'direccion-unica' : id,
      createdAt: Date.UTC(2026, 10, index + 1),
      published: index % 3 !== 1,
      hidden: index % 3 === 2,
    });
  }
}

async function open(fixture, page, query = '?state=all') {
  const response = await page.goto(`${fixture.origin}${adminPath}${query}`);
  assert.equal(response.status(), 200);
  await expect(profiles(page)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Actualizar vista', exact: true })).toBeVisible();
}

async function totals(page, expected) {
  for (const [label, count] of [
    ['Enlaces en total', expected[0]],
    ['Perfiles de creadores', expected[1]],
    ['Enlaces únicos en perfiles', expected[2]],
  ]) {
    const labelNode = page.getByText(label, { exact: true });
    await expect(labelNode).toBeVisible();
    const card = labelNode.locator('xpath=ancestor::*[self::article or self::section][1]');
    await expect(card).toContainText(new RegExp(`(?:^|\\D)${count}(?:\\D|$)`, 'u'));
  }
}

async function searchProfiles(page, query, { state, order } = {}) {
  await queryInput(page).fill(query);
  if (state) await profileSearch(page).getByLabel('Estado', { exact: true }).selectOption({ label: state });
  if (order) await profileSearch(page).getByLabel('Ordenar', { exact: true }).selectOption({ label: order });
  await profileSearch(page).getByRole('button', { name: 'Buscar', exact: true }).click();
}

async function expectProfileFiltersFit(page, width) {
  const form = profileSearch(page);
  await expect(form.getByLabel('Buscar por nombre, dirección o ID')).toBeVisible();
  await expect(form.getByLabel('Estado', { exact: true })).toBeVisible();
  await expect(form.getByLabel('Ordenar', { exact: true })).toBeVisible();
  await expect(form.getByRole('button', { name: 'Buscar', exact: true })).toBeVisible();
  await expect(form.getByRole('link', { name: 'Limpiar filtros', exact: true })).toBeVisible();
  const layout = await form.evaluate((node) => {
    const formRect = node.getBoundingClientRect();
    const controls = [...node.querySelectorAll('input:not([type="hidden"]), select, button, a')]
      .map((control) => {
        const rect = control.getBoundingClientRect();
        return { name: control.getAttribute('name') ?? control.textContent?.trim(), left: rect.left, right: rect.right };
      });
    return {
      documentWidth: document.documentElement.scrollWidth,
      viewportWidth: document.documentElement.clientWidth,
      formLeft: formRect.left,
      formRight: formRect.right,
      controls,
    };
  });
  assert.ok(layout.documentWidth <= layout.viewportWidth,
    `${width}px layout overflows the document: ${JSON.stringify(layout)}`);
  for (const control of layout.controls) {
    assert.ok(control.left >= layout.formLeft - 1,
      `${width}px control starts outside the profile form: ${JSON.stringify({ control, layout })}`);
    assert.ok(control.right <= layout.formRight + 1,
      `${width}px control ends outside the profile form: ${JSON.stringify({ control, layout })}`);
    assert.ok(control.right <= layout.viewportWidth + 1,
      `${width}px control ends outside the viewport: ${JSON.stringify({ control, layout })}`);
  }
}

test('profile search covers the entire inventory without JS and never narrows global totals', async ({ fixture, page, publicPage }) => {
  const cookie = await prepareAdmin(fixture, page, [resource('inventory-link', 0), resource('inventory-second', 1)]);
  await seedManyProfiles(fixture);
  const linked = await fixture.creatorStore.get('profile:inventory-29');
  linked.placements = {
    'inventory-first': { resourceId: 'inventory-link', selectedForDirectory: false },
    'inventory-duplicate': { resourceId: 'inventory-link', selectedForDirectory: true },
    'inventory-distinct': { resourceId: 'inventory-second', selectedForDirectory: false },
  };
  linked.order.ordinary = Object.keys(linked.placements);
  await fixture.creatorStore.transact({ puts: [{ key: `profile:${linked.id}`, value: linked }] });
  await addCookie(publicPage.context(), fixture, cookie);
  await open(fixture, publicPage);
  assert.equal((await profileIds(publicPage)).length, 25);
  assert.equal((await profileIds(publicPage))[0], 'inventory-29', 'default is creation descending');
  await expect(profileRow(publicPage, 'inventory-00')).toHaveCount(0);
  await totals(publicPage, [2, 30, 2]);
  await expectLinkCount(publicPage, 'inventory-29', 2);
  for (const query of ['ANGELA UNICA', 'direccion-unica', 'inventory-00', '/c/direccion-unica/', `${fixture.origin}/c/direccion-unica/`]) {
    await searchProfiles(publicPage, query);
    assert.deepEqual(await profileIds(publicPage), ['inventory-00'], `complete search by ${query}`);
    await totals(publicPage, [2, 30, 2]);
  }
  await expectLinkCount(publicPage, 'inventory-00', 0);
  await searchProfiles(publicPage, 'no hay tal creador');
  await expect(profiles(publicPage)).toContainText(/no (?:hay|encontramos).*perfiles|ningún perfil/iu);
  await expect(profiles(publicPage).getByRole('link', { name: /Limpiar/u })).toBeVisible();
  await totals(publicPage, [2, 30, 2]);
  await profiles(publicPage).getByRole('link', { name: /Limpiar/u }).click();
  assert.equal((await profileIds(publicPage)).length, 25);
  assert.equal(new URL(publicPage.url()).searchParams.get('profile_page') ?? '1', '1');
  assert.equal(fixture.creatorStore.calls.filter(({ operation }) => operation === 'transact').length, 33,
    'all exploration requests are read-only');
});

test('the copied canonical address searches successfully across a different request host', async ({ fixture, page }) => {
  const cookie = await prepareAdmin(fixture, page, []);
  await seedProfile(fixture, 'copied-address', { displayName: 'Dirección copiada', slug: 'direccion-copiada', published: true });
  await page.addInitScript(() => {
    window.__clipboardWrites = [];
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
      writeText: async (text) => { window.__clipboardWrites.push(text); },
    } });
  });

  const requestOrigin = fixture.origin.replace('127.0.0.1', 'localhost');
  await page.context().addCookies([{
    name: cookie.name,
    value: cookie.value,
    url: requestOrigin,
    secure: true,
    httpOnly: true,
    sameSite: 'Lax',
  }]);
  const response = await page.goto(`${requestOrigin}${adminPath}?state=all`);
  assert.equal(response.status(), 200);
  await expect(profiles(page)).toBeVisible();

  const row = profileRow(page, 'copied-address');
  await row.getByRole('button', { name: /Copiar dirección/u }).click();
  const copied = await page.evaluate(() => window.__clipboardWrites.at(-1));
  assert.equal(copied, `${fixture.origin}/c/direccion-copiada/`);

  await queryInput(page).fill(copied);
  await profileSearch(page).getByRole('button', { name: 'Buscar', exact: true }).click();
  await expect(row).toBeVisible();
  assert.equal(new URL(page.url()).searchParams.get('profile_q'), copied);
  assert.equal(new URL(page.url()).hostname, new URL(requestOrigin).hostname);
});

test('profile orders use natural Spanish names, stable ID ties, original creation and missing values last', async ({ fixture, page, publicPage }) => {
  const cookie = await prepareAdmin(fixture, page, []);
  const day = Date.UTC(2026, 10, 2, 15);
  for (const [id, displayName, createdAt] of [
    ['name-a', 'Álvaro', day], ['name-b', 'alvaro', day],
    ['name-two', 'Perfil 2', day + 1_000], ['name-ten', 'Perfil 10', day - 1_000],
    ['name-empty', '', undefined], ['name-undated', 'Zeta', 9e15],
  ]) await seedProfile(fixture, id, { displayName, createdAt });
  await addCookie(publicPage.context(), fixture, cookie);
  await open(fixture, publicPage);
  for (const [order, ids] of [
    ['Nombre A–Z', ['name-a', 'name-b', 'name-two', 'name-ten', 'name-undated', 'name-empty']],
    ['Nombre Z–A', ['name-undated', 'name-ten', 'name-two', 'name-a', 'name-b', 'name-empty']],
    ['Más antiguos', ['name-ten', 'name-a', 'name-b', 'name-two', 'name-empty', 'name-undated']],
    ['Más recientes', ['name-two', 'name-a', 'name-b', 'name-ten', 'name-empty', 'name-undated']],
  ]) {
    await searchProfiles(publicPage, '', { order });
    assert.deepEqual(await profileIds(publicPage), ids);
  }
  await expect(profileRow(publicPage, 'name-empty')).toContainText('Perfil sin nombre');
  for (const id of ['name-empty', 'name-undated']) {
    await expect(profileRow(publicPage, id)).toContainText('Sin fecha registrada');
    await expect(profileRow(publicPage, id).locator('time')).toHaveCount(0);
  }
  const date = profileRow(publicPage, 'name-a').locator('time');
  assert.equal(Date.parse(await date.getAttribute('datetime')), day);
  await expect(profileRow(publicPage, 'name-a')).toContainText(/UTC[−-]3|Argentina/u);
  await expect(date).toContainText(/12:00/u);
});

test('both GET forms, pagers, history, clear and a 503 retry retain the other collection query', async ({ fixture, page, publicPage }) => {
  const cookie = await prepareAdmin(fixture, page, Array.from({ length: 26 }, (_, i) => resource(`keep-${i}`, i)));
  await seedManyProfiles(fixture);
  await addCookie(publicPage.context(), fixture, cookie);
  await open(fixture, publicPage, '?q=keep&state=all&page=2&profile_q=inventory&profile_state=all&profile_order=oldest&profile_page=2');
  const secondProfilePage = ['inventory-25', 'inventory-26', 'inventory-27', 'inventory-28', 'inventory-29'];
  const expectSecondProfileContext = async () => {
    const url = new URL(publicPage.url());
    for (const [key, value] of Object.entries({ profile_q: 'inventory', profile_state: 'all', profile_order: 'oldest', profile_page: '2' })) {
      assert.equal(url.searchParams.get(key), value);
    }
    assert.deepEqual(await profileIds(publicPage), secondProfilePage);
  };
  await expectSecondProfileContext();
  const initialResourceSearch = resources(publicPage).getByRole('search');
  await initialResourceSearch.getByLabel('Buscar por ID, título o URL').fill('keep-');
  await initialResourceSearch.getByRole('button', { name: 'Buscar y filtrar' }).click();
  await expectSecondProfileContext();
  await expectSectionAnchor(publicPage, resources(publicPage));
  const resourcePager = resources(publicPage).getByRole('navigation', { name: 'Paginación de recursos' });
  await resourcePager.getByRole('link', { name: /siguiente/iu }).click();
  await expectSecondProfileContext();
  await initialResourceSearch.getByRole('link', { name: 'Ver todos', exact: true }).click();
  await expectSecondProfileContext();
  assert.equal(new URL(publicPage.url()).searchParams.get('page') ?? '1', '1');
  await resourcePager.getByRole('link', { name: /siguiente/iu }).click();
  await expectSecondProfileContext();
  await initialResourceSearch.getByLabel('Buscar por ID, título o URL').fill('keep-');
  await initialResourceSearch.getByRole('button', { name: 'Buscar y filtrar' }).click();
  await resourcePager.getByRole('link', { name: /siguiente/iu }).click();
  await expectSecondProfileContext();
  const profilePager = profiles(publicPage).getByRole('navigation', { name: 'Paginación de perfiles' });
  await profilePager.getByRole('link', { name: /anterior/iu }).click();
  await expectSectionAnchor(publicPage, profiles(publicPage));
  let url = new URL(publicPage.url());
  assert.equal(url.searchParams.get('page'), '2');
  assert.equal(url.searchParams.get('q'), 'keep-');
  assert.equal(url.searchParams.get('state'), 'all');
  assert.equal(url.searchParams.get('profile_order'), 'oldest');
  await searchProfiles(publicPage, 'Persona', { state: 'Borradores', order: 'Nombre A–Z' });
  await expectSectionAnchor(publicPage, profiles(publicPage));
  url = new URL(publicPage.url());
  assert.equal(url.searchParams.get('page'), '2');
  assert.equal(url.searchParams.get('q'), 'keep-');
  assert.equal(url.searchParams.get('state'), 'all');
  assert.equal(url.searchParams.get('profile_page') ?? '1', '1');
  const profileContext = Object.fromEntries([...url.searchParams].filter(([key]) => key.startsWith('profile_')));
  const resourceForm = resources(publicPage).getByRole('search');
  await resourceForm.getByLabel('Buscar por ID, título o URL').fill('keep-');
  await resourceForm.getByRole('button', { name: 'Buscar y filtrar' }).click();
  url = new URL(publicPage.url());
  assert.equal(url.searchParams.get('page') ?? '1', '1');
  for (const [key, value] of Object.entries(profileContext)) assert.equal(url.searchParams.get(key), value);
  fixture.creatorStore.failNext('list');
  const failedRead = publicPage.waitForResponse((response) => response.request().isNavigationRequest());
  await resources(publicPage).getByRole('navigation', { name: 'Paginación de recursos' }).getByRole('link', { name: /siguiente/iu }).click();
  assert.equal((await failedRead).status(), 503);
  await expect(publicPage.getByRole('main').getByRole('alert')).toContainText('No pudimos cargar administración');
  await expect(publicPage.getByText('Enlaces en total', { exact: true })).toHaveCount(0);
  await publicPage.getByRole('link', { name: 'Reintentar' }).click();
  url = new URL(publicPage.url());
  assert.equal(url.searchParams.get('page'), '2');
  assert.equal(url.searchParams.get('q'), 'keep-');
  for (const [key, value] of Object.entries(profileContext)) assert.equal(url.searchParams.get(key), value);
  const beforeClear = publicPage.url();
  await profiles(publicPage).getByRole('link', { name: /Limpiar/u }).click();
  await expectSectionAnchor(publicPage, profiles(publicPage));
  assert.equal(new URL(publicPage.url()).searchParams.get('page'), '2');
  assert.equal(new URL(publicPage.url()).searchParams.get('q'), 'keep-');
  assert.equal(new URL(publicPage.url()).searchParams.get('state'), 'all');
  await queryInput(publicPage).inputValue().then((value) => assert.equal(value, ''));
  await publicPage.goBack();
  assert.equal(publicPage.url(), beforeClear);
  await expect(queryInput(publicPage)).toHaveValue('Persona');
  await publicPage.goForward();
  await expect(queryInput(publicPage)).toHaveValue('');
  assert.equal(fixture.creatorStore.calls.filter(({ operation }) => operation === 'transact').length, 56);
});

test('profile state filters are exclusive and page bounds and empty inventory are honest', async ({ fixture, page, publicPage }) => {
  const cookie = await prepareAdmin(fixture, page, []);
  await addCookie(publicPage.context(), fixture, cookie);
  await open(fixture, publicPage);
  await expect(profiles(publicPage)).toContainText(/no hay perfiles/iu);
  await totals(publicPage, [0, 0, 0]);
  await seedManyProfiles(fixture);
  for (const [state, expectedIds] of [
    ['Públicos', ['inventory-27', 'inventory-24', 'inventory-21', 'inventory-18', 'inventory-15', 'inventory-12', 'inventory-09', 'inventory-06', 'inventory-03', 'inventory-00']],
    ['Borradores', ['inventory-28', 'inventory-25', 'inventory-22', 'inventory-19', 'inventory-16', 'inventory-13', 'inventory-10', 'inventory-07', 'inventory-04', 'inventory-01']],
    ['Ocultos', ['inventory-29', 'inventory-26', 'inventory-23', 'inventory-20', 'inventory-17', 'inventory-14', 'inventory-11', 'inventory-08', 'inventory-05', 'inventory-02']],
  ]) {
    await open(fixture, publicPage);
    await searchProfiles(publicPage, '', { state });
    assert.deepEqual(await profileIds(publicPage), expectedIds);
  }
  await open(fixture, publicPage, '?state=all&profile_state=invalid&profile_order=invalid&profile_page=0');
  assert.equal((await profileIds(publicPage)).length, 25);
  assert.equal((await profileIds(publicPage))[0], 'inventory-29');
  await open(fixture, publicPage, '?state=all&profile_page=999');
  assert.deepEqual(await profileIds(publicPage), ['inventory-04', 'inventory-03', 'inventory-02', 'inventory-01', 'inventory-00']);
  await open(fixture, publicPage, `?profile_q=${'x'.repeat(201)}`);
  assert.equal((await queryInput(publicPage).inputValue()).length, 200);
});

test('canonical addresses distinguish public, draft, hidden and invalid identity; copy reports failure locally', async ({ fixture, page, publicPage }) => {
  await prepareAdmin(fixture, page, [resource('address-parent-draft', 0)]);
  for (const [id, fields] of [
    ['address-public', { published: true }], ['address-draft', {}],
    ['address-hidden', { published: true, hidden: true }], ['address-hidden-draft', { hidden: true }],
    ['address-missing', { slug: '' }], ['address-invalid', { slug: '../invalido' }],
  ]) await seedProfile(fixture, id, fields);
  await page.addInitScript(() => {
    window.__clipboardWrites = [];
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
      writeText: async (text) => { window.__clipboardWrites.push(text); if (window.__clipboardFail) throw new Error('clipboard denied'); },
    } });
  });
  await open(fixture, page);
  const publicLink = profileRow(page, 'address-public').getByRole('link', { name: /Ver página/u });
  await expect(publicLink).toHaveAttribute('href', /\/c\/address-public\/$/u);
  await expect(publicLink).toHaveAttribute('target', '_blank');
  await row(page, 'address-parent-draft').getByLabel('Categoría').fill('Corrección en el panel');
  const parentTime = await page.evaluate(() => performance.timeOrigin);
  const popupPromise = page.waitForEvent('popup');
  await publicLink.click();
  const popup = await popupPromise;
  await popup.waitForLoadState('load');
  assert.equal(popup.url(), `${fixture.origin}/c/address-public/`);
  assert.equal((await publicPage.goto(popup.url())).status(), 200, 'the actual opened URL is also available anonymously');
  await expect(row(page, 'address-parent-draft').getByLabel('Categoría')).toHaveValue('Corrección en el panel');
  assert.equal(await page.evaluate(() => performance.timeOrigin), parentTime);
  await popup.close();
  for (const id of ['address-draft', 'address-hidden', 'address-hidden-draft']) {
    await expect(profileRow(page, id)).toContainText(`/c/${id}/`);
    await expect(profileRow(page, id).getByRole('link'),
      'an unavailable canonical address is explanatory text, not another opening link').toHaveCount(0);
    assert.equal((await publicPage.goto(`${fixture.origin}/c/${id}/`)).status(), 404);
  }
  for (const id of ['address-missing', 'address-invalid']) {
    await expect(profileRow(page, id)).toContainText('Sin dirección pública');
    await expect(profileRow(page, id).getByRole('link')).toHaveCount(0);
    await expect(profileRow(page, id).getByRole('button', { name: /Copiar/u })).toHaveCount(0);
  }
  const sameUrl = page.url();
  await profileRow(page, 'address-draft').getByRole('button', { name: /Copiar/u }).click();
  assert.deepEqual(await page.evaluate(() => window.__clipboardWrites), [`${fixture.origin}/c/address-draft/`]);
  await expect(profileRow(page, 'address-draft').getByRole('status')).toContainText(/copiad/iu);
  await page.evaluate(() => { window.__clipboardFail = true; });
  await profileRow(page, 'address-hidden').getByRole('button', { name: /Copiar/u }).click();
  await expect(profileRow(page, 'address-hidden').getByRole('status')).toContainText(/no.*copiar|no.*copi|fall/iu);
  assert.equal(page.url(), sameUrl);
  await row(page, 'address-parent-draft').getByLabel('Categoría').fill('Serverless');
  const reload = page.waitForNavigation();
  await profileRow(page, 'address-hidden-draft').getByRole('button', { name: 'Restaurar perfil' }).click();
  await reload;
  const saved = await fixture.creatorStore.get('profile:address-hidden-draft');
  assert.equal(saved.published, false);
  assert.equal(saved.hidden, false);
  assert.equal(saved.version, 2);
  await expect(profileRow(page, saved.id)).toContainText(/borrador/iu);
  await totals(page, [1, 6, 0]);
  assert.equal((await publicPage.goto(`${fixture.origin}/c/address-hidden-draft/`)).status(), 404);
});

async function cancelExit(page, action) {
  const before = await page.evaluate(() => performance.timeOrigin);
  const url = page.url();
  const dialog = page.waitForEvent('dialog');
  const attempted = action().catch((error) => {
    assert.match(error.message, /Timeout|ERR_ABORTED/iu);
  });
  const prompt = await dialog;
  assert.equal(prompt.type(), 'beforeunload');
  await prompt.dismiss();
  await attempted;
  assert.equal(page.url(), url);
  assert.equal(await page.evaluate(() => performance.timeOrigin), before);
}

test('profile search, clear, paging and refresh share the real dirty-form guard and preserve drafts on Cancel', async ({ fixture, page }) => {
  await prepareAdmin(fixture, page, [resource('guarded-resource', 0), resource('guarded-moderation', 1)]);
  await seedManyProfiles(fixture);
  await open(fixture, page, '?state=all&profile_q=inventory&profile_order=oldest');
  await row(page, 'guarded-resource').getByLabel('Categoría').fill('Corrección que debe conservarse');
  const moderation = page.waitForResponse((response) => response.request().method() === 'POST'
    && new URL(response.url()).pathname.includes('/api/admin/recursos/ocultar/'));
  await row(page, 'guarded-moderation').getByRole('button', { name: 'Ocultar recurso' }).click();
  assert.equal((await moderation).status(), 200);
  await expect(page.locator('[data-view-transition-shell]')).toBeVisible();
  await queryInput(page).fill('Persona');
  page.setDefaultNavigationTimeout(2_000);
  try {
    await cancelExit(page, () => profileSearch(page).getByRole('button', { name: 'Buscar', exact: true }).click());
    await expect(row(page, 'guarded-resource').getByLabel('Categoría')).toHaveValue('Corrección que debe conservarse');
    await cancelExit(page, () => profiles(page).getByRole('link', { name: /Limpiar/u }).click());
    await cancelExit(page, () => profiles(page).getByRole('navigation', { name: 'Paginación de perfiles' }).getByRole('link', { name: /siguiente/iu }).click());
    await cancelExit(page, () => page.getByRole('button', { name: 'Actualizar vista', exact: true }).click());
    assert.equal((await fixture.rawResource('guarded-resource')).category, 'Serverless');
    const dialog = page.waitForEvent('dialog');
    const navigation = profileSearch(page).getByRole('button', { name: 'Buscar', exact: true }).click();
    await (await dialog).accept();
    await navigation;
    await expect(queryInput(page)).toHaveValue('Persona');
    await expect(row(page, 'guarded-resource').getByLabel('Categoría')).toHaveValue('Serverless');
    assert.equal((await fixture.rawResource('guarded-resource')).version, 1, 'discarding a correction never saves or replays it');
    assert.equal((await fixture.rawResource('guarded-moderation')).hidden, true, 'navigation preserves the already committed structural action');
  } finally { page.setDefaultNavigationTimeout(30_000); }
});

test('claims for off-page profiles reread unique totals and defer refresh while an unrelated correction exists', async ({ fixture, page }) => {
  await prepareAdmin(fixture, page, [resource('shared-overview', 0), resource('new-overview', 1), resource('draft-overview', 2)]);
  const firstCookie = await loginAsSeparateOwner(fixture, 'overview-first', 'first@example.invalid');
  const first = await createProfile(fixture, firstCookie, { displayName: 'Primer solicitante', slug: 'primer-solicitante' });
  const secondCookie = await loginAsSeparateOwner(fixture, 'overview-second', 'second@example.invalid');
  const second = await createProfile(fixture, secondCookie, { displayName: 'Segundo solicitante', slug: 'segundo-solicitante' });
  await seedManyProfiles(fixture, 26);
  const sharing = await fixture.creatorStore.get('profile:inventory-25');
  sharing.placements = { 'existing-shared': { resourceId: 'shared-overview', selectedForDirectory: false } };
  sharing.order.ordinary = ['existing-shared'];
  await fixture.creatorStore.transact({ puts: [{ key: `profile:${sharing.id}`, value: sharing }] });
  const claimA = await submitCreatorClaim(fixture, firstCookie, ['shared-overview']);
  const claimB = await submitCreatorClaim(fixture, secondCookie, ['new-overview']);
  await open(fixture, page);
  await expect(profileRow(page, first.id)).toHaveCount(0);
  await expect(profileRow(page, second.id)).toHaveCount(0);
  const safeProfiles = await page.locator('#creator-admin-data').textContent().then((text) => JSON.parse(text).profiles);
  assert.equal(safeProfiles.length, 28);
  assert.ok(safeProfiles.some(({ id }) => id === first.id));
  assert.equal(safeProfiles.some((item) => Object.hasOwn(item, 'placements')), false);
  await totals(page, [3, 28, 1]);
  const formA = page.locator(`[data-admin-claim="${claimA.id}"] form`);
  await formA.getByRole('checkbox', { name: /Confirmo que revisé/u }).check();
  const firstReload = page.waitForNavigation();
  await formA.getByRole('button', { name: 'Vincular recursos seleccionados' }).click();
  await firstReload;
  assert.deepEqual(Object.values((await fixture.rawOwner(firstCookie)).profile.placements).map(({ resourceId }) => resourceId), ['shared-overview']);
  await totals(page, [3, 28, 1]);
  await expect(page.locator(`[data-admin-claim="${claimA.id}"]`)).toHaveCount(0);
  await searchProfiles(page, 'primer-solicitante');
  await expectLinkCount(page, first.id, 1);
  await profiles(page).getByRole('link', { name: /Limpiar/u }).click();
  await expect(readMarker(page)).toBeVisible();
  const previousRead = await readMarker(page).getAttribute('datetime');
  assert.ok(Number.isFinite(Date.parse(previousRead)), 'the visible read marker identifies this load');
  fixture.advanceCreatorTime(60_000);
  await row(page, 'draft-overview').getByLabel('Categoría').fill('Seguridad');
  const documentTime = await page.evaluate(() => performance.timeOrigin);
  const formB = page.locator(`[data-admin-claim="${claimB.id}"] form`);
  await formB.getByRole('checkbox', { name: /Confirmo que revisé/u }).check();
  const grant = page.waitForResponse((response) => response.request().method() === 'POST' && new URL(response.url()).pathname === '/api/admin/reclamaciones/vincular/');
  await formB.getByRole('button', { name: 'Vincular recursos seleccionados' }).click();
  assert.equal((await grant).status(), 200);
  await expect(page.locator('[data-view-transition-shell]')).toBeVisible();
  await expect(page.locator('[data-view-transition]')).toContainText(/actualiza|desactualiz/iu);
  await expect(readMarker(page)).toHaveAttribute('datetime', previousRead);
  await expect(row(page, 'draft-overview').getByLabel('Categoría')).toHaveValue('Seguridad');
  assert.equal(await page.evaluate(() => performance.timeOrigin), documentTime);
  assert.deepEqual(Object.values((await fixture.rawOwner(secondCookie)).profile.placements).map(({ resourceId }) => resourceId), ['new-overview']);
  await totals(page, [3, 28, 1]);
  const secondReload = page.waitForNavigation();
  await row(page, 'draft-overview').getByRole('button', { name: 'Guardar clasificación' }).click();
  await secondReload;
  await totals(page, [3, 28, 2]);
  assert.ok(Date.parse(await readMarker(page).getAttribute('datetime')) > Date.parse(previousRead), 'only a real reread advances the read marker');
  await expect(page.locator('[data-view-transition-shell]')).toBeHidden();
  await searchProfiles(page, 'segundo-solicitante');
  await expectLinkCount(page, second.id, 1);
  assert.equal((await fixture.rawResource('draft-overview')).category, 'Seguridad');
  assert.equal((await fixture.creatorStore.get(`claim:${claimB.id}`)).status, 'resolved');
});

test('an uncertain receipt for an off-page profile pauses related claims and recovers by read without replay', async ({ fixture, page }) => {
  await prepareAdmin(fixture, page, [resource('uncertain-first', 0), resource('uncertain-next', 1), resource('uncertain-draft', 2)]);
  const cookie = await loginAsSeparateOwner(fixture, 'overview-uncertain', 'uncertain@example.invalid');
  const owner = await createProfile(fixture, cookie, { displayName: 'Solicitante fuera de página', slug: 'solicitante-fuera-pagina' });
  await seedManyProfiles(fixture, 26);
  const first = await submitCreatorClaim(fixture, cookie, ['uncertain-first']);
  const next = await submitCreatorClaim(fixture, cookie, ['uncertain-next']);
  await open(fixture, page);
  await expect(profileRow(page, owner.id)).toHaveCount(0);
  const initial = JSON.parse(await page.locator('#creator-admin-data').textContent());
  assert.equal(initial.profiles.length, 27);
  assert.equal(initial.profiles.find(({ id }) => id === owner.id)?.version, 1,
    'the complete private JSON retains the profile revision despite pagination');
  await totals(page, [3, 27, 0]);
  const previousRead = await readMarker(page).getAttribute('datetime');
  fixture.advanceCreatorTime(60_000);
  const documentTime = await page.evaluate(() => performance.timeOrigin);
  await row(page, 'uncertain-draft').getByLabel('Categoría').fill('Seguridad');
  const firstForm = page.locator(`[data-admin-claim="${first.id}"] form`);
  const nextForm = page.locator(`[data-admin-claim="${next.id}"] form`);
  await firstForm.getByRole('checkbox', { name: /Confirmo que revisé/u }).check();
  let attempts = 0;
  const suppressProfileReceipt = async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    attempts += 1;
    const response = await route.fetch();
    assert.equal(response.status(), 200, 'the actual grant commits before its observation is removed');
    const payload = await response.json();
    assert.ok(payload.versionChanges.some(({ entity, id }) => entity === 'profile' && id === owner.id));
    payload.versionChanges = payload.versionChanges.filter(({ entity }) => entity !== 'profile');
    await route.fulfill({ response, body: JSON.stringify(payload) });
  };
  await page.route('**/api/admin/reclamaciones/vincular/**', suppressProfileReceipt);
  try {
    const completion = page.waitForResponse((response) => response.request().method() === 'POST'
      && new URL(response.url()).pathname === '/api/admin/reclamaciones/vincular/');
    await firstForm.getByRole('button', { name: 'Vincular recursos seleccionados' }).click();
    assert.equal((await completion).status(), 200);
    await expect(nextForm.getByRole('button', { name: 'Vincular recursos seleccionados' })).toBeDisabled();
    await expect(row(page, 'uncertain-first').getByRole('button', { name: 'Guardar clasificación' })).toBeDisabled();
    await expect(row(page, 'uncertain-draft').getByRole('button', { name: 'Guardar clasificación' })).toBeEnabled();
    await expect(row(page, 'uncertain-draft').getByLabel('Categoría')).toHaveValue('Seguridad');
    await expect(profileRow(page, owner.id)).toHaveCount(0);
    assert.equal(await page.evaluate(() => performance.timeOrigin), documentTime);
    await expect(readMarker(page)).toHaveAttribute('datetime', previousRead);
    await totals(page, [3, 27, 0]);
    assert.deepEqual(Object.values((await fixture.rawOwner(cookie)).profile.placements).map(({ resourceId }) => resourceId), ['uncertain-first']);
    const reload = page.waitForNavigation();
    await row(page, 'uncertain-draft').getByRole('button', { name: 'Guardar clasificación' }).click();
    await reload;
    assert.equal(attempts, 1, 'safe refresh never replays the committed grant');
    assert.equal((await fixture.rawResource('uncertain-draft')).category, 'Seguridad');
    await expect(page.locator(`[data-admin-claim="${first.id}"]`)).toHaveCount(0);
    await expect(nextForm.getByRole('button', { name: 'Vincular recursos seleccionados' })).toBeEnabled();
    await totals(page, [3, 27, 1]);
    const fresh = JSON.parse(await page.locator('#creator-admin-data').textContent());
    assert.equal(fresh.profiles.find(({ id }) => id === owner.id)?.version, 2);
  } finally {
    await page.unroute('**/api/admin/reclamaciones/vincular/**', suppressProfileReceipt);
  }
  await nextForm.getByRole('checkbox', { name: /Confirmo que revisé/u }).check();
  const reload = page.waitForNavigation();
  await nextForm.getByRole('button', { name: 'Vincular recursos seleccionados' }).click();
  await reload;
  await totals(page, [3, 27, 2]);
  assert.equal((await fixture.rawOwner(cookie)).profile.version, 3, 'the next real grant uses the reread revision');
  assert.equal((await fixture.creatorStore.get(`claim:${next.id}`)).status, 'resolved');
});

test('profile filters keep every control inside the form from mobile through desktop in both themes', async ({ fixture, page }) => {
  await prepareAdmin(fixture, page, []);
  await seedProfile(fixture, 'mobile-profile', { displayName: 'Nombre de creadora suficientemente largo para probar el espacio disponible', published: true });
  await open(fixture, page);
  for (const width of [390, 701, 768, 960, 961, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    for (const theme of ['light', 'dark']) {
      const toggle = page.getByRole('button', { name: 'Modo oscuro', exact: true });
      const pressed = theme === 'dark' ? 'true' : 'false';
      if (await toggle.getAttribute('aria-pressed') !== pressed) await toggle.click();
      await expect(toggle).toHaveAttribute('aria-pressed', pressed);
      assert.equal(await profileRow(page, 'mobile-profile').count(), 1);
      await expect(profileRow(page, 'mobile-profile').getByRole('button', { name: 'Ocultar perfil' })).toBeVisible();
      await expect(profileRow(page, 'mobile-profile').getByRole('link', { name: /Ver página/u })).toBeVisible();
      await expectProfileFiltersFit(page, width);
    }
  }
});
