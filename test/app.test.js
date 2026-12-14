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
const params = (name) => [...(modules[name].codeFiles['static-params'] ? code(name, 'static-params') : []), ...(modules[name].codeFiles['mappable-params'] ? code(name, 'mappable-params') : [])];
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
  // only the connection and the base header read it
  const readers = [];
  for (const f of appFiles) if (read(f).includes('connection.apiKey')) readers.push(f);
  assert.deepEqual(readers.sort(), ['general/base.iml.json']);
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

test('Watch New Incidents asks for the newest incidents of the key\'s own organization, any status', () => {
  const r = req('watchNewIncidents', { limit: 10 });
  assert.equal(r.method, 'GET');
  assert.equal(r.path, '/organizations/me/incidents');
  assert.deepEqual(r.qs, { per_page: 10 });
});

test('Watch Resolved Incidents asks for status=closed, optionally one monitor and one organization', () => {
  const r = req('watchResolvedIncidents', { limit: 100, monitor: MONITOR_ID, organization: 'org-1' });
  assert.equal(r.path, '/organizations/org-1/incidents');
  assert.deepEqual(r.qs, { per_page: 100, status: 'closed', monitor_id: MONITOR_ID });
});

test('the triggers order by opened_at / closed_at and use the incident id; suppressed incidents are skipped', () => {
  assert.deepEqual(comm('watchNewIncidents').response.trigger, { type: 'date', order: 'desc', id: '{{item.id}}', date: '{{item.opened_at}}' });
  assert.deepEqual(comm('watchResolvedIncidents').response.trigger, { type: 'date', order: 'desc', id: '{{item.id}}', date: '{{item.closed_at}}' });
  for (const n of ['watchNewIncidents', 'watchResolvedIncidents']) {
    const it = comm(n).response.iterate;
    assert.equal(it.container, '{{body.data}}');
    const kept = fixture('incidents').data.filter((item) => template(it.condition, { item }));
    assert.deepEqual(kept.map((i) => i.suppressed), [false, false]);
    assert.equal(fixture('incidents').data.length, 3);
  }
});

const OUTPUTS = {
  watchNewIncidents: () => ({ item: fixture('incidents').data[0] }),
  watchResolvedIncidents: () => ({ item: fixture('incidents').data[1] }),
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

test('an incident item: flat, ids, link in the console tagged utm_source=make, locations joined', () => {
  const item = resolveMap(comm('watchNewIncidents').response.output, OUTPUTS.watchNewIncidents());
  assert.equal(item.incident_id, '0194f3a2-7c1e-7b52-9d3e-1f2a3b4c5d6e');
  assert.equal(item.monitor_name, 'Marketing site');
  assert.equal(item.locations, 'ams, iad');
  assert.equal(item.console_url, 'https://app.12hpy.com/incidents/0194f3a2-7c1e-7b52-9d3e-1f2a3b4c5d6e?utm_source=make&utm_medium=listing');
  assert.equal(item.duration_seconds, 184);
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

test('the closed-incident edge is in the Watch Resolved Incidents help, and the tip to use 100', () => {
  const m = modules.watchResolvedIncidents;
  assert.match(m.description, /fewer than 100 closed incidents opened after it/);
  const limit = params('watchResolvedIncidents').find((p) => p.name === 'limit');
  assert.match(limit.help, /fewer than 100 closed incidents opened after it/);
  assert.match(limit.help, /100/);
  assert.match(read('README.md'), /Known edge/);
});

test('there is no instant trigger and no webhook module in v1', () => {
  assert.ok(!Object.values(modules).some((m) => /webhook|instant/i.test(m.moduleType)));
  assert.ok(!app.components.webhook);
});
