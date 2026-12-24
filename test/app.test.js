'use strict';

// Offline checks of the app's files: node --test. No Make account, no network, no key.
// What these cannot show (Make's own runtime) is listed in the README under "Only inside Make".

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { template, expressions, pathsIn, buildRequest, resolveMap } = require('./iml');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const json = (rel) => JSON.parse(read(rel));
const fixture = (name) => json(`test/fixtures/${name}.json`);
const pkg = json('package.json');

const app = json('makecomapp.json');
const base = json('general/base.iml.json');
const modules = app.components.module;
const rpcs = app.components.rpc;
const connections = app.components.connection;

const componentFiles = [];
for (const kind of Object.values(app.components)) for (const c of Object.values(kind)) componentFiles.push(...Object.values(c.codeFiles));
const appFiles = [...componentFiles, 'makecomapp.json', ...Object.values(app.generalCodeFiles).filter((f) => f.endsWith('.json'))];

const code = (name, which) => json(modules[name].codeFiles[which]);
const params = (name) => [...(modules[name].codeFiles.staticParams ? code(name, 'staticParams') : []), ...(modules[name].codeFiles.mappableParams ? code(name, 'mappableParams') : [])];
const walkParams = (list, fn) => list.forEach((p) => { fn(p); if (p.spec) walkParams([].concat(p.spec), fn); });
const MONITOR_ID = '0194f2c0-1111-7222-8333-444455556666';

// ---------------------------------------------------------------- the files

test('every file the app lists exists and parses; no file is left out of makecomapp.json', () => {
  for (const f of appFiles) json(f);
  const listed = new Set(Object.values(app.components).flatMap((k) => Object.values(k).flatMap((c) => Object.values(c.codeFiles))).map((f) => f.replace(/\\/g, '/')));
  const onDisk = [];
  for (const dir of ['modules', 'rpcs', 'connections']) {
    for (const entry of fs.readdirSync(path.join(ROOT, dir), { recursive: true })) {
      if (entry.endsWith('.json')) onDisk.push(`${dir}/${entry.replace(/\\/g, '/')}`);
    }
  }
  assert.deepEqual(onDisk.filter((f) => !listed.has(f)), []);
});

test('the app has the modules the plan names: 2 triggers, 6 actions, the universal call', () => {
  const byType = (t) => Object.entries(modules).filter(([, m]) => m.moduleType === t).map(([n]) => n).sort();
  assert.deepEqual(byType('trigger'), ['watchNewIncidents', 'watchResolvedIncidents']);
  assert.deepEqual(byType('action'), ['createMonitor', 'endMaintenanceWindow', 'getMonitor', 'openMaintenanceWindow', 'pauseMonitor', 'resumeMonitor']);
  assert.deepEqual(byType('universal'), ['makeApiCall']);
});

test("internal names follow Make's rule: 3 to 48 letters and digits, starting with a letter", () => {
  const names = [...Object.keys(modules), ...Object.keys(rpcs), ...Object.keys(connections)];
  for (const n of names) assert.match(n, /^[A-Za-z][A-Za-z0-9]{2,47}$/, n);
  for (const n of Object.keys(modules)) {
    // module file names carry the component name, as "component.code.extension"
    for (const f of Object.values(modules[n].codeFiles)) assert.ok(path.basename(f).startsWith(`${n}.`), f);
  }
});

test('every module, RPC and field has a label and a help text', () => {
  for (const [name, m] of Object.entries(modules)) {
    assert.ok(m.label && m.description, `${name} label/description`);
    for (const p of params(name)) walkParams([p], (q) => { assert.ok(q.label, `${name}.${q.name} label`); assert.ok(q.help, `${name}.${q.name} help`); });
    for (const f of code(name, 'interface')) { assert.ok(f.label, `${name} output ${f.name} label`); assert.ok(f.help, `${name} output ${f.name} help`); }
  }
  for (const [name, r] of Object.entries(rpcs)) {
    assert.ok(r.label, name);
    for (const p of json(r.codeFiles.params)) { assert.ok(p.label && p.help, `${name}.${p.name}`); }
  }
  for (const p of json(connections.apiKey.codeFiles.params)) assert.ok(p.label && p.help, `connection.${p.name}`);
});

test('every trigger and RPC has a limit parameter (1 to 100); every trigger defines type, order and id', () => {
  const limits = [...['watchNewIncidents', 'watchResolvedIncidents'].map((n) => [n, params(n)]), ...Object.entries(rpcs).map(([n, r]) => [n, json(r.codeFiles.params)])];
  for (const [n, list] of limits) {
    const limit = list.find((p) => p.name === 'limit');
    assert.ok(limit, `${n} has a limit`);
    assert.deepEqual([limit.validate.min, limit.validate.max], [1, 100], n);
  }
  for (const n of ['watchNewIncidents', 'watchResolvedIncidents']) {
    const t = code(n, 'communication').response.trigger;
    assert.ok(['id', 'date'].includes(t.type), n);
    assert.ok(['asc', 'desc', 'unordered'].includes(t.order), n);
    assert.ok(t.id, `${n} defines the item id`);
    assert.equal(t.type === 'date' ? Boolean(t.date) : true, true, n);
  }
});

test('the API key never appears in a URL, a query, a log setting that is not sanitized, or any file', () => {
  // only the base header and Make an API Call's own copy of it read it (Make drops the base's headers when a module sets
  // its own, so that module has to carry the key itself: #335)
  const readers = [];
  for (const f of appFiles) if (read(f).includes('connection.apiKey')) readers.push(f);
  assert.deepEqual(readers.sort(), ['general/base.iml.json', 'modules/makeApiCall/makeApiCall.communication.iml.json']);
  // the connection's own test call reads it as a parameter, in one file only
  const paramReaders = appFiles.filter((f) => read(f).includes('parameters.apiKey'));
  assert.deepEqual(paramReaders, ['connections/apiKey/apiKey.communication.iml.json']);
  assert.equal(base.headers.Authorization, 'Bearer {{connection.apiKey}}');
  assert.ok(base.log.sanitize.includes('request.headers.authorization'));
  // no module or RPC puts it in a URL or query, or turns its own logging back on
  for (const f of componentFiles) {
    const c = json(f);
    if (Array.isArray(c)) continue;
    assert.ok(!JSON.stringify([c.url, c.qs]).includes('apiKey'), f);
    if (c.log) assert.ok(c.log.sanitize && c.log.sanitize.some((s) => /authorization/i.test(s)), `${f} log must stay sanitized`);
  }
  // the connection's own password parameter is typed password
  assert.equal(json(connections.apiKey.codeFiles.params).find((p) => p.name === 'apiKey').type, 'password');
});

test('no secret is hard-coded in any file of the repo (a grep)', () => {
  const all = fs.readdirSync(ROOT, { recursive: true }).map((f) => f.replace(/\\/g, '/')).filter((f) => !f.startsWith('.git/') && !f.startsWith('node_modules/') && fs.statSync(path.join(ROOT, f)).isFile());
  const patterns = [/Bearer [A-Za-z0-9_\-.]{16,}/, /\b(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]{8,}/, /\b[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\b.*(?:token|secret)/i, /"(?:apikey|api_key|token|secret|password)"\s*:\s*"[A-Za-z0-9_\-]{16,}"/i];
  for (const f of all) {
    if (/\.(png|svg|ico)$/.test(f)) continue;
    const text = read(f);
    for (const re of patterns) assert.ok(!re.test(text), `${f} matches ${re}`);
  }
  assert.ok(fs.readFileSync(path.join(ROOT, '.gitignore'), 'utf8').includes('.secrets/'));
});

test("the connection test is self-contained: Make does not apply the base to it (assumption, README)", () => {
  const c = json(connections.apiKey.codeFiles.communication);
  assert.match(c.url, /^https:\/\/be\.12hpy\.com\/v1\/organizations$/);
  assert.equal(c.headers.Authorization, 'Bearer {{parameters.apiKey}}');
  assert.equal(c.headers['User-Agent'], base.headers['User-Agent']);
  assert.ok(c.log.sanitize.includes('request.headers.authorization'));
  // the request it builds
  const r = buildRequest({ headers: {} }, c, { parameters: { apiKey: 'test-key' } });
  assert.equal(r.headers.Authorization, 'Bearer test-key');
  // a 401 reads as a reconnect, other errors carry the API's sentence, and neither holds the key
  const e401 = { type: template(c.response.error.type, { statusCode: 401 }), message: template(c.response.error.message, { statusCode: 401, body: fixture('error_401'), parameters: { apiKey: 'test-key' } }) };
  assert.equal(e401.type, 'ConnectionError');
  assert.match(e401.message, /^\[401\] 12happy refused the API key\. Create a new key/);
  assert.ok(!e401.message.includes('test-key'));
  assert.equal(template(c.response.error.message, { statusCode: 500, body: fixture('error_500') }), '[500] Something went wrong on our side.');
});

test('the User-Agent carries the package version: 12happy counts first monitors by the 12happy-make/ prefix', () => {
  assert.equal(base.headers['User-Agent'], `12happy-make/${pkg.version}`);
  assert.equal(base.baseUrl, 'https://be.12hpy.com/v1');
  assert.ok(!/herokuapp|amazonaws/.test(base.baseUrl), "Make's review refuses Heroku and AWS domains");
});

test('every expression in the app is one test/iml.js models (no hidden logic)', () => {
  for (const f of appFiles) {
    const text = json(f);
    for (const e of expressions(text)) {
      // evaluating with an empty scope throws on an unknown function or a syntax error
      assert.doesNotThrow(() => template(`{{${e}}}`, {}), `${f}: {{${e}}}`);
    }
  }
});

// ---------------------------------------------------------------- the API mapping

const comm = (n) => code(n, 'communication');
const P = (n, extra = {}) => ({ parameters: extra, connection: { apiKey: 'test-key' } });
const req = (n, parameters) => buildRequest(base, comm(n), P(n, parameters));

const TRIGGERS = { watchNewIncidents: 'incident.opened', watchResolvedIncidents: 'incident.closed' };
const NOW = new Date('2026-12-05T11:00:00+00:00');

test('the triggers read one account\'s event feed, one event type each, from the last event Make kept (since = data.lastId)', () => {
  for (const [n, type] of Object.entries(TRIGGERS)) {
    // The first run has no last id: since is left out and occurred_after is 24 hours back (UTC, no offset: the API reads it as UTC).
    const first = buildRequest(base, comm(n), { parameters: { limit: 10 }, connection: { apiKey: 'k' }, data: {}, now: NOW });
    assert.equal(first.method, 'GET');
    assert.equal(first.path, '/organizations/me/events', `${n}: the key's own account unless an organization is picked`);
    assert.deepEqual(first.qs, { event_type: type, occurred_after: '2026-12-04T11:00:00', limit: 1000 }, n);
    // Later runs: since the last id, and no time filter.
    const next = buildRequest(base, comm(n), { parameters: { limit: 10, monitor: MONITOR_ID }, connection: { apiKey: 'k' }, data: { lastId: 4821 }, now: NOW });
    assert.deepEqual(next.qs, { event_type: type, since: 4821, limit: 1000, monitor_id: MONITOR_ID }, n);
    // A client workspace is named in the path.
    const client = buildRequest(base, comm(n), { parameters: { limit: 10, organization: 'client-1' }, connection: { apiKey: 'k' }, data: { lastId: 4821 }, now: NOW });
    assert.equal(client.path, '/organizations/client-1/events', n);
  }
});

test('the triggers are type id, ascending, by the event id; Make is told the page cursor and when there is more', () => {
  for (const n of Object.keys(TRIGGERS)) {
    assert.deepEqual(comm(n).response.trigger, { type: 'id', order: 'asc', id: '{{item.id}}' }, n);
    const next = comm(n).response.pagination.next;
    assert.equal(next.condition, '{{body.meta.has_more}}');
    assert.deepEqual(next.qs, { since: '{{body.meta.next_cursor}}' });
    assert.equal(comm(n).response.iterate.container, '{{body.data}}');
    assert.equal(comm(n).response.limit, '{{parameters.limit}}');
  }
});

test('the triggers have an Organization field again, empty by default, listing the key\'s organizations', () => {
  for (const n of Object.keys(TRIGGERS)) {
    const o = params(n).find((p) => p.name === 'organization');
    assert.ok(o, n);
    assert.equal(o.required, false);
    assert.equal(o.options, 'rpc://listOrganizations');
    assert.match(o.help, /client/i);
  }
});

/** The first run only: with no last id the module asks for the last 24 hours by time (occurred_after), so a new scenario neither replays the whole history nor misses what happened since it was set up; there is no condition left to filter by in Make. */
test('first run: the API is asked for the last 24 hours; later runs: everything after the last id, with no time filter, and no iterate condition', () => {
  for (const n of Object.keys(TRIGGERS)) {
    assert.equal(comm(n).response.iterate.condition, undefined, n);
    const first = buildRequest(base, comm(n), { parameters: { limit: 10 }, connection: { apiKey: 'k' }, data: {}, now: NOW });
    assert.equal(first.qs.occurred_after, '2026-12-04T11:00:00');
    assert.equal(first.qs.since, undefined);
    const later = buildRequest(base, comm(n), { parameters: { limit: 10 }, connection: { apiKey: 'k' }, data: { lastId: 1 }, now: NOW });
    assert.equal(later.qs.occurred_after, undefined);
  }
});

/** Plays the 12happy feed and Make's trigger loop: request, pages, and the last id kept. The feed filters like the API: since (exclusive), occurred_after, event_type. */
function makeRun(events, state, { limit = 10, pageSize = 1000, now = NOW, n = 'watchNewIncidents' } = {}) {
  const c = comm(n);
  const out = [];
  let since;
  for (let guard = 0; guard < 500; guard++) {
    const r = buildRequest(base, c, { parameters: { limit }, connection: { apiKey: 'k' }, data: { lastId: state.lastId }, now });
    assert.equal(r.qs.event_type, TRIGGERS[n]);
    const from = Number(String(since ?? r.qs.since ?? 0).replace(/^evt_/, ''));
    const after = r.qs.occurred_after ? Date.parse(`${r.qs.occurred_after}Z`) : null;
    const rows = events.filter((e) => e.id > from && e.event === TRIGGERS[n] && (after === null || Date.parse(e.occurred_at) > after)).sort((a, b) => a.id - b.id);
    const page = rows.slice(0, Math.min(r.qs.limit, pageSize));
    const body = { data: page, meta: { next_cursor: page.length ? page[page.length - 1].cursor : `evt_${String(from).padStart(19, '0')}`, has_more: rows.length > page.length } };
    out.push(...body.data);
    if (!template(c.response.pagination.next.condition, { body })) break;
    since = template(c.response.pagination.next.qs.since, { body });
  }
  const returned = out.slice(0, limit);
  // Make keeps the id of the last item it returned (type id, asc).
  if (returned.length) state.lastId = returned[returned.length - 1].id;
  return returned;
}
const ev = (id, event = 'incident.opened', occurred = '2026-12-05T10:50:00+00:00') => ({ id, cursor: `evt_${String(id).padStart(19, '0')}`, event, occurred_at: occurred, incident_id: `i${id}`, monitor_id: 'm', data: { severity: 'down', confirming_regions: [] } });

test('simulated runs: each event once, in order; a backdated incident recorded later still comes, once', () => {
  const events = [ev(1, 'incident.opened', '2026-12-05T10:40:00+00:00'), ev(2, 'incident.closed'), ev(3, 'incident.opened', '2026-12-05T10:45:00+00:00')];
  const state = {};
  assert.deepEqual(makeRun(events, state).map((e) => e.id), [1, 3], 'first run: the recent ones');
  assert.deepEqual(makeRun(events, state), [], 'nothing new');

  // Recorded after that run, but dated before the last event it saw (the engine backdates to when trouble began).
  events.push(ev(9, 'incident.opened', '2026-12-05T09:00:00+00:00'));
  assert.deepEqual(makeRun(events, state).map((e) => e.id), [9]);
  assert.deepEqual(makeRun(events, state), [], 'and not again');

  // The resolved trigger is its own module with its own last id.
  const sr = {};
  assert.deepEqual(makeRun(events, sr, { n: 'watchResolvedIncidents' }).map((e) => e.id), [2]);
  events.push(ev(10, 'incident.closed', '2026-12-05T08:00:00+00:00'));
  assert.deepEqual(makeRun(events, sr, { n: 'watchResolvedIncidents' }).map((e) => e.id), [10]);
  assert.deepEqual(makeRun(events, sr, { n: 'watchResolvedIncidents' }), []);
});

test('simulated runs: more than the limit waits for the next run; more than a page is followed; a first run on a long feed asks only for the last 24 hours', () => {
  const events = Array.from({ length: 25 }, (_, i) => ev(i + 1, 'incident.opened', '2026-12-05T10:55:00+00:00'));
  const state = { lastId: 0 };
  assert.deepEqual(makeRun(events, state, { limit: 10 }).map((e) => e.id), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  assert.deepEqual(makeRun(events, state, { limit: 10, pageSize: 7 }).map((e) => e.id), [11, 12, 13, 14, 15, 16, 17, 18, 19, 20]);
  assert.deepEqual(makeRun(events, state, { limit: 10 }).map((e) => e.id), [21, 22, 23, 24, 25]);

  // The API does the time filtering now: a long, old feed costs one request, not a walk through 3000 events.
  const long = [...Array.from({ length: 3000 }, (_, i) => ev(i + 1, 'incident.opened', '2026-11-01T00:00:00+00:00')), ev(3001)];
  assert.deepEqual(makeRun(long, {}, { pageSize: 500 }).map((e) => e.id), [3001]);
});

const OUTPUTS = {
  watchNewIncidents: () => ({ item: fixture('events').data[0] }),
  watchResolvedIncidents: () => ({ item: fixture('events').data[1] }),
  createMonitor: () => ({ body: fixture('monitor') }),
  getMonitor: () => ({ body: fixture('monitor') }),
  pauseMonitor: () => ({ body: fixture('monitor_paused') }),
  resumeMonitor: () => ({ body: fixture('monitor') }),
  openMaintenanceWindow: () => ({ body: fixture('maintenance_window') }),
  endMaintenanceWindow: () => ({ body: fixture('maintenance_window_ended') }),
};

test('each module output is mapped from the recorded API shape: a mapped field missing from the fixture fails', () => {
  for (const [n, scopeOf] of Object.entries(OUTPUTS)) {
    const scope = scopeOf();
    const output = comm(n).response.output;
    for (const [key, mapping] of Object.entries(output)) {
      for (const e of expressions(mapping)) {
        for (const p of pathsIn(e)) {
          const v = template(`{{${p}}}`, scope);
          // closed_at of an open incident, and cause fields that can be null, are the only nulls allowed
          const nullable = ['closed_at'].includes(key) && scope.item && scope.item.status === 'open';
          assert.ok(v !== undefined, `${n}.${key}: ${p} does not exist in the fixture`);
          assert.ok(v !== null || nullable, `${n}.${key}: ${p} is null in the fixture`);
        }
      }
    }
    const mapped = resolveMap(output, scope);
    // the declared output interface and the mapping name the same fields
    assert.deepEqual(Object.keys(output).sort(), code(n, 'interface').map((f) => f.name).sort(), n);
    // the sample a user sees has the same fields too
    assert.deepEqual(Object.keys(code(n, 'samples')).sort(), Object.keys(output).sort(), `${n} sample`);
    assert.ok(Object.keys(mapped).length >= Object.keys(output).length - 1, n);
  }
});

test('an event item: flat, the ids, the severity and cause, locations joined, a link tagged utm_source=make', () => {
  const opened = resolveMap(comm('watchNewIncidents').response.output, OUTPUTS.watchNewIncidents());
  assert.equal(opened.event_id, 4821);
  assert.equal(opened.event, 'incident.opened');
  assert.equal(opened.incident_id, '0194f3a2-7c1e-7b52-9d3e-1f2a3b4c5d6e');
  assert.equal(opened.status, 'open');
  assert.equal(opened.locations, 'ams, iad');
  assert.equal(opened.console_url, 'https://app.12hpy.com/incidents/0194f3a2-7c1e-7b52-9d3e-1f2a3b4c5d6e?utm_source=make&utm_medium=listing');
  const closed = resolveMap(comm('watchResolvedIncidents').response.output, OUTPUTS.watchResolvedIncidents());
  assert.equal(closed.status, 'closed');
  assert.equal(closed.occurred_at, '2026-12-05T10:06:40+00:00');
});

test('the monitor and the incident come from the event: name, address, type, opened and closed; null or empty where the event has none; duration is not offered', () => {
  const out = comm('watchNewIncidents').response.output;
  assert.equal(out.monitor_name, '{{item.monitor.name}}');
  assert.equal(out.monitor_target, '{{item.monitor.target}}');
  assert.equal(out.monitor_type, '{{item.monitor.check_type}}');
  assert.equal(out.opened_at, '{{item.incident.opened_at}}');
  assert.equal(out.closed_at, '{{item.incident.closed_at}}');
  for (const n of Object.keys(TRIGGERS)) {
    const names = code(n, 'interface').map((f) => f.name);
    for (const field of ['organization_id', 'monitor_name', 'monitor_target', 'monitor_type', 'opened_at', 'closed_at']) assert.ok(names.includes(field), `${n}: ${field}`);
    assert.ok(!names.includes('duration_seconds'), `${n}: no date arithmetic in the IML we can test`);
  }
  assert.match(read('README.md'), /duration_seconds/, 'the README says it is not there');

  const opened = resolveMap(out, OUTPUTS.watchNewIncidents());
  assert.deepEqual([opened.monitor_name, opened.monitor_target, opened.monitor_type], ['Shop', 'https://shop.example.com/', 'http']);
  assert.deepEqual([opened.opened_at, opened.closed_at], ['2026-12-05T10:02:11+00:00', '2026-12-05T10:06:40+00:00'], 'an opened event of an incident that has closed since has its closed_at');
  assert.equal(opened.organization_id, '0194f2c0-aaaa-7bbb-8ccc-ddddeeeeffff');

  // A key with events:read only: the address is null and is left out; the name and type stay.
  const noTarget = fixture('events').data[0];
  const readOnly = resolveMap(out, { item: { ...noTarget, monitor: { ...noTarget.monitor, target: null } } });
  assert.equal(readOnly.monitor_target, undefined);
  assert.equal(readOnly.monitor_name, 'Shop');

  // An event with no monitor and no incident (a maintenance window for the whole account).
  const none = resolveMap(out, { item: fixture('events').data[2] });
  for (const k of ['monitor_id', 'monitor_name', 'monitor_target', 'monitor_type', 'opened_at', 'closed_at', 'incident_id']) assert.equal(none[k], undefined, k);
  assert.equal(none.event_id, 4840);
});

test('every value that goes into a path is encoded, and a dot (".." reads another address) is refused: "me/monitors?x=" and ".." stay one segment', () => {
  const evil = ['me/monitors?x=', '..', '../x', 'a b', 'a#b'];
  const cases = [
    ['createMonitor', 'organization', '/organizations/', '/monitors'],
    ['openMaintenanceWindow', 'organization', '/organizations/', '/maintenance-windows'],
    ['watchNewIncidents', 'organization', '/organizations/', '/events'],
    ['watchResolvedIncidents', 'organization', '/organizations/', '/events'],
    ['getMonitor', 'monitorId', '/monitors/', ''],
    ['pauseMonitor', 'monitorId', '/monitors/', '/pause'],
    ['resumeMonitor', 'monitorId', '/monitors/', '/resume'],
    ['endMaintenanceWindow', 'windowId', '/maintenance-windows/', '/end'],
  ];
  for (const [n, param, head, tail] of cases) {
    for (const value of evil) {
      const path = buildRequest(base, comm(n), { parameters: { [param]: value, limit: 10 }, connection: { apiKey: 'k' }, data: { lastId: 1 }, now: NOW }).path;
      assert.ok(path.startsWith(head) && path.endsWith(tail), `${n} ${value}: ${path}`);
      const segment = path.slice(head.length, path.length - tail.length);
      assert.ok(!/[/?#. ]/.test(segment), `${n} ${JSON.stringify(value)} leaves "${segment}" in the path`);
      assert.equal(path.split('/').length, (head + 'x' + tail).split('/').length, `${n} ${value}: the number of segments changed`);
    }
    // A real id passes through unchanged.
    const ok = buildRequest(base, comm(n), { parameters: { [param]: MONITOR_ID, limit: 10 }, connection: { apiKey: 'k' }, data: { lastId: 1 }, now: NOW }).path;
    assert.equal(ok, `${head}${MONITOR_ID}${tail}`, n);
  }
  // The empty organization is "me".
  assert.equal(req('createMonitor', { target: 'example.com' }).path, '/organizations/me/monitors');
  // The window id field takes only an id.
  const w = params('endMaintenanceWindow').find((p) => p.name === 'windowId');
  assert.ok(new RegExp(w.validate.pattern).test(MONITOR_ID));
  for (const value of ['..', 'x/y', '../x']) assert.ok(!new RegExp(w.validate.pattern).test(value), value);
});

test('Create a Monitor sends only what was filled in, to the right organization', () => {
  const minimal = req('createMonitor', { target: 'https://example.com/' });
  assert.equal(minimal.method, 'POST');
  assert.equal(minimal.path, '/organizations/me/monitors');
  assert.deepEqual(minimal.body, { target: 'https://example.com/' });
  const full = req('createMonitor', { organization: 'org-1', target: 'example.com', name: 'Mail', check_type: 'ping', interval_seconds: 300 });
  assert.equal(full.path, '/organizations/org-1/monitors');
  assert.deepEqual(full.body, { target: 'example.com', name: 'Mail', check_type: 'ping', interval_seconds: 300 });
  const t = params('createMonitor').find((p) => p.name === 'target');
  assert.equal(t.required, true);
});

test('Get, Pause and Resume a Monitor call the documented endpoints by id', () => {
  assert.deepEqual([req('getMonitor', { monitorId: MONITOR_ID }).method, req('getMonitor', { monitorId: MONITOR_ID }).path], ['GET', `/monitors/${MONITOR_ID}`]);
  assert.deepEqual([req('pauseMonitor', { monitorId: MONITOR_ID }).method, req('pauseMonitor', { monitorId: MONITOR_ID }).path], ['POST', `/monitors/${MONITOR_ID}/pause`]);
  assert.deepEqual([req('resumeMonitor', { monitorId: MONITOR_ID }).method, req('resumeMonitor', { monitorId: MONITOR_ID }).path], ['POST', `/monitors/${MONITOR_ID}/resume`]);
});

test('Open a Maintenance Window: duration is required; no monitors means every monitor; End uses the window id', () => {
  const r = req('openMaintenanceWindow', { title: 'Deploy', duration_minutes: 30, suppress: 'alerts' });
  assert.equal(r.method, 'POST');
  assert.equal(r.path, '/organizations/me/maintenance-windows');
  assert.deepEqual(r.body, { title: 'Deploy', duration_minutes: 30, suppress: 'alerts' });
  assert.ok(!('monitors' in r.body), 'an empty list is not sent: the API reads it as every monitor, as the help says');
  const some = req('openMaintenanceWindow', { duration_minutes: 5, monitors: [MONITOR_ID] });
  assert.deepEqual(some.body, { duration_minutes: 5, monitors: [MONITOR_ID] });
  assert.equal(params('openMaintenanceWindow').find((p) => p.name === 'duration_minutes').required, true);
  assert.match(params('openMaintenanceWindow').find((p) => p.name === 'monitors').help, /EVERY monitor/);
  const end = req('endMaintenanceWindow', { windowId: 'w-1' });
  assert.deepEqual([end.method, end.path], ['POST', '/maintenance-windows/w-1/end']);
});

test('the dropdown RPCs read the key\'s organizations and monitors, with search and cursor pagination', () => {
  const orgs = buildRequest(base, json(rpcs.listOrganizations.codeFiles.communication), { parameters: { limit: 100 } });
  assert.deepEqual([orgs.method, orgs.path, orgs.qs], ['GET', '/organizations', { per_page: 100 }]);
  const mons = json(rpcs.listMonitors.codeFiles.communication);
  const r = buildRequest(base, mons, { parameters: { q: 'mark', limit: 50 } });
  assert.deepEqual([r.path, r.qs], ['/organizations/me/monitors', { q: 'mark', per_page: 50 }]);
  const page = fixture('monitors');
  assert.deepEqual(page.data.map((m) => template(mons.response.output.label, { item: m })), ['Marketing site', 'Public API']);
  assert.equal(template(mons.response.pagination.next.qs.cursor, { body: page }), page.meta.next_cursor);
  assert.deepEqual(page.data.map((m) => template(json(rpcs.listOrganizations.codeFiles.communication).response.output.value, { item: { id: m.id } })), page.data.map((m) => m.id));
  // the connection test is GET /organizations and the label is the organization's name
  const test = json(connections.apiKey.codeFiles.communication);
  assert.equal(test.url, 'https://be.12hpy.com/v1/organizations');
  assert.equal(template(test.response.metadata.value, { body: fixture('organizations') }), 'Acme Ltd');
});

test('Make an API Call stays under /v1: the URL must start with a slash and a letter or digit', () => {
  const url = params('makeApiCall').find((p) => p.name === 'url');
  const re = new RegExp(url.validate.pattern);
  for (const ok of ['/organizations/me/monitors', '/monitors/abc']) assert.ok(re.test(ok), ok);
  for (const bad of ['https://evil.example/x', '//evil.example', 'organizations', '/../x', '']) assert.ok(!re.test(bad), bad);
  assert.equal(comm('makeApiCall').url, '{{parameters.url}}');
  assert.deepEqual(Object.keys(comm('makeApiCall').response.output).sort(), ['body', 'headers', 'statusCode']);
});

test('Make an API Call carries the key itself, with the same headers as the base, and takes no header rows (#335)', () => {
  const c = comm('makeApiCall');
  // Make does not keep the base's headers when a module sets its own (a live 401 "No bearer token" with empty rows), so
  // the module's headers are the whole set, written out. They must stay the base's, word for word.
  assert.deepEqual(c.headers, base.headers);
  assert.equal(c.headers.Authorization, 'Bearer {{connection.apiKey}}');
  assert.ok(c.log.sanitize.some((s) => /authorization/i.test(s)), 'the module logs the Authorization header, so it is sanitized');
  // no field lets a caller add or replace a header
  assert.ok(!params('makeApiCall').some((p) => p.name === 'headers'));
  assert.ok(!JSON.stringify(c.headers).includes('parameters.'));

  const r = buildRequest(base, c, { parameters: { url: '/organizations/me/monitors', method: 'GET' }, connection: { apiKey: 'k' } });
  assert.equal(r.headers.Authorization, 'Bearer k');
  assert.equal(r.headers.Accept, 'application/json');
  assert.equal(r.headers['User-Agent'], base.headers['User-Agent']);
  // and the request is the same one a module without its own headers would send
  assert.deepEqual(r.headers, buildRequest(base, {}, { connection: { apiKey: 'k' } }).headers);
});

test('Make an API Call sends the body text as it is, not as a JSON-encoded string (#335)', () => {
  const c = comm('makeApiCall');
  // The default request type is json: the typed text went out as a quoted string and a PATCH changed nothing.
  assert.equal(c.type, 'text');
  assert.equal(c.body, '{{parameters.body}}');
  // The Content-Type is still the module's, so the API reads it as JSON.
  assert.equal(c.headers['Content-Type'], 'application/json');

  const text = '{"target":"https://example.com/","name":"Shop \\"A\\""}';
  const r = buildRequest(base, c, { parameters: { url: '/monitors/abc', method: 'PATCH', body: text }, connection: { apiKey: 'k' } });
  assert.equal(r.body, text);
  assert.deepEqual(JSON.parse(r.body), { target: 'https://example.com/', name: 'Shop "A"' });
  assert.equal(r.headers['Content-Type'], 'application/json');
  // No body, no body.
  assert.ok(buildRequest(base, c, { parameters: { url: '/monitors', method: 'GET' }, connection: { apiKey: 'k' } }).body === undefined
    || Object.keys(buildRequest(base, c, { parameters: { url: '/monitors', method: 'GET' }, connection: { apiKey: 'k' } }).body).length === 0);
});

test('Make an API Call sends the query rows as a collection (#335)', () => {
  const c = comm('makeApiCall');
  assert.equal(c.qs, '{{toCollection(parameters.qs; "key"; "value")}}');

  const send = (parameters) => buildRequest(base, c, { parameters: { url: '/organizations/me/monitors', method: 'GET', ...parameters }, connection: { apiKey: 'k' } });

  assert.deepEqual(send({}).qs, {});
  assert.deepEqual(send({ qs: [] }).qs, {});
  assert.deepEqual(send({ qs: [{ key: 'per_page', value: '5' }, { key: 'q', value: 'shop' }] }).qs, { per_page: '5', q: 'shop' });
});

// ---------------------------------------------------------------- errors

const failure = (name, extraFields) => {
  const status = Number(name.match(/\d{3}/)[0]);
  const body = fixture(name);
  const scope = { statusCode: status, body, headers: status === 429 ? { 'retry-after': '37' } : {} };
  const message = (extraFields || base.response.error).message;
  return { type: template(base.response.error.type, scope), message: template(message, scope) };
};

test('error mapping: 401 reconnects, 429 is a rate limit with Retry-After, 403 and 422 carry the API sentence, 5xx is a runtime error', () => {
  const e401 = failure('error_401');
  assert.equal(e401.type, 'ConnectionError');
  assert.match(e401.message, /^\[401\] A valid bearer token is required\.$/);

  const e429 = failure('error_429');
  assert.equal(e429.type, 'RateLimitError');
  assert.match(e429.message, /^\[429\] Rate limit reached\. Retry after \(seconds\): 37$/);

  const scope = failure('error_403_scope');
  assert.equal(scope.type, 'RuntimeError');
  assert.equal(scope.message, '[403] This API key does not have the monitors:write scope.');
  assert.equal(failure('error_403_plan').message, '[403] Maintenance windows are on the Pro and Agency plans.');

  assert.equal(failure('error_500').type, 'RuntimeError');
  assert.equal(failure('error_500').message, '[500] Something went wrong on our side.');
});

test('a 422 on Create shows the API\'s field messages; the plan sentence of a 403 on a window shows too', () => {
  const create = failure('error_422', comm('createMonitor').response.error);
  assert.equal(create.message, '[422] The request body did not pass validation. target: The target field is required. interval_seconds: The interval seconds field must be at least 300.');
  const open = failure('error_403_plan', comm('openMaintenanceWindow').response.error);
  assert.equal(open.message, '[403] Maintenance windows are on the Pro and Agency plans.');
});

test('the error text never holds the key or the request: it is built from the response only', () => {
  const texts = [base.response.error.message, ...Object.keys(modules).map((n) => (comm(n).response.error || {}).message).filter(Boolean)];
  for (const t of texts) for (const e of expressions(t)) for (const p of pathsIn(e)) assert.match(p, /^(statusCode|body\.|headers\.)/, `${p} in an error message`);
});

// ---------------------------------------------------------------- documented limits

test('the key scope is events:read plus monitors:read or incidents:read: the connection text, the README and the modules say so, and point to For automation tools', () => {
  const help = json(connections.apiKey.codeFiles.params).find((p) => p.name === 'apiKey').help;
  assert.match(help, /events:read/);
  assert.match(help, /monitors:read or incidents:read/);
  assert.match(help, /For automation tools/);
  assert.match(help, /replace/);
  const readme = read('README.md');
  assert.match(readme, /events:read/);
  assert.match(readme, /monitors:read` or `incidents:read/);
  assert.match(readme, /For automation tools/);
  assert.match(readme, /made before/);
  assert.ok(!/fewer than 100 closed incidents/.test(readme + JSON.stringify(modules)), 'the closed-order limit belonged to the incidents list');
});

test('there is no instant trigger and no webhook module in v1', () => {
  assert.ok(!Object.values(modules).some((m) => /webhook|instant/i.test(m.moduleType)));
  assert.ok(!app.components.webhook);
});
