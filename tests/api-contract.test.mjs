import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  AuthenticationError,
  FAKE_CSRF,
  FAKE_EMAIL,
  FAKE_PASSWORD,
  FAKE_SESSION,
  FIXTURE_DIR,
  TimeTreeAPIError,
  captureStderr,
  homePage,
  htmlResponse,
  installFetch,
  isHome,
  isSignin,
  jsonResponse,
  loadFixture,
  makeStack,
  mutated,
  route,
  signinOk,
  withUnknownFields,
} from './helpers/contract-harness.mjs';

const CAL = '900001';
const EVENT = 'fixture-event-0001';

// Each endpoint: how to build routes from a body, and how to call the client.
const ENDPOINTS = {
  calendars: {
    fixture: 'calendars.json',
    routeFor: (body) => route('/calendars', body),
    call: (c) => c.getCalendars(),
    failure: /Failed to fetch calendars/,
  },
  events: {
    fixture: 'events-sync-page2.json', // single page, chunk=false
    routeFor: (body) => route(`/calendar/${CAL}/events/sync`, body),
    call: (c) => c.getEventsByCalendar(CAL),
    failure: /Failed to sync events/,
  },
  labels: {
    fixture: 'calendar-labels.json',
    routeFor: (body) => route(`/calendar/${CAL}/labels`, body),
    call: (c) => c.getCalendarLabels(CAL),
    failure: /Failed to fetch calendar labels/,
  },
  members: {
    fixture: 'calendar-users.json',
    routeFor: (body) => route(`/calendars/${CAL}/users`, body),
    call: (c) => c.getCalendarMembers(CAL),
    failure: /Failed to fetch calendar members/,
  },
  virtualUsers: {
    fixture: 'calendar-virtual-users.json',
    routeFor: (body) => route(`/calendars/${CAL}/virtual_users`, body),
    call: (c) => c.getCalendarVirtualUsers(CAL),
    failure: /Failed to fetch calendar virtual users/,
  },
  comments: {
    fixture: 'event-activities.json',
    routeFor: (body) => route(`/calendar/${CAL}/event/${EVENT}/activities`, body),
    call: (c) => c.listEventComments(CAL, EVENT),
    failure: /Failed to list event comments/,
  },
};

/** Run `fn` against a client whose network is scripted; always restores globals. */
async function withStack(dataRoutes, fn, { signin = signinOk(), home = homePage() } = {}) {
  const net = installFetch([signin, home, ...dataRoutes]);
  const logs = captureStderr();
  try {
    const stack = makeStack();
    return await fn({ ...stack, net, logs });
  } finally {
    logs.restore();
    net.restore();
  }
}

async function rejection(promise) {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  assert.fail('expected promise to reject');
}

// ---------------------------------------------------------------------------
// Baseline: sanitized fixtures flow through auth + HTTP client + parsing.
// ---------------------------------------------------------------------------

test('contract baseline: auth then calendar list drops deactivated calendars', async () => {
  await withStack([route('/calendars', loadFixture('calendars.json'))], async ({ client, auth }) => {
    const calendars = await client.getCalendars();
    assert.deepEqual(calendars.map((c) => c.id), [900001]);
    assert.equal(calendars[0].calendar_users.length, 3);
    assert.equal(auth.isAuthenticated(), true);
    assert.equal(auth.getCsrfToken(), FAKE_CSRF);
  });
});

test('contract baseline: event sync follows chunked pagination across pages', async () => {
  const page1 = loadFixture('events-sync-page1.json');
  const page2 = loadFixture('events-sync-page2.json');
  const syncRoute = {
    match: (url, method) => method === 'GET' && url.includes(`/calendar/${CAL}/events/sync`),
    respond: (url) =>
      jsonResponse(new URL(url).searchParams.get('since') === '0' ? page1 : page2),
  };
  await withStack([syncRoute], async ({ client }) => {
    const events = await client.getEventsByCalendar(CAL);
    assert.deepEqual(events.map((e) => e.uuid), ['fixture-event-0001', 'fixture-event-0002']);
    assert.equal(events[0].location_lat, '37.0'); // mixed string/number coordinates stay valid
    assert.equal(events[0].location_lon, 127);
  });
});

test('contract baseline: labels, members, virtual users and comments parse', async () => {
  const routes = ['labels', 'members', 'virtualUsers', 'comments'].map((k) =>
    ENDPOINTS[k].routeFor(loadFixture(ENDPOINTS[k].fixture)));
  await withStack(routes, async ({ client }) => {
    assert.equal((await client.getCalendarLabels(CAL)).length, 2);
    assert.equal((await client.getCalendarMembers(CAL)).length, 2);
    assert.equal((await client.getCalendarVirtualUsers(CAL)).length, 1);
    // Only type 0 (comment) activities that are not deactivated are returned.
    const comments = await client.listEventComments(CAL, EVENT);
    assert.deepEqual(comments.map((c) => c.id), ['fixture-activity-1']);
  });
});

// ---------------------------------------------------------------------------
// Unknown extra fields must not break existing behavior.
// ---------------------------------------------------------------------------

for (const [name, endpoint] of Object.entries(ENDPOINTS)) {
  test(`unknown extra fields do not break ${name}`, async () => {
    const base = loadFixture(endpoint.fixture);
    const extended = withUnknownFields(base);

    const baseResult = await withStack([endpoint.routeFor(base)], ({ client }) => endpoint.call(client));
    const extendedResult = await withStack(
      [endpoint.routeFor(extended)],
      ({ client }) => endpoint.call(client)
    );

    assert.equal(extendedResult.length, baseResult.length);
    // Unknown fields are preserved (passthrough) rather than rejected.
    assert.equal(extendedResult[0].x_future_string, 'new');
  });
}

test('unknown extra fields do not break chunked event pagination', async () => {
  const page1 = withUnknownFields(loadFixture('events-sync-page1.json'));
  const page2 = withUnknownFields(loadFixture('events-sync-page2.json'));
  const syncRoute = {
    match: (url, method) => method === 'GET' && url.includes('/events/sync'),
    respond: (url) =>
      jsonResponse(new URL(url).searchParams.get('since') === '0' ? page1 : page2),
  };
  await withStack([syncRoute], async ({ client }) => {
    assert.equal((await client.getEventsByCalendar(CAL)).length, 2);
  });
});

test('unknown extra fields in the sign-in response do not break authentication', async () => {
  const signin = {
    match: isSignin,
    respond: () =>
      jsonResponse(withUnknownFields(loadFixture('auth-signin.json')), 200, {
        'set-cookie': `_session_id=${FAKE_SESSION}; path=/`,
      }),
  };
  await withStack([route('/calendars', loadFixture('calendars.json'))], async ({ client }) => {
    assert.equal((await client.getCalendars()).length, 1);
  }, { signin });
});

// ---------------------------------------------------------------------------
// Required-field drift (missing or retyped) must be detected, not swallowed.
// ---------------------------------------------------------------------------

const DRIFT_CASES = [
  ['calendars', 'top-level "calendars" missing', (b) => { delete b.calendars; }],
  ['calendars', '"calendars" is not an array', (b) => { b.calendars = { 0: b.calendars[0] }; }],
  ['calendars', 'calendar.id missing', (b) => { delete b.calendars[0].id; }],
  ['calendars', 'calendar.id became a string', (b) => { b.calendars[0].id = '900001'; }],
  ['calendars', 'calendar.name missing', (b) => { delete b.calendars[0].name; }],
  ['calendars', 'calendar.name became a number', (b) => { b.calendars[0].name = 7; }],
  ['calendars', 'calendar_users became an object', (b) => { b.calendars[0].calendar_users = {}; }],
  ['events', 'top-level "events" missing', (b) => { delete b.events; }],
  ['events', '"chunk" missing', (b) => { delete b.chunk; }],
  ['events', '"chunk" became a string', (b) => { b.chunk = 'false'; }],
  ['events', '"since" missing', (b) => { delete b.since; }],
  ['events', 'event.uuid missing', (b) => { delete b.events[0].uuid; }],
  ['events', 'event.start_at became a string', (b) => { b.events[0].start_at = '1700100000000'; }],
  ['events', 'event.end_at missing', (b) => { delete b.events[0].end_at; }],
  ['events', 'event.all_day became a number', (b) => { b.events[0].all_day = 1; }],
  ['events', 'event.title missing', (b) => { delete b.events[0].title; }],
  ['events', 'event.calendar_id became a string', (b) => { b.events[0].calendar_id = '900001'; }],
  ['labels', '"calendar_labels" missing', (b) => { delete b.calendar_labels; }],
  ['labels', 'label.id became a string', (b) => { b.calendar_labels[0].id = '1'; }],
  ['members', '"calendar_users" missing', (b) => { delete b.calendar_users; }],
  ['members', 'user.user_id became a string', (b) => { b.calendar_users[0].user_id = '21'; }],
  ['members', 'user.name missing', (b) => { delete b.calendar_users[0].name; }],
  ['virtualUsers', '"calendar_virtual_users" missing', (b) => { delete b.calendar_virtual_users; }],
  ['virtualUsers', 'virtual user.id missing', (b) => { delete b.calendar_virtual_users[0].id; }],
  ['comments', '"event_activities" missing', (b) => { delete b.event_activities; }],
  ['comments', 'activity.id missing', (b) => { delete b.event_activities[0].id; }],
];

for (const [name, description, mutate] of DRIFT_CASES) {
  test(`schema drift detected on ${name}: ${description}`, async () => {
    const endpoint = ENDPOINTS[name];
    const drifted = mutated(endpoint.fixture, mutate);
    await withStack([endpoint.routeFor(drifted)], async ({ client, auth }) => {
      const error = await rejection(endpoint.call(client));
      assert.ok(error instanceof TimeTreeAPIError, `got ${error?.name}`);
      assert.ok(!(error instanceof AuthenticationError));
      assert.match(error.message, endpoint.failure);
      // A structure change is not an HTTP status, and the session stays valid.
      assert.equal(error.statusCode, undefined);
      assert.equal(auth.isAuthenticated(), true);
    });
  });
}

test('drift in a later page of a chunked sync is detected rather than returning partial data', async () => {
  const page1 = loadFixture('events-sync-page1.json');
  const page2 = mutated('events-sync-page2.json', (b) => { delete b.events[0].start_at; });
  const syncRoute = {
    match: (url, method) => method === 'GET' && url.includes('/events/sync'),
    respond: (url) =>
      jsonResponse(new URL(url).searchParams.get('since') === '0' ? page1 : page2),
  };
  await withStack([syncRoute], async ({ client }) => {
    const error = await rejection(client.getEventsByCalendar(CAL));
    assert.ok(error instanceof TimeTreeAPIError);
    assert.match(error.message, /Failed to sync events/);
  });
});

test('an HTML page returned instead of JSON is reported as a structure change', async () => {
  const htmlRoute = {
    match: (url, method) => method === 'GET' && new URL(url).pathname.endsWith('/calendars'),
    respond: () => htmlResponse('<html><body>Please sign in</body></html>'),
  };
  await withStack([htmlRoute], async ({ client }) => {
    const error = await rejection(client.getCalendars());
    assert.ok(error instanceof TimeTreeAPIError);
    assert.ok(!(error instanceof AuthenticationError));
    assert.match(error.message, /Failed to fetch calendars/);
  });
});

// ---------------------------------------------------------------------------
// Authentication failure vs. API structure change.
// ---------------------------------------------------------------------------

test('sign-in 401 is an AuthenticationError carrying status 401', async () => {
  const signin = { match: isSignin, respond: () => jsonResponse({ error: 'x' }, 401) };
  await withStack([], async ({ client }) => {
    const error = await rejection(client.getCalendars());
    assert.ok(error instanceof AuthenticationError);
    assert.equal(error.statusCode, 401);
    assert.equal(error.message, 'Invalid email or password');
  }, { signin });
});

test('sign-in 403 is an AuthenticationError carrying status 403', async () => {
  const signin = { match: isSignin, respond: () => jsonResponse({}, 403) };
  await withStack([], async ({ client }) => {
    const error = await rejection(client.getCalendars());
    assert.ok(error instanceof AuthenticationError);
    assert.equal(error.statusCode, 403);
  }, { signin });
});

test('sign-in success without a session cookie is an AuthenticationError without a status', async () => {
  const signin = { match: isSignin, respond: () => jsonResponse(loadFixture('auth-signin.json')) };
  await withStack([], async ({ client, auth }) => {
    const error = await rejection(client.getCalendars());
    assert.ok(error instanceof AuthenticationError);
    assert.equal(error.statusCode, undefined);
    assert.match(error.message, /No session cookie/);
    assert.equal(auth.isAuthenticated(), false);
  }, { signin });
});

test('credential rejection and structure change surface as different error types', async () => {
  const rejected = await withStack([], ({ client }) => rejection(client.getCalendars()), {
    signin: { match: isSignin, respond: () => jsonResponse({}, 401) },
  });
  const drifted = await withStack(
    [route('/calendars', mutated('calendars.json', (b) => { delete b.calendars; }))],
    ({ client }) => rejection(client.getCalendars())
  );

  assert.ok(rejected instanceof AuthenticationError);
  assert.ok(drifted instanceof TimeTreeAPIError);
  assert.ok(!(drifted instanceof AuthenticationError));
  assert.notEqual(rejected.name, drifted.name);
});

test('missing CSRF meta tag keeps reads working and fails writes with an AuthenticationError', async () => {
  await withStack([route('/calendars', loadFixture('calendars.json'))], async ({ client, auth }) => {
    assert.equal((await client.getCalendars()).length, 1);
    assert.equal(auth.isAuthenticated(), true);
    assert.throws(() => auth.getCsrfToken(), AuthenticationError);
  }, { home: homePage('<html><head><title>redesigned</title></head></html>') });
});

test('an unreachable CSRF page does not block read-only authentication', async () => {
  const home = { match: isHome, respond: () => htmlResponse('down', 503) };
  await withStack([route('/calendars', loadFixture('calendars.json'))], async ({ client }) => {
    assert.equal((await client.getCalendars()).length, 1);
  }, { home });
});

test('an HTTP 401 on a data call is distinguishable from a schema change by message', async () => {
  const unauthorized = route('/calendars', { error: 'unauthorized' }, 401);
  await withStack([unauthorized], async ({ client }) => {
    const error = await rejection(client.getCalendars());
    assert.ok(error instanceof TimeTreeAPIError);
    assert.match(error.message, /HTTP 401/);
  });
});

// Defect found by this suite (production code intentionally untouched):
// getCalendars/syncEvents wrap every failure in TimeTreeAPIError without the
// HTTP status, so callers cannot tell an expired session (401) from a schema
// change except by parsing the message, and an expired session is never
// re-authenticated because ensureAuthenticated only checks local state.
test.todo('data-call 401 propagates statusCode (or an AuthenticationError) so expiry is distinguishable from drift');
test.todo('data-call 401 triggers re-authentication once instead of surfacing as a generic API error');

// ---------------------------------------------------------------------------
// Sensitive data must not appear in fixtures, errors, or logs.
// ---------------------------------------------------------------------------

test('fixtures contain only synthetic data', () => {
  const files = readdirSync(FIXTURE_DIR);
  assert.ok(files.length >= 9);
  for (const file of files) {
    const text = readFileSync(join(FIXTURE_DIR, file), 'utf8');
    const emails = text.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi) ?? [];
    assert.deepEqual(emails, [], `${file} contains an email address`);
    assert.doesNotMatch(text, /_session_id=/i, `${file} contains a session cookie`);
    assert.doesNotMatch(text, /bearer\s+\S+/i, `${file} contains a bearer token`);
    // Long opaque strings look like real tokens; fixture ids are short and readable.
    assert.doesNotMatch(text, /["'=][A-Za-z0-9+/_-]{40,}["';]/, `${file} contains a token-like string`);
  }
});

test('fixture display names are all clearly fake', () => {
  const walk = (value, visit) => {
    if (Array.isArray(value)) value.forEach((v) => walk(v, visit));
    else if (value && typeof value === 'object') {
      for (const [k, v] of Object.entries(value)) {
        if (typeof v === 'string') visit(k, v);
        else walk(v, visit);
      }
    }
  };
  for (const file of readdirSync(FIXTURE_DIR).filter((f) => f.endsWith('.json'))) {
    walk(loadFixture(file), (key, value) => {
      if (key === 'name' || key === 'title') {
        assert.match(value, /^Fixture /, `${file}: ${key}="${value}" is not marked as fake`);
      }
    });
  }
});

const SENTINELS = [FAKE_EMAIL, FAKE_PASSWORD, FAKE_SESSION, FAKE_CSRF];
const PRIVATE_CONTENT = ['Fixture Event One', 'Fixture Event Two', 'fixture note', 'fixture comment', 'Fixture Owner', 'Fixture Calendar Alpha'];

function assertClean(text, label) {
  for (const secret of [...SENTINELS, ...PRIVATE_CONTENT]) {
    assert.ok(!text.includes(secret), `${label} leaked "${secret}"`);
  }
}

test('logs from a full successful read flow never contain credentials or calendar content', async () => {
  const routes = [
    route('/calendars', loadFixture('calendars.json')),
    ...['labels', 'members', 'virtualUsers', 'comments'].map((k) =>
      ENDPOINTS[k].routeFor(loadFixture(ENDPOINTS[k].fixture))),
    route(`/calendar/${CAL}/events/sync`, loadFixture('events-sync-page2.json')),
  ];
  await withStack(routes, async ({ client, logs }) => {
    await client.getCalendars();
    await client.getEventsByCalendar(CAL);
    await client.getCalendarLabels(CAL);
    await client.getCalendarMembers(CAL);
    await client.getCalendarVirtualUsers(CAL);
    await client.listEventComments(CAL, EVENT);
    assert.ok(logs.lines.length > 0, 'expected the flow to emit logs');
    assertClean(logs.lines.join('\n'), 'success logs');
  });
});

test('logs and errors from failed sign-in and schema drift never contain secrets', async () => {
  const failingBody = { email: FAKE_EMAIL, password: FAKE_PASSWORD, detail: `bad ${FAKE_EMAIL}` };
  const rejected = await withStack([], async ({ client, logs }) => {
    const error = await rejection(client.getCalendars());
    assertClean(logs.lines.join('\n'), 'sign-in failure logs');
    return error;
  }, { signin: { match: isSignin, respond: () => jsonResponse(failingBody, 401) } });
  assertClean(`${rejected.name} ${rejected.message}`, 'sign-in failure error');

  const driftBody = mutated('events-sync-page1.json', (b) => { b.events[0].start_at = 'oops'; });
  await withStack([ENDPOINTS.events.routeFor(driftBody)], async ({ client, logs }) => {
    const error = await rejection(client.getEventsByCalendar(CAL));
    assertClean(logs.lines.join('\n'), 'drift logs');
    assertClean(error.message, 'drift error');
  });
});

test('logs from an HTTP error whose body echoes private data stay masked', async () => {
  const echo = route(
    '/calendars',
    { error: 'denied', title: 'Fixture Event One', email: FAKE_EMAIL, note: 'fixture note' },
    500
  );
  await withStack([echo], async ({ client, logs }) => {
    await rejection(client.getCalendars());
    assertClean(logs.lines.join('\n'), 'http error logs');
  });
});

test('the contract suite never reaches the real network', async () => {
  // installFetch throws on any unrouted request; assert that behavior explicitly.
  const net = installFetch([]);
  try {
    await assert.rejects(() => fetch('https://timetreeapp.com/api/v1/calendars'), /unexpected network call/);
  } finally {
    net.restore();
  }
});
