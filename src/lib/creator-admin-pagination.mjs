import { canonicalCreatorPath } from './creator-public.mjs';
import { isCreatorSlug } from './creator-values.mjs';

export const ADMIN_RESOURCE_PAGE_SIZE = 25;
export const ADMIN_PROFILE_PAGE_SIZE = 25;

const RESOURCE_STATES = new Set(['all', 'pending', 'approved', 'revoked', 'hidden']);
const PROFILE_STATES = new Set(['all', 'public', 'draft', 'hidden']);
const PROFILE_ORDERS = new Set(['newest', 'oldest', 'name-asc', 'name-desc']);
const spanishNatural = new Intl.Collator('es', { sensitivity: 'base', numeric: true });

function text(value) {
  return typeof value === 'string' ? value : '';
}

function normalizedText(value) {
  return text(value).normalize('NFD').replace(/\p{Diacritic}/gu, '').toLocaleLowerCase('es');
}

function approvalState(resource) {
  if (resource.directoryApproval === 'approved'
      || resource.directoryApproval === 'revoked'
      || resource.directoryApproval === 'pending') return resource.directoryApproval;
  return resource.published === true ? 'approved' : 'pending';
}

function matchesState(resource, state) {
  if (state === 'all') return true;
  if (state === 'hidden') return resource.hidden === true;
  return approvalState(resource) === state;
}

function profileState(profile) {
  if (profile.hidden === true) return 'hidden';
  return profile.published === true ? 'public' : 'draft';
}

function matchesProfileState(profile, state) {
  return state === 'all' || profileState(profile) === state;
}

function positiveInteger(value, fallback = 1) {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function validProfileDate(value) {
  return Number.isSafeInteger(value) && value >= 0 && Number.isFinite(new Date(value).getTime())
    ? value
    : null;
}

function compareIds(left, right) {
  const leftText = text(left);
  const rightText = text(right);
  return leftText < rightText ? -1 : leftText > rightText ? 1 : 0;
}

function compareProfiles(left, right, order) {
  if (order === 'name-asc' || order === 'name-desc') {
    const leftName = text(left.displayName);
    const rightName = text(right.displayName);
    if (!leftName && rightName) return 1;
    if (leftName && !rightName) return -1;
    const result = spanishNatural.compare(leftName, rightName);
    if (result !== 0) return order === 'name-desc' ? -result : result;
    return compareIds(left.id, right.id);
  }

  const leftDate = validProfileDate(left.createdAt);
  const rightDate = validProfileDate(right.createdAt);
  if (leftDate === null && rightDate !== null) return 1;
  if (leftDate !== null && rightDate === null) return -1;
  if (leftDate !== null && rightDate !== null && leftDate !== rightDate) {
    return order === 'oldest' ? leftDate - rightDate : rightDate - leftDate;
  }
  return compareIds(left.id, right.id);
}

function profileSearchValue(profile, publicOrigin) {
  const slug = text(profile.slug);
  const canonical = isCreatorSlug(slug) ? canonicalCreatorPath(slug) : '';
  const canonicalUrl = canonical && publicOrigin
    ? new URL(canonical, publicOrigin).href
    : '';
  return [profile.id, profile.displayName, slug, canonical, canonicalUrl].map(normalizedText);
}

export function selectAdminResources(resources, searchParams, pageSize = ADMIN_RESOURCE_PAGE_SIZE) {
  if (!Array.isArray(resources) || !Number.isSafeInteger(pageSize) || pageSize < 1) {
    throw new TypeError('Admin resource pagination requires a resource list and a positive page size');
  }

  const query = text(searchParams.get('q')).trim().slice(0, 200);
  const normalizedQuery = normalizedText(query);
  const requestedState = text(searchParams.get('state'));
  const state = RESOURCE_STATES.has(requestedState) ? requestedState : 'pending';
  const queryMatches = normalizedQuery
    ? resources.filter((resource) => [resource.id, resource.title, resource.url]
      .some((value) => normalizedText(value).includes(normalizedQuery)))
    : resources;

  const stateCounts = { all: queryMatches.length, pending: 0, approved: 0, revoked: 0, hidden: 0 };
  for (const resource of queryMatches) {
    stateCounts[approvalState(resource)] += 1;
    if (resource.hidden === true) stateCounts.hidden += 1;
  }

  const filtered = queryMatches.filter((resource) => matchesState(resource, state));
  const pageCount = Math.max(1, Math.ceil(filtered.length / pageSize));
  const page = Math.min(positiveInteger(searchParams.get('page')), pageCount);
  const offset = (page - 1) * pageSize;

  return {
    resources: filtered.slice(offset, offset + pageSize),
    query,
    state,
    page,
    pageSize,
    pageCount,
    totalFiltered: filtered.length,
    totalResources: resources.length,
    firstVisible: filtered.length === 0 ? 0 : offset + 1,
    lastVisible: Math.min(offset + pageSize, filtered.length),
    stateCounts,
  };
}

export function selectAdminProfiles(profiles, searchParams, publicOrigin, pageSize = ADMIN_PROFILE_PAGE_SIZE) {
  if (!Array.isArray(profiles) || !Number.isSafeInteger(pageSize) || pageSize < 1) {
    throw new TypeError('Admin profile pagination requires a profile list and a positive page size');
  }

  const query = text(searchParams.get('profile_q')).trim().slice(0, 200);
  const normalizedQuery = normalizedText(query);
  const requestedState = text(searchParams.get('profile_state'));
  const state = PROFILE_STATES.has(requestedState) ? requestedState : 'all';
  const requestedOrder = text(searchParams.get('profile_order'));
  const order = PROFILE_ORDERS.has(requestedOrder) ? requestedOrder : 'newest';
  const queryMatches = normalizedQuery
    ? profiles.filter((profile) => profileSearchValue(profile, publicOrigin)
      .some((value) => value.includes(normalizedQuery)))
    : profiles;
  const filtered = queryMatches
    .filter((profile) => matchesProfileState(profile, state))
    .toSorted((left, right) => compareProfiles(left, right, order));
  const pageCount = Math.max(1, Math.ceil(filtered.length / pageSize));
  const page = Math.min(positiveInteger(searchParams.get('profile_page')), pageCount);
  const offset = (page - 1) * pageSize;

  return {
    profiles: filtered.slice(offset, offset + pageSize),
    query,
    state,
    order,
    page,
    pageSize,
    pageCount,
    totalFiltered: filtered.length,
    totalProfiles: profiles.length,
    firstVisible: filtered.length === 0 ? 0 : offset + 1,
    lastVisible: Math.min(offset + pageSize, filtered.length),
  };
}

function setResourceParams(params, { query, state, page }) {
  if (typeof query === 'string' && query) params.set('q', query);
  params.set('state', RESOURCE_STATES.has(state) ? state : 'pending');
  params.set('page', String(positiveInteger(page)));
}

function setProfileParams(params, { query, state, order, page }) {
  if (typeof query === 'string' && query) params.set('profile_q', query);
  params.set('profile_state', PROFILE_STATES.has(state) ? state : 'all');
  params.set('profile_order', PROFILE_ORDERS.has(order) ? order : 'newest');
  params.set('profile_page', String(positiveInteger(page)));
}

export function adminResourcePageHref({
  query, state, page,
  profileQuery, profileState: selectedProfileState, profileOrder, profilePage,
}) {
  const params = new URLSearchParams();
  setResourceParams(params, { query, state, page });
  setProfileParams(params, {
    query: profileQuery,
    state: selectedProfileState,
    order: profileOrder,
    page: profilePage,
  });
  return `/cuenta/administracion/?${params.toString()}#admin-resources`;
}

export function adminProfilePageHref({
  query, state, order, page,
  resourceQuery, resourceState, resourcePage,
}) {
  const params = new URLSearchParams();
  setResourceParams(params, { query: resourceQuery, state: resourceState, page: resourcePage });
  setProfileParams(params, { query, state, order, page });
  return `/cuenta/administracion/?${params.toString()}#admin-profiles`;
}
