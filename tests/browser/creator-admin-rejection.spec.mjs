import assert from 'node:assert/strict';
import { expect, test } from '../fixtures/creator-browser-test.mjs';
import {
  adminPath,
  prepareAdmin,
  resource,
  root,
  row,
} from '../fixtures/creator-admin.mjs';
import { adminResourceCommandMatches } from '../fixtures/creator-pages.mjs';

test.use({ actionTimeout: 7_500 });

const profileRow = (page, id) => page.locator(`[data-admin-profile="${id}"]`);
const saveButton = (page, id) => row(page, id).getByRole('button', { name: 'Guardar clasificación' });
const rejectButton = (page, id) => row(page, id).getByRole('button', { name: /Rechazar/iu });
const approveButton = (page, id) => row(page, id).getByRole('button', { name: 'Aprobar para el directorio' });
const restoreButton = (page, id) => row(page, id).getByRole('button', { name: 'Restaurar recurso' });
const resourceAction = (page, id, action) => page.waitForResponse((response) => response.request().method() === 'POST'
  && adminResourceCommandMatches(response.url(), id, action));

async function openAdmin(fixture, page, query = '?state=all&page=1') {
  const response = await page.goto(`${fixture.origin}${adminPath}${query}`);
  assert.equal(response.status(), 200);
  await expect(root(page)).toBeVisible();
}

async function expectGlobalTotals(page, { resources, profiles, creatorResources }) {
  for (const [label, value] of [
    ['Enlaces en total', resources],
    ['Perfiles de creadores', profiles],
    ['Enlaces únicos en perfiles', creatorResources],
  ]) {
    const labelNode = page.getByText(label, { exact: true });
    const card = labelNode.locator('xpath=ancestor::*[self::article or self::section][1]');
    await expect(card).toContainText(new RegExp(`(?:^|\\D)${value}(?:\\D|$)`, 'u'));
  }
}

async function seedProfile(fixture, {
  id = 'rejection-profile',
  slug = 'rejection-profile',
  resourceId,
  published = true,
  hidden = false,
  selectedForDirectory = true,
} = {}) {
  const placementId = `placement-${id}-resource`;
  const profile = {
    recordType: 'creatorState', schemaVersion: 2, id, version: 1,
    displayName: 'Perfil de rechazo', slug, published, hidden,
    createdAt: Date.UTC(2026, 10, 1), updatedAt: Date.UTC(2026, 10, 1),
    programs: [], socials: {},
    placements: { [placementId]: { resourceId, selectedForDirectory } },
    order: { featured: [], ordinary: [placementId] }, series: {},
  };
  const result = await fixture.creatorStore.transact({
    puts: [
      { key: `profile:${id}`, value: profile },
      { key: `alias:${slug}`, value: { recordType: 'profileAlias', slug, profileId: id, version: 1 } },
    ],
  });
  assert.equal(result, true);
  return { profile, placementId };
}

async function dismissRefresh(page) {
  const originalUrl = page.url();
  const originalDocument = await page.evaluate(() => performance.timeOrigin);
  page.setDefaultNavigationTimeout(3_000);
  const dialogPromise = page.waitForEvent('dialog', { timeout: 3_000 });
  const navigation = root(page).locator('[data-refresh-view]').click().then(
    () => ({ error: null }),
    (error) => ({ error }),
  );
  try {
    const dialog = await dialogPromise;
    assert.equal(dialog.type(), 'beforeunload');
    await dialog.dismiss();
    const outcome = await navigation;
    if (outcome.error) assert.match(outcome.error.message, /Timeout|ERR_ABORTED/iu);
    assert.equal(page.url(), originalUrl);
    assert.equal(await page.evaluate(() => performance.timeOrigin), originalDocument);
  } finally {
    page.setDefaultNavigationTimeout(30_000);
  }
}

async function abortFirstResponseForRejection(page, resourceId) {
  const writes = [];
  let resolveFinished;
  const firstFinished = new Promise((resolve) => { resolveFinished = resolve; });
  const handler = async (route) => {
    const request = route.request();
    if (request.method() !== 'POST' || !adminResourceCommandMatches(request.url(), resourceId, 'revocar')) {
      await route.continue();
      return;
    }
    writes.push({
      method: request.method(),
      url: request.url(),
      body: request.postData() ? JSON.parse(request.postData()) : undefined,
    });
    const response = await route.fetch();
    assert.equal(response.status(), 200, 'the real rejection commits before delivery is lost');
    const body = await response.json();
    if (writes.length === 1) {
      try { await route.abort('failed'); } finally { resolveFinished(); }
    } else await route.fulfill({ response, json: body });
  };
  await page.route('**/api/admin/**', handler);
  return {
    writes,
    firstFinished,
    async stop() { await page.unroute('**/api/admin/**', handler); },
  };
}

async function holdFirstResponseForRejection(page, resourceId) {
  const writes = [];
  let responseStatus;
  let releaseGate;
  let resolveObserved;
  let resolveDelivered;
  const gate = new Promise((resolve) => { releaseGate = resolve; });
  const requestObserved = new Promise((resolve) => { resolveObserved = resolve; });
  const responseDelivered = new Promise((resolve) => { resolveDelivered = resolve; });
  const handler = async (route) => {
    const request = route.request();
    if (request.method() !== 'POST' || !adminResourceCommandMatches(request.url(), resourceId, 'revocar')) {
      await route.continue();
      return;
    }
    writes.push({
      method: request.method(),
      url: request.url(),
      body: request.postData() ? JSON.parse(request.postData()) : undefined,
    });
    const response = await route.fetch();
    assert.equal(response.status(), 200, 'the real rejection commits while its response is held');
    responseStatus = response.status();
    const body = await response.json();
    resolveObserved();
    await gate;
    await route.fulfill({ response, json: body });
    resolveDelivered();
  };
  await page.route('**/api/admin/**', handler);
  return {
    writes,
    responseStatus: () => responseStatus,
    requestObserved,
    responseDelivered,
    release: () => releaseGate(),
    async stop() { await page.unroute('**/api/admin/**', handler); },
  };
}

function withoutActionRevisionFields(value) {
  const copy = structuredClone(value);
  for (const field of ['published', 'approvalRevoked', 'version', 'updatedAt']) delete copy[field];
  return copy;
}

test('rejecting a placed resource uses revocar, preserves the profile, keeps its public page, and reapproves from a fresh filter', async ({ fixture, page, publicPage }) => {
  const id = 'reject+resource & one';
  const slug = 'rejection-profile';
  const initial = resource(id, 0, {
    title: 'Enlace colocado antes del rechazo',
    url: 'https://admin-fixture.example.invalid/rejection-resource-one',
    description: 'Descripción del enlace que debe conservarse al rechazar y reaprobar.',
    directoryControl: 'creator',
    editorProfileId: 'rejection-profile',
    category: 'Seguridad',
    kind: 'content',
    format: 'Artículo',
    topics: ['Seguridad'],
    published: false,
    approvalRevoked: false,
    hidden: false,
  });
  await prepareAdmin(fixture, page, [initial]);
  const { profile } = await seedProfile(fixture, { resourceId: id, slug });
  const profileBefore = structuredClone(profile);

  const publicBefore = await publicPage.goto(`${fixture.origin}/c/${slug}/`);
  assert.equal(publicBefore.status(), 200);
  await expect(publicPage.getByRole('link', { name: initial.title, exact: true })).toHaveCount(1);

  const query = `?q=${encodeURIComponent(id)}&state=all&page=1&profile_q=${encodeURIComponent(slug)}&profile_state=all&profile_order=name-asc&profile_page=1`;
  await openAdmin(fixture, page, query);
  await expectGlobalTotals(page, { resources: 1, profiles: 1, creatorResources: 1 });
  const pending = row(page, id);
  await expect(rejectButton(page, id)).toBeVisible();
  await expect(pending.getByRole('button', { name: 'Aprobar para el directorio' })).toHaveCount(1);
  await expect(pending.getByRole('button', { name: 'Revocar aprobación' })).toHaveCount(0);

  const before = await fixture.rawResource(id);
  const held = await holdFirstResponseForRejection(page, id);
  const inFlightWrites = [];
  const captureWrite = (request) => {
    const method = request.method();
    if (['POST', 'PATCH', 'PUT', 'DELETE'].includes(method)
      && new URL(request.url()).pathname.startsWith('/api/admin/')) inFlightWrites.push(request);
  };
  page.on('request', captureWrite);
  const reload = page.waitForNavigation({ waitUntil: 'load' });
  const click = rejectButton(page, id).click();
  try {
    await held.requestObserved;
    await expect(rejectButton(page, id)).toBeDisabled();
    await expect(pending.getByRole('button', { name: 'Ocultar recurso' })).toBeDisabled();
    await expect(saveButton(page, id)).toBeDisabled();
    await expect(profileRow(page, profile.id).getByRole('button', { name: 'Ocultar perfil' })).toBeDisabled();
    await expect(pending.getByLabel('Categoría')).toBeEditable();
    assert.equal(held.writes.length, 1);
    assert.equal(inFlightWrites.length, 1, 'one real rejection is active while its response is held');
    held.release();
    await held.responseDelivered;
    await click;
    await reload;
  } finally {
    held.release();
    page.off('request', captureWrite);
    await held.stop();
  }
  assert.equal(inFlightWrites.length, 1, 'the guard prevents another admin write before the rejection settles');
  assert.equal(held.responseStatus(), 200);
  assert.deepEqual(held.writes[0].body, { version: before.version });
  const reloadedUrl = new URL(page.url());
  for (const [key, value] of new URLSearchParams(query)) {
    assert.equal(reloadedUrl.searchParams.get(key), value,
      `the real structural write preserves the ${key} collection query`);
  }
  await expectGlobalTotals(page, { resources: 1, profiles: 1, creatorResources: 1 });

  const rejected = await fixture.rawResource(id);
  assert.equal(rejected.published, false);
  assert.equal(rejected.approvalRevoked, true);
  assert.equal(rejected.hidden, false, 'rejection does not hide the resource');
  assert.equal(rejected.version, before.version + 1);
  assert.deepEqual(withoutActionRevisionFields(rejected), withoutActionRevisionFields(before),
    'rejection preserves the complete resource record apart from its approval state and revision');
  assert.deepEqual(await fixture.creatorStore.get(`profile:${profile.id}`), profileBefore,
    'the placement and public profile are untouched by rejection');
  const publicAfterReject = await publicPage.goto(`${fixture.origin}/c/${slug}/`);
  assert.equal(publicAfterReject.status(), 200);
  await expect(publicPage.getByRole('link', { name: initial.title, exact: true })).toHaveCount(1);

  await openAdmin(fixture, page, '?state=revoked&page=1');
  await expect(row(page, id)).toBeVisible();
  await expect(row(page, id)).toContainText('aprobación revocada');
  await expect(rejectButton(page, id)).toHaveCount(0);
  await expect(approveButton(page, id)).toBeVisible();
  await expectGlobalTotals(page, { resources: 1, profiles: 1, creatorResources: 1 });
  await page.goto(`${fixture.origin}${adminPath}?q=${encodeURIComponent(id)}&state=pending&page=1&profile_q=${encodeURIComponent(slug)}&profile_state=all&profile_order=name-asc&profile_page=1`);
  await expect(root(page)).toBeVisible();
  await expect(row(page, id)).toHaveCount(0);
  await expectGlobalTotals(page, { resources: 1, profiles: 1, creatorResources: 1 });
  await page.goto(`${fixture.origin}${adminPath}?q=${encodeURIComponent(id)}&state=approved&page=1&profile_q=${encodeURIComponent(slug)}&profile_state=all&profile_order=name-asc&profile_page=1`);
  await expect(root(page)).toBeVisible();
  await expect(row(page, id)).toHaveCount(0);

  await openAdmin(fixture, page, '?state=revoked&page=1');
  const approval = resourceAction(page, id, 'aprobar');
  const approvalReload = page.waitForNavigation({ waitUntil: 'load' });
  await approveButton(page, id).click();
  const approvalResponse = await approval;
  await approvalReload;
  assert.equal(approvalResponse.status(), 200);
  assert.deepEqual(JSON.parse(approvalResponse.request().postData()), { version: rejected.version });
  const reapproved = await fixture.rawResource(id);
  assert.equal(reapproved.published, true);
  assert.equal(reapproved.approvalRevoked, false);
  assert.equal(reapproved.hidden, false);
  assert.equal(reapproved.version, rejected.version + 1);
  assert.deepEqual(withoutActionRevisionFields(reapproved), withoutActionRevisionFields(rejected),
    'reapproval preserves the complete resource record apart from its approval state and revision');
  assert.deepEqual(await fixture.creatorStore.get(`profile:${profile.id}`), profileBefore,
    'reapproval does not alter the placement');
  const publicAfterApprove = await publicPage.goto(`${fixture.origin}/c/${slug}/`);
  assert.equal(publicAfterApprove.status(), 200);
  await expect(publicPage.getByRole('link', { name: initial.title, exact: true })).toHaveCount(1);
  await openAdmin(fixture, page, `?q=${encodeURIComponent(id)}&state=approved&page=1&profile_q=${encodeURIComponent(slug)}&profile_state=all&profile_order=name-asc&profile_page=1`);
  await expectGlobalTotals(page, { resources: 1, profiles: 1, creatorResources: 1 });
  const approvedRow = row(page, id);
  await expect(approvedRow.getByRole('button', { name: 'Revocar aprobación' })).toBeVisible();
  await expect(rejectButton(page, id)).toHaveCount(0);

  const approvalBeforeRevocation = await fixture.rawResource(id);
  const pendingCorrection = approvedRow.getByLabel('Categoría');
  await pendingCorrection.fill('Borrador conservado al revocar');
  const revocation = resourceAction(page, id, 'revocar');
  await approvedRow.getByRole('button', { name: 'Revocar aprobación' }).click();
  const revocationResponse = await revocation;
  assert.equal(revocationResponse.status(), 200);
  assert.deepEqual(JSON.parse(revocationResponse.request().postData()), { version: approvalBeforeRevocation.version });
  await expect(approvedRow.locator('[data-item-status]')).toContainText(/Aprobación revocada/iu);
  await expect(approvedRow.locator('[data-item-status]')).toContainText(/páginas de creadores/iu);
  await expect(approvedRow.locator('[data-item-status]')).not.toContainText(/Propuesta rechazada/iu);
  await expect(pendingCorrection).toHaveValue('Borrador conservado al revocar');
  const revokedAfterApproval = await fixture.rawResource(id);
  assert.equal(revokedAfterApproval.published, false);
  assert.equal(revokedAfterApproval.approvalRevoked, true);
  assert.equal(revokedAfterApproval.version, approvalBeforeRevocation.version + 1);
  assert.equal(revokedAfterApproval.category, approvalBeforeRevocation.category,
    'revocation does not submit the unrelated classification draft');
  await pendingCorrection.fill(approvalBeforeRevocation.category);
  const finalRead = page.waitForNavigation({ waitUntil: 'load' });
  await page.getByRole('button', { name: 'Actualizar vista', exact: true }).click();
  await finalRead;
  await expect(row(page, id)).toHaveCount(0, 'the approved filter excludes the newly revoked resource after refresh');
  await openAdmin(fixture, page, `?q=${encodeURIComponent(id)}&state=revoked&page=1&profile_q=${encodeURIComponent(slug)}&profile_state=all&profile_order=name-asc&profile_page=1`);
  await expect(row(page, id).getByRole('button', { name: 'Aprobar para el directorio' })).toBeVisible();
  await expect(row(page, id).getByRole('button', { name: 'Revocar aprobación' })).toHaveCount(0);
});

test('an incomplete pending resource and an event without classification can both be rejected', async ({ fixture, page }) => {
  const eventId = 'reject-event-without-classification';
  const incompleteId = 'reject-incomplete-pending';
  const hiddenId = 'reject-hidden-pending';
  const hiddenSlug = 'hidden-rejection-profile';
  await prepareAdmin(fixture, page, [
    resource(eventId, 0, {
      recordType: 'event',
      title: 'Evento pendiente sin clasificación',
      description: 'Descripción del evento que debe conservarse al rechazar y reaprobar.',
      url: undefined,
      registrationUrl: 'https://events.example.invalid/reject-event-without-classification',
      category: undefined,
      kind: undefined,
      format: undefined,
      topics: undefined,
      startsAt: '2099-05-01T17:00:00Z',
      endsAt: '2099-05-01T19:00:00Z',
      timeZone: 'UTC',
      organizer: 'Comunidad de prueba',
      mode: 'online',
    }),
    resource(incompleteId, 1, {
      title: 'Pendiente incompleto', category: '', kind: '', format: '', topics: [],
    }),
    resource(hiddenId, 2, {
      title: 'Pendiente oculto', hidden: true,
      directoryControl: 'creator', editorProfileId: 'hidden-rejection-profile',
    }),
  ]);
  await seedProfile(fixture, { id: 'hidden-rejection-profile', slug: hiddenSlug, resourceId: hiddenId });
  const hiddenPublicBefore = await page.goto(`${fixture.origin}/c/${hiddenSlug}/`);
  assert.equal(hiddenPublicBefore.status(), 200);
  await expect(page.getByRole('link', { name: 'Pendiente oculto', exact: true })).toHaveCount(0,
    'hidden placement is independent of its pending approval');
  await openAdmin(fixture, page);
  const event = row(page, eventId);
  const incomplete = row(page, incompleteId);
  const hidden = row(page, hiddenId);
  await expect(event.locator('[data-classification-form]')).toHaveCount(0);
  await expect(event).toContainText('Los eventos se revisan sin clasificación de recursos.');
  await expect(rejectButton(page, eventId)).toBeVisible();
  await expect(incomplete.locator('[data-classification-form]')).toHaveCount(1);
  await expect(incomplete.getByLabel('Categoría')).toHaveValue('');
  await expect(rejectButton(page, incompleteId)).toBeVisible();
  await expect(rejectButton(page, hiddenId)).toBeVisible();
  await expect(restoreButton(page, hiddenId)).toBeVisible();

  const eventBefore = await fixture.rawResource(eventId);
  const eventRejection = resourceAction(page, eventId, 'revocar');
  const eventReload = page.waitForNavigation({ waitUntil: 'load' });
  await rejectButton(page, eventId).click();
  assert.equal((await eventRejection).status(), 200);
  await eventReload;
  const rejectedEvent = await fixture.rawResource(eventId);
  assert.equal(rejectedEvent.published, false);
  assert.equal(rejectedEvent.approvalRevoked, true);
  assert.equal(rejectedEvent.version, 2);
  assert.deepEqual(withoutActionRevisionFields(rejectedEvent), withoutActionRevisionFields(eventBefore),
    'event rejection preserves its complete record and non-empty description');

  const eventApproval = resourceAction(page, eventId, 'aprobar');
  const eventApprovalReload = page.waitForNavigation({ waitUntil: 'load' });
  await approveButton(page, eventId).click();
  assert.equal((await eventApproval).status(), 200);
  await eventApprovalReload;
  const reapprovedEvent = await fixture.rawResource(eventId);
  assert.equal(reapprovedEvent.published, true, 'a valid event can be reapproved after rejection');
  assert.equal(reapprovedEvent.approvalRevoked, false);
  assert.equal(reapprovedEvent.version, 3);
  assert.deepEqual(withoutActionRevisionFields(reapprovedEvent), withoutActionRevisionFields(rejectedEvent),
    'event reapproval preserves its complete record apart from approval state and revision');
  await expect(row(page, eventId).locator('[data-classification-form]')).toHaveCount(0);

  const incompleteRejection = resourceAction(page, incompleteId, 'revocar');
  const incompleteReload = page.waitForNavigation({ waitUntil: 'load' });
  await rejectButton(page, incompleteId).click();
  assert.equal((await incompleteRejection).status(), 200);
  await incompleteReload;
  const rejectedIncomplete = await fixture.rawResource(incompleteId);
  assert.equal(rejectedIncomplete.published, false);
  assert.equal(rejectedIncomplete.approvalRevoked, true);
  assert.equal(rejectedIncomplete.category, '');
  assert.equal(rejectedIncomplete.kind, '');
  assert.equal(rejectedIncomplete.format, '');
  assert.deepEqual(rejectedIncomplete.topics, []);

  const hiddenRejection = resourceAction(page, hiddenId, 'revocar');
  const hiddenRejectionReload = page.waitForNavigation({ waitUntil: 'load' });
  await rejectButton(page, hiddenId).click();
  assert.equal((await hiddenRejection).status(), 200);
  await hiddenRejectionReload;
  const rejectedHidden = await fixture.rawResource(hiddenId);
  assert.equal(rejectedHidden.hidden, true);
  assert.equal(rejectedHidden.published, false);
  assert.equal(rejectedHidden.approvalRevoked, true);
  await expect(rejectButton(page, hiddenId)).toHaveCount(0);
  await expect(approveButton(page, hiddenId)).toBeVisible();
  await expect(restoreButton(page, hiddenId)).toBeVisible();

  const hiddenRestore = resourceAction(page, hiddenId, 'restaurar');
  const hiddenRestoreReload = page.waitForNavigation({ waitUntil: 'load' });
  await restoreButton(page, hiddenId).click();
  assert.equal((await hiddenRestore).status(), 200);
  await hiddenRestoreReload;
  const restoredHidden = await fixture.rawResource(hiddenId);
  assert.equal(restoredHidden.hidden, false);
  assert.equal(restoredHidden.published, false, 'restoring visibility does not approve the resource');
  assert.equal(restoredHidden.approvalRevoked, true, 'restoring visibility does not clear rejection');
  await expect(approveButton(page, hiddenId)).toBeVisible();
  await expect(rejectButton(page, hiddenId)).toHaveCount(0);
  const hiddenPublicAfter = await page.goto(`${fixture.origin}/c/${hiddenSlug}/`);
  assert.equal(hiddenPublicAfter.status(), 200);
  await expect(page.getByRole('link', { name: 'Pendiente oculto', exact: true })).toHaveCount(1,
    'restoring visibility exposes the placed link without approving it');
});

test('rejection keeps a dirty classification through Cancel, then saves against the new version before reapproval', async ({ fixture, page }) => {
  const id = 'reject-dirty-classification';
  await prepareAdmin(fixture, page, [resource(id, 0)]);
  await openAdmin(fixture, page);
  const target = row(page, id);
  await target.getByLabel('Categoría').fill('Certificaciones');
  const before = await fixture.rawResource(id);
  await expect(rejectButton(page, id)).toBeVisible();
  const rejection = resourceAction(page, id, 'revocar');
  await rejectButton(page, id).click();
  assert.equal((await rejection).status(), 200);
  await expect(target.getByLabel('Categoría')).toHaveValue('Certificaciones');
  await expect(root(page).locator('[data-view-transition]')).toBeVisible();
  await expect(target.locator('[data-item-status]')).toContainText(/rechaz/iu,
    'the pending confirmation identifies rejection rather than only a generic revocation');
  await expect(target.locator('[data-item-status]')).toContainText(/página|perfil/iu,
    'the pending confirmation explains that the creator-page link remains visible');
  await dismissRefresh(page);
  await expect(target.getByLabel('Categoría')).toHaveValue('Certificaciones');

  const save = page.waitForResponse((response) => response.request().method() === 'PATCH'
    && adminResourceCommandMatches(response.url(), id));
  const reload = page.waitForNavigation({ waitUntil: 'load' });
  await saveButton(page, id).click();
  const saveResponse = await save;
  await reload;
  assert.equal(saveResponse.status(), 200);
  assert.equal(JSON.parse(saveResponse.request().postData()).version, before.version + 1,
    'classification uses the revision produced by rejection without a stale replay');
  const classified = await fixture.rawResource(id);
  assert.equal(classified.category, 'Certificaciones');
  assert.equal(classified.version, before.version + 2);

  const approval = resourceAction(page, id, 'aprobar');
  const approvalReload = page.waitForNavigation({ waitUntil: 'load' });
  await approveButton(page, id).click();
  assert.equal((await approval).status(), 200);
  await approvalReload;
  const final = await fixture.rawResource(id);
  assert.equal(final.published, true);
  assert.equal(final.approvalRevoked, false);
  assert.equal(final.category, 'Certificaciones');
  assert.equal(final.version, before.version + 3);
});

test('a lost rejection response preserves the real commit and requires Refresh before one explicit reapproval', async ({ fixture, page }) => {
  const id = 'reject-lost-response';
  await prepareAdmin(fixture, page, [resource(id, 0)]);
  await openAdmin(fixture, page);
  const route = await abortFirstResponseForRejection(page, id);
  try {
    const reject = rejectButton(page, id);
    await reject.click();
    await route.firstFinished;
    assert.equal(route.writes.length, 1);
    assert.deepEqual(route.writes[0].body, { version: 1 });
    const stored = await fixture.rawResource(id);
    assert.equal(stored.published, false);
    assert.equal(stored.approvalRevoked, true);
    assert.equal(stored.version, 2);
    await expect(reject).toBeDisabled();
    await expect(approveButton(page, id)).toBeDisabled();
    await expect(root(page).locator('[data-refresh-view]')).toBeVisible();
    await expect(row(page, id).locator('[data-item-status]')).toContainText('No pudimos confirmar el resultado');

    const refresh = page.waitForNavigation({ waitUntil: 'load' });
    await root(page).locator('[data-refresh-view]').click();
    await refresh;
    assert.equal(route.writes.length, 1, 'verified Refresh never replays the committed rejection');
    await expect(approveButton(page, id)).toBeEnabled();
    const approval = resourceAction(page, id, 'aprobar');
    const approvalReload = page.waitForNavigation({ waitUntil: 'load' });
    await approveButton(page, id).click();
    assert.equal((await approval).status(), 200);
    await approvalReload;
    assert.equal(route.writes.length, 1, 'only the explicit approval follows recovery');
    const final = await fixture.rawResource(id);
    assert.equal(final.published, true);
    assert.equal(final.approvalRevoked, false);
    assert.equal(final.version, 3);
  } finally {
    await route.stop();
  }
});
