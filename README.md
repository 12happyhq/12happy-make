# 12happy for Make

The source of the [12happy](https://12hpy.com) custom app for [Make](https://www.make.com): JSON files in the layout of Make's local app development (`makecomapp.json` plus one `component.code.iml.json` file per part), kept in git like any other code, with offline tests. MIT licensed. Nothing here signs in to Make, deploys or publishes: the owner does that (see "For the owner").

**What it does**

| Module | Type | |
|---|---|---|
| Watch New Incidents | polling trigger | An incident opens: a monitor is down (`incident.opened`). A slow (degraded) monitor is a different event and is not reported. A maintenance window raises no event, so nothing inside one is. |
| Watch Resolved Incidents | polling trigger | An incident is resolved: the monitor is back up, from down or from slow (`incident.closed`). |
| Create a Monitor | action | Target required; name, check type, keyword and interval optional. |
| Get a Monitor | action | One monitor: state, target, interval. |
| Pause a Monitor / Resume a Monitor | actions | |
| Open a Maintenance Window | action | Title, duration, what to suppress, which monitors (empty is every monitor). Pro and Agency. |
| End a Maintenance Window | action | By the id Open returned. |
| Make an API Call | universal | Any endpoint under `/v1`, with the connection. |

There is no instant (webhook) trigger in v1. Make polls on the schedule of the scenario, so triggers are not immediate.

## How it talks to 12happy

Only the public API, with an API key as a Bearer token (`https://be.12hpy.com/v1`). No endpoint was added for it.

- **The key.** Create it in the 12happy console under **API keys** with the **For automation tools** button: `organizations:read`, `monitors:read`, `monitors:write`, `incidents:read` and `events:read`. Nothing else. The two Watch modules need `events:read`, plus `monitors:read` or `incidents:read` for each monitor's address (without one of them the address is empty; the name and type always come). **A key made before `events:read` was added to that button cannot be given it afterwards: make a new key and replace it in the connection** (on the Free plan, which has one key, revoke the old one first). A key without a scope gets a 403 that names it. Writing needs an owner, admin or editor key. On the Free plan there is one key, shared with the MCP server.
- **The key lives only in the connection.** It is a `password` parameter, goes into the `Authorization` header in `general/base.iml.json`, and into Make an API Call's own copy of the headers (Make does not keep the base's headers when a module sets its own, which a live test showed), and nowhere else, and that header is listed under `log.sanitize`, so it is not in Make's execution logs. A test fails if any other file reads it, if it can reach a URL or a query, or if a module turns logging on unsanitized.
- **The connection test** is `GET https://be.12hpy.com/v1/organizations`; the connection is labelled with the organization's name. It is self-contained (absolute URL, its own `Authorization: Bearer {{parameters.apiKey}}` header, the same log sanitizing, a readable error on 401), because the base in `general/base.iml.json` is, as far as we know, not applied to a connection's own communication. **That is an assumption** from the reviewer's note on this repo, not re-verified against Make's docs; if it is wrong the test call still works, as it carries everything it needs. A test checks the URL is absolute and the header is there.
- **Errors** (`general/base.iml.json`): a 401 is Make's connection error (reconnect); a 429 is Make's rate-limit error with the `Retry-After` seconds in the message, and the app does not retry; a 403 or 422 shows the API's own sentence (a missing scope, "Maintenance windows are on the Pro and Agency plans", the field messages of a 422). The message is built from the response only, never the request or the key.
- **Rate limit.** 120 requests a minute per key on Free and Pro, 600 on Agency.
- **Who is calling.** Every request sends `User-Agent: 12happy-make/<version>` (a test keeps it equal to `package.json`). 12happy counts organizations by that prefix and records Make as the source of a first monitor created here. Links in items carry `utm_source=make&utm_medium=listing`.
- **Dropdowns** (RPCs): the key's organizations, and monitors with search and cursor pagination. The monitor dropdown lists the key's own organization; for an Agency client workspace, map the monitor's id into the field.

## Deduplication and where a trigger starts

Both triggers read one account's **event feed** (`GET /v1/organizations/{id or me}/events`), the list 12happy's webhooks are made from, one event type each: Watch New Incidents `incident.opened`, Watch Resolved Incidents `incident.closed`. The module is Make's type `id`, ascending, by the event's number (`item.id`); each run asks for `since = data.lastId`, the last number Make kept, so only newer events come back. That number only grows and is never backdated, so an incident the engine records late with an earlier start time (it dates an incident from when the trouble began) is still seen, once. The `Limit` is how many events one run handles (1 to 100); the rest wait for the next run, in order. Pages of 1000 are followed until the feed ends.

**The first run.** With no last number yet, the request carries `occurred_after` = 24 hours ago (UTC), so the API sends only the events of the last day, and Make keeps the number of the last one it returned from then on. A new scenario therefore starts with up to a day of old events (at most `Limit` per run, the rest on the next runs), and then only new ones, however old the account is: no long walk, and no filtering in Make (the old first-run condition is gone). If nothing happened in that day, the first run returns nothing and the next run is a first run again, with the window moving on, until something does. **A scenario that runs less often than once a day can still miss the first event**, because with no event yet there is no last number to continue from and each run looks back only 24 hours. There is no "Choose where to start" list.

**Values in a path are encoded.** Every module that puts a value into a URL path (Organization, the monitor and the maintenance window ids) wraps it in `encodeURL`, and a value with a dot in it (`..` would read another address) becomes `invalid`, which the API answers with a 404. So `me/monitors?x=` stays one path segment and `..` cannot climb. A test runs those values through all eight modules.

**What the account is.** The **Organization** field is back: empty is the organization the API key belongs to, and an Agency key can pick a client workspace, whose events only are read (`/organizations/{id}/events`; another agency's organization, a sibling or the parent answers 404). Each watch has its own last number, so use one scenario per client.

**What the items carry:** `event_id`, `event`, `organization_id`, `incident_id`, `monitor_id`, `monitor_name`, `monitor_target`, `monitor_type`, `severity`, `status` (`open` for opened, `closed` for resolved), `cause`, `cause_detail`, `locations`, `opened_at`, `closed_at`, `occurred_at`, `console_url`. The monitor's fields and the incident's times are the values **of now**, taken from the event itself: a renamed monitor shows its new name, and an opened event of an incident that has closed since already has its `closed_at`. `monitor_target` is empty unless the key also has `monitors:read` or `incidents:read`. An event about no monitor (a maintenance window for the whole account) has no monitor fields, and one without an incident (a certificate, DNS or domain event) no incident id or times. **`duration_seconds` is not offered:** Make's IML has no date arithmetic we could test here; map `closed_at` and `opened_at` in the scenario if you need it.

## Tests

```shell
npm test        # node --test, Node 22 or later; no network, no key, no Make, no dependencies
```

- Every JSON file parses and is listed in `makecomapp.json`; internal names follow Make's rule; every module, parameter and output has a label and a help text; every trigger and RPC has a `limit` (1 to 100); every trigger defines type, order and id.
- The key is read only in `general/base.iml.json`; log settings are sanitized; no secret is hard-coded anywhere (a grep); the User-Agent matches the version; the base URL is not a Heroku or AWS domain.
- **The API mapping.** `test/iml.js` is a small evaluator for the few `{{...}}` expressions this app uses (paths, `ifempty`, `if`, `join`, `switch`, `=`, `!=`, `>`, and for dates `addHours` and `formatDate`); an expression it does not model fails a test, so logic cannot hide in a file. With it, each module's request (method, path, query, body) is built from sample parameters and compared with the API's documented shape, and each module's output mapping is run against a fixture in `test/fixtures/` (the triggers' against `events.json`, a feed page), and a small simulation plays Make's loop (since = last id, pages, the first-run occurred_after, the id kept) against a fake feed: **a mapped field that does not exist in the fixture fails.** The error table (401, 403 scope, 403 plan, 422, 429 with Retry-After, 500) is run the same way.
- The fixtures were written from the API's resource classes (be at `62ee74b`: `IncidentResource`, `MonitorResource`, `MaintenanceWindowResource`, `OrganizationResource`, `ProblemRenderer`) and are not recorded responses. When a test key exists, replace them with real ones.

### Only inside Make

These cannot be shown without Make's own runtime, so they are the owner's first tests (each module also needs a scenario for Make's review anyway):

1. **The file layout deploys.** The file names (`component.code.iml.json`), `makecomapp.json` and the `codeFiles` keys follow Make's local-development layout as documented; they were not run through Make's CLI or extension. If the first deploy rejects a file, rename or re-clone from Make and diff.
2. **Empty optional fields are left out** of the query and body (Create a Monitor with only a target must not send `name`, `interval_seconds` and so on as empty strings; Open a Maintenance Window with no monitors must not send `monitors`). `test/iml.js` assumes Make drops them. If Make sends empty strings, the API answers 422 and the fix is in the body mappings.
3. **The connection test succeeds** with a real key (the base-versus-connection assumption above), and a wrong key shows the 401 sentence.
4. **`switch`, `if`, `ifempty`, `join`, `encodeURL` and `contains`** behave in Make as the tests model them, including the `headers.\`retry-after\`` access in the 429 message.
5. **Watch ... Incidents** (the new feed design; Make's docs name `data.lastId` and say nothing of the rest, so all of this is for the owner to see in Make):
   - `{{data.lastId}}` is empty on a new scenario's first run, and holds the last returned item's `id` (a number) afterwards, so `since` works as a query value.
   - For type `id`, ascending, Make passes along every item the API returns after `since` and does not drop or re-order them (the docs recommend descending order and warn about 3200 records).
   - The `pagination.next` (`has_more`, `next_cursor`) is followed until the end, and `response.limit` = `{{parameters.limit}}` is accepted as an expression and caps the items of one run.
   - The first-run filter works: `occurred_after` = `{{if(data.lastId; ""; formatDate(addHours(now; -24); "YYYY-MM-DDTHH:mm:ss"; "UTC"))}}` gives a UTC time with no offset (the API reads that as UTC) on the first run and an empty value afterwards, which Make leaves out of the query. **Check the third argument of `formatDate` ("UTC") is accepted**; if it is not, drop it and make sure the scenario's time zone is UTC.
   - Make keeps the id of the last returned item even when earlier items of the same run were dropped by the condition; a first run that returns nothing leaves `data.lastId` empty (so the next run is a first run again, as described above).
   - An opened incident fires within the poll time and a resolved one fires once; no duplicates over 24 hours; an incident recorded late with an earlier time still fires.
6. **A Free key** gets the plan sentence on Open a Maintenance Window; **one scenario returns an API error on purpose** (Make's review asks for it).
7. **Make an API Call** with a full URL is refused by the field's pattern. It has no Headers field (the API needs none): its headers are the base's, written out in its own file, and a test keeps the two equal. Its query rows are sent as a collection (`toCollection`).

## For the owner

Agents never sign in to Make, accept terms, hold keys or click Publish.

1. A Make account (support@12hpy.com, as the Trello card says), a Make **team for development** separate from any production one, and a Make API key with the scopes `sdk-apps:read` and `sdk-apps:write`. Keep the key in your shell or password manager; the local tooling reads it from `.secrets/apikey`, which `.gitignore` excludes.
2. In `makecomapp.json` set `origins[0].baseUrl` to your Make zone's API address (it says `eu1` as a placeholder) and decide `appId`: it is `twelvehappy-l91156` here (Make adds the suffix to `twelvehappy`), and **an app's name cannot be changed, and a published app cannot be deleted or made private again.**
3. Deploy these files with Make's tooling (the Make CLI, or the Make Apps Editor for VS Code, which Make marks deprecated). Check "Only inside Make" above.
4. Test with the owner: connect with a Pro test key, one scenario per module.
5. **Publish for the invite link** only after the tests pass: it is irreversible.
6. Fill and submit the public review form (logo PNG or SVG with transparency, support contact, API docs link, homepage, category, your relationship to 12happy), and answer Make's reviewers. Review time and fees are not stated in the docs read for the plan.
7. When the invite link exists, add it to the `/integrations` page of the website (one small PR).

Listing text:

> Know when your website or API goes down, and when it is back. Start a scenario when a monitor fails or recovers, create or pause monitors, and open a maintenance window before a deploy (Pro and Agency).
>
> Homepage: https://12hpy.com. API documentation: https://be.12hpy.com/docs/api

Links from the listing to 12happy carry `utm_source=make&utm_medium=listing`, so sign-ups can be told apart in the admin signups report.

## Layout

| Path | |
|---|---|
| `makecomapp.json` | The app: its origins, and every connection, module and RPC with its files |
| `general/base.iml.json` | Base URL, headers (the key, the User-Agent), log sanitizing, the error mapping |
| `connections/apiKey/` | The API key connection and its test call |
| `modules/<name>/` | One folder per module: communication, parameters, interface (output fields), samples |
| `rpcs/` | The two dropdown lists |
| `test/` | `app.test.js`, the IML evaluator, and the fixtures |
