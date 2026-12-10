import test from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { registerTools, isReadOnlyMode } from '../.test-dist/tools/index.js';
import { createCreateEventTool, createUpdateEventTool } from '../.test-dist/tools/event-crud-tools.js';
import { resolveTimezone, getSystemTimezone } from '../.test-dist/utils/timezone.js';

const WRITE_TOOLS = [
  'add_event_comment', 'create_event', 'create_memo', 'delete_event', 'delete_event_comment',
  'delete_memo', 'update_calendar_labels', 'update_event', 'update_event_comment', 'update_memo',
];
const DELETE_TOOLS = ['delete_event', 'delete_event_comment', 'delete_memo'];

function makeEvent(data = {}) {
  return {
    id: 'e', uuid: 'e', calendar_id: 1, title: 't', all_day: false,
    start_at: Date.UTC(2026, 0, 1, 0, 0, 0), end_at: Date.UTC(2026, 0, 1, 1, 0, 0),
    start_timezone: data.start_timezone ?? 'UTC', end_timezone: data.end_timezone ?? 'UTC',
    category: 1, label_id: 1, alerts: [], recurrences: [], attendees: [], attachment: null,
    created_at: 1, updated_at: 2, ...data,
  };
}

async function withEnv(vars, fn) {
  const saved = {};
  for (const key of Object.keys(vars)) {
    saved[key] = process.env[key];
    if (vars[key] === undefined) delete process.env[key]; else process.env[key] = vars[key];
  }
  try { return await fn(); } finally {
    for (const key of Object.keys(saved)) {
      if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key];
    }
  }
}

test('annotations match tool kind', () => {
  const tools = registerTools({}, { readOnly: false });
  assert.equal(tools.length, 18);
  for (const tool of tools) {
    const a = tool.annotations;
    assert.ok(a, `${tool.name} has annotations`);
    if (WRITE_TOOLS.includes(tool.name)) {
      assert.equal(a.readOnlyHint, false, tool.name);
      assert.equal(a.destructiveHint, DELETE_TOOLS.includes(tool.name) || tool.name.startsWith('update_'), tool.name);
    } else {
      assert.equal(a.readOnlyHint, true, tool.name);
      assert.equal(a.destructiveHint, undefined, tool.name);
    }
  }
});

test('read-only mode drops write and delete tools but keeps reads', () => {
  const names = registerTools({}, { readOnly: true }).map((t) => t.name);
  assert.equal(names.length, 8);
  for (const name of WRITE_TOOLS) assert.ok(!names.includes(name), name);
  assert.ok(names.includes('get_events') && names.includes('list_calendars'));
});

test('TIMETREE_READ_ONLY env drives the default and is off by default', async () => {
  await withEnv({ TIMETREE_READ_ONLY: undefined }, () => {
    assert.equal(isReadOnlyMode(), false);
    assert.equal(registerTools({}).length, 18);
  });
  await withEnv({ TIMETREE_READ_ONLY: 'true' }, () => {
    assert.equal(isReadOnlyMode(), true);
    assert.equal(registerTools({}).length, 8);
  });
  await withEnv({ TIMETREE_READ_ONLY: 'false' }, () => assert.equal(isReadOnlyMode(), false));
});

test('create_event timezone: explicit, env default, system fallback, invalid', async () => {
  let captured;
  const tool = createCreateEventTool({
    createEvent: async (_id, data) => { captured = data; return makeEvent(data); },
  });
  const base = { calendar_id: 1, title: 'x', start_at: Date.UTC(2026, 0, 1), end_at: Date.UTC(2026, 0, 1, 1) };

  await withEnv({ TIMETREE_DEFAULT_TIMEZONE: undefined }, async () => {
    const res = JSON.parse((await tool.handler(base)).content[0].text);
    assert.equal(captured.start_timezone, getSystemTimezone());
    assert.equal(res.timezone_applied.start.source, 'system');
  });

  await withEnv({ TIMETREE_DEFAULT_TIMEZONE: 'Asia/Seoul' }, async () => {
    const res = JSON.parse((await tool.handler(base)).content[0].text);
    assert.equal(captured.start_timezone, 'Asia/Seoul');
    assert.equal(captured.end_timezone, 'Asia/Seoul');
    assert.equal(res.timezone_applied.start.source, 'env');
    assert.equal(res.event.start_local, '2026-01-01T09:00:00');

    await tool.handler({ ...base, start_timezone: 'America/New_York' });
    assert.equal(captured.start_timezone, 'America/New_York');
    assert.equal(captured.end_timezone, 'Asia/Seoul');
  });

  await withEnv({ TIMETREE_DEFAULT_TIMEZONE: undefined }, async () => {
    captured = undefined;
    const res = await tool.handler({ ...base, start_timezone: 'Mars/Olympus' });
    assert.equal(res.isError, true);
    assert.equal(JSON.parse(res.content[0].text).error, 'Invalid timezone');
    assert.equal(captured, undefined);
  });

  await withEnv({ TIMETREE_DEFAULT_TIMEZONE: 'Not/AZone' }, async () => {
    const res = await tool.handler(base);
    assert.equal(res.isError, true);
    assert.match(JSON.parse(res.content[0].text).message, /env/);
  });
});

test('update_event leaves omitted timezones unchanged and rejects invalid ones', async () => {
  let captured;
  const tool = createUpdateEventTool({
    updateEvent: async (_c, _u, data) => { captured = data; return makeEvent(data); },
  });
  await tool.handler({ calendar_id: 1, event_uuid: 'e', start_at: 5 });
  assert.equal(captured.start_timezone, undefined);
  await tool.handler({ calendar_id: 1, event_uuid: 'e', start_timezone: 'Asia/Seoul' });
  assert.equal(captured.start_timezone, 'Asia/Seoul');
  captured = undefined;
  const res = await tool.handler({ calendar_id: 1, event_uuid: 'e', end_timezone: 'bogus' });
  assert.equal(res.isError, true);
  assert.equal(captured, undefined);
});

test('resolveTimezone reports the source', () => {
  assert.deepEqual(resolveTimezone('Asia/Seoul', {}), { timezone: 'Asia/Seoul', source: 'argument' });
  assert.equal(resolveTimezone(undefined, { TIMETREE_DEFAULT_TIMEZONE: 'Europe/Paris' }).source, 'env');
  assert.equal(resolveTimezone(undefined, {}).source, 'system');
});

async function connect(env) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ['dist/index.js'],
    env: { ...process.env, TIMETREE_EMAIL: 'test@example.com', TIMETREE_PASSWORD: 'test-password', ...env },
    stderr: 'ignore',
  });
  const client = new Client({ name: 'test', version: '0.0.0' });
  await client.connect(transport);
  return client;
}

test('server in read-only mode lists only reads with annotations and rejects writes', async () => {
  const client = await connect({ TIMETREE_READ_ONLY: '1' });
  try {
    const { tools } = await client.listTools();
    assert.equal(tools.length, 8);
    assert.ok(tools.every((t) => t.annotations?.readOnlyHint === true));
    const res = await client.callTool({ name: 'delete_event', arguments: { calendar_id: 1, event_uuid: 'x' } });
    assert.equal(res.isError, true);
    assert.match(res.content[0].text, /TIMETREE_READ_ONLY/);
  } finally {
    await client.close();
  }
});

test('server default mode lists all tools with annotations', async () => {
  const client = await connect({ TIMETREE_READ_ONLY: '' });
  try {
    const { tools } = await client.listTools();
    assert.equal(tools.length, 18);
    const del = tools.find((t) => t.name === 'delete_event');
    assert.equal(del.annotations.destructiveHint, true);
  } finally {
    await client.close();
  }
});

test('create_event keeps UTC for all-day events when the timezone is omitted', async () => {
  let captured;
  const tool = createCreateEventTool({
    createEvent: async (_id, data) => { captured = data; return makeEvent(data); },
  });
  const base = {
    calendar_id: 1, title: 'x', all_day: true,
    start_at: Date.UTC(2026, 0, 1), end_at: Date.UTC(2026, 0, 1),
  };

  await withEnv({ TIMETREE_DEFAULT_TIMEZONE: 'Asia/Seoul' }, async () => {
    const res = JSON.parse((await tool.handler(base)).content[0].text);
    assert.equal(captured.start_timezone, 'UTC');
    assert.equal(captured.end_timezone, 'UTC');
    assert.equal(res.timezone_applied.start.source, 'all_day');

    await tool.handler({ ...base, start_timezone: 'Asia/Seoul', end_timezone: 'Asia/Seoul' });
    assert.equal(captured.start_timezone, 'Asia/Seoul');
  });
});
