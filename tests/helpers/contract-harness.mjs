import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

// Debug logging exercises every log call site; the logger reads this at import time.
process.env.LOG_LEVEL = 'DEBUG';
const { TimeTreeAuthManager, AuthenticationError } = await import('../../.test-dist/client/auth.js');
const { TimeTreeAPIClient, TimeTreeAPIError } = await import('../../.test-dist/client/api.js');
export { AuthenticationError, TimeTreeAPIError };

const here = dirname(fileURLToPath(import.meta.url));
export const FIXTURE_DIR = join(here, '..', 'fixtures');

// Fake credentials only. Tests assert none of these values reach logs or errors.
export const FAKE_EMAIL = 'fixture-user@example.invalid';
export const FAKE_PASSWORD = 'FixturePassw0rd-NotReal';
export const FAKE_SESSION = 'FIXTURE_SESSION_NOT_REAL';
export const FAKE_CSRF = 'FIXTURE_CSRF_TOKEN_NOT_REAL';

export function loadFixture(name) {
  const raw = readFileSync(join(FIXTURE_DIR, name), 'utf8');
  return name.endsWith('.json') ? JSON.parse(raw) : raw;
}

export function jsonResponse(body, status = 200, extraHeaders = {}) {
  return fakeResponse(JSON.stringify(body), status, {
    'content-type': 'application/json',
    ...extraHeaders,
  });
}

export function htmlResponse(html, status = 200, extraHeaders = {}) {
  return fakeResponse(html, status, { 'content-type': 'text/html', ...extraHeaders });
}

function fakeResponse(text, status, headers) {
  const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 200 ? 'OK' : `Status ${status}`,
    headers: { get: (name) => lower[name.toLowerCase()] ?? null },
    text: async () => text,
    json: async () => JSON.parse(text),
  };
}

/**
 * Replace global fetch with a scripted router. `routes` is a list of
 * { match: (url, method) => boolean, respond: (url, init) => response }.
 * Unmatched requests fail the test so no real network call can happen.
 */
export function installFetch(routes) {
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    const method = init.method ?? 'GET';
    calls.push({ url: String(url), method });
    const route = routes.find((r) => r.match(String(url), method));
    if (!route) {
      throw new Error(`unexpected network call: ${method} ${url}`);
    }
    return route.respond(String(url), init);
  };
  return { calls, restore: () => { globalThis.fetch = original; } };
}

export const isSignin = (url, method) => method === 'PUT' && url.endsWith('/auth/email/signin');
export const isHome = (url) => url === 'https://timetreeapp.com/';

export function signinOk() {
  return {
    match: isSignin,
    respond: () => jsonResponse(loadFixture('auth-signin.json'), 200, {
      'set-cookie': `_session_id=${FAKE_SESSION}; path=/; HttpOnly`,
    }),
  };
}

export function homePage(html = loadFixture('csrf-page.html')) {
  return { match: isHome, respond: () => htmlResponse(html) };
}

export function route(pathSuffix, body, status = 200) {
  return {
    match: (url, method) => method === 'GET' && new URL(url).pathname.endsWith(pathSuffix),
    respond: () => jsonResponse(body, status),
  };
}

export function makeStack() {
  const auth = new TimeTreeAuthManager({ email: FAKE_EMAIL, password: FAKE_PASSWORD });
  return { auth, client: new TimeTreeAPIClient(auth) };
}

/** Capture everything written to stderr via console.error (the logger sink). */
export function captureStderr() {
  const original = console.error;
  const lines = [];
  console.error = (...args) => { lines.push(args.map(String).join(' ')); };
  return { lines, restore: () => { console.error = original; } };
}

/** Deep-clone a fixture and apply a mutation, so fixtures stay pristine. */
export function mutated(fixtureName, mutate) {
  const copy = structuredClone(loadFixture(fixtureName));
  mutate(copy);
  return copy;
}

/** Recursively add unknown fields of several types to every object. */
export function withUnknownFields(value) {
  if (Array.isArray(value)) return value.map(withUnknownFields);
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = withUnknownFields(v);
    out.x_future_string = 'new';
    out.x_future_number = 42;
    out.x_future_object = { a: [1, 2, 3] };
    out.x_future_null = null;
    return out;
  }
  return value;
}
