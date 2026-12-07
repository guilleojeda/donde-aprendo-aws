import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CREATOR_CONTRACT_VERSION } from '../src/lib/creator-values.mjs';
import {
  callApi,
  createCreatorPagesHarness,
  requestContextForTestPrincipal,
  seedResource,
  sessionCsrf,
} from './fixtures/creator-pages.mjs';
import { defaultState, seedState } from './fixtures/creator-content.mjs';

const PROFILE_A = 'overview-profile-a';
const PROFILE_B = 'overview-profile-b';
const RESOURCE_ID = 'overview-shared-resource';

const ADMIN_PRINCIPAL = {
  state: 'authenticated', accountId: 'private-account-admin', csrfToken: 'csrf-admin', isAdmin: true,
};

async function seedOverview(harness) {
  const sharedPlacementA = { 'overview-placement-a': { resourceId: RESOURCE_ID, selectedForDirectory: true } };
  const sharedPlacementB = { 'overview-placement-b': { resourceId: RESOURCE_ID, selectedForDirectory: false } };
  await seedState(harness.store, 'private-account-a', defaultState({
    profileId: PROFILE_A,
    creatorVersion: 1,
    profile: { displayName: 'Perfil A', slug: 'perfil-a', published: true },
    placements: sharedPlacementA,
    order: { featured: [], ordinary: Object.keys(sharedPlacementA) },
  }));
  await seedState(harness.store, 'private-account-b', defaultState({
    profileId: PROFILE_B,
    creatorVersion: 1,
    profile: { displayName: 'Perfil B', slug: 'perfil-b', published: false },
    placements: sharedPlacementB,
    order: { featured: [], ordinary: Object.keys(sharedPlacementB) },
  }));
  await seedResource(harness.store, {
    id: RESOURCE_ID,
    title: 'Ficha compartida',
    url: 'https://catalog.example.test/overview-shared-resource',
    published: true,
    hidden: false,
    directoryControl: 'creator',
    editorProfileId: PROFILE_A,
    version: 1,
  });
  for (const [profileId, version] of [[PROFILE_A, 1], [PROFILE_B, 1]]) {
    const inserted = await harness.store.transact({
      checks: [{ key: `editor:${profileId}:${RESOURCE_ID}`, version: null }],
      puts: [{ key: `editor:${profileId}:${RESOURCE_ID}`, value: {
        recordType: 'editorReference', profileId, resourceId: RESOURCE_ID, version,
      } }],
    });
    assert.equal(inserted, true);
  }
}

async function readOverview(harness) {
  return harness.service.readAdminOverview(requestContextForTestPrincipal(ADMIN_PRINCIPAL, 'admin'));
}

async function ownerSnapshot(harness, session) {
  const response = await callApi(harness, '/api/creador/perfil/', { session });
  const body = await response.json();
  assert.equal(response.status, 200, JSON.stringify(body));
  return body;
}

async function removePlacement(harness, session, snapshot, placementId) {
  const response = await callApi(harness, `/api/creador/enlaces/${encodeURIComponent(placementId)}`, {
    session,
    method: 'DELETE',
    csrf: sessionCsrf[session],
    creatorContract: CREATOR_CONTRACT_VERSION,
    body: { creatorVersion: snapshot.creatorVersion },
  });
  const body = await response.json();
  assert.equal(response.status, 200, JSON.stringify(body));
  assert.equal(body.operation, 'remove-link');
  return body;
}

async function readdResource(harness, session, snapshot) {
  const resource = snapshot.resources.find(({ id }) => id === RESOURCE_ID);
  assert.ok(resource, 'editor retains the shared resource after its placement is removed');
  const response = await callApi(harness, '/api/creador/enlaces/', {
    session,
    method: 'POST',
    csrf: sessionCsrf[session],
    creatorContract: CREATOR_CONTRACT_VERSION,
    body: {
      creatorVersion: snapshot.creatorVersion,
      resourceId: RESOURCE_ID,
      resourceVersion: resource.version,
    },
  });
  const body = await response.json();
  assert.equal(response.status, 200, JSON.stringify(body));
  assert.equal(body.operation, 'reinclude-link');
  return body;
}

test('admin overview counts one shared resource across profiles, then tracks first/last removal and re-add', async () => {
  const initialTime = Date.UTC(2026, 9, 23);
  const harness = await createCreatorPagesHarness({ initialTime });
  await seedOverview(harness);

  const list = harness.store.list.bind(harness.store);
  harness.store.list = async (prefix) => {
    const rows = await list(prefix);
    if (prefix === 'profile:') harness.advanceTime(777);
    return rows;
  };

  let overview = await readOverview(harness);
  assert.deepEqual(overview.totals, { resourceCount: 1, profileCount: 2, creatorResourceCount: 1 });
  assert.equal(overview.readAt, initialTime + 777,
    'readAt is captured after the profile scan completes, not before the read starts');
  assert.deepEqual(new Map(overview.profiles.map(({ id, linkCount }) => [id, linkCount])), new Map([
    [PROFILE_A, 1], [PROFILE_B, 1],
  ]));

  const beforeA = await ownerSnapshot(harness, 'creator-a');
  await removePlacement(harness, 'creator-a', beforeA, 'overview-placement-a');
  overview = await readOverview(harness);
  assert.equal(overview.totals.creatorResourceCount, 1,
    'removing the first placement leaves the shared resource present through profile B');
  assert.deepEqual(new Map(overview.profiles.map(({ id, linkCount }) => [id, linkCount])), new Map([
    [PROFILE_A, 0], [PROFILE_B, 1],
  ]));

  const beforeB = await ownerSnapshot(harness, 'creator-b');
  await removePlacement(harness, 'creator-b', beforeB, 'overview-placement-b');
  overview = await readOverview(harness);
  assert.equal(overview.totals.creatorResourceCount, 0,
    'removing the last placement removes the shared resource from the union');
  assert.equal(overview.resources.length, 1, 'placement removal does not delete the catalog resource');

  const afterRemovalA = await ownerSnapshot(harness, 'creator-a');
  await readdResource(harness, 'creator-a', afterRemovalA);
  overview = await readOverview(harness);
  assert.equal(overview.totals.creatorResourceCount, 1, 're-adding the retained resource restores the union');
  assert.deepEqual(new Map(overview.profiles.map(({ id, linkCount }) => [id, linkCount])), new Map([
    [PROFILE_A, 1], [PROFILE_B, 0],
  ]));
});
