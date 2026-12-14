# 12happy for Make

The source of the [12happy](https://12hpy.com) custom app for [Make](https://www.make.com): JSON files in the layout of Make's local app development (`makecomapp.json` plus one `component.code.iml.json` file per part), kept in git like any other code, with offline tests. MIT licensed. Nothing here signs in to Make, deploys or publishes: the owner does that (see "For the owner").

**What it does**

| Module | Type | |
|---|---|---|
| Watch New Incidents | polling trigger | An incident opens: a monitor is confirmed down or degraded. Incidents opened inside a maintenance window are skipped, as no alert goes out for them either. |
| Watch Resolved Incidents | polling trigger | An incident is resolved: the monitor is back up. |
| Create a Monitor | action | Target required; name, check type, keyword and interval optional. |
| Get a Monitor | action | One monitor: state, target, interval. |
| Pause a Monitor / Resume a Monitor | actions | |
| Open a Maintenance Window | action | Title, duration, what to suppress, which monitors (empty is every monitor). Pro and Agency. |
| End a Maintenance Window | action | By the id Open returned. |
| Make an API Call | universal | Any endpoint under `/v1`, with the connection. |

There is no instant (webhook) trigger in v1. Make polls on the schedule of the scenario, so triggers are not immediate.

## How it talks to 12happy

Only the public API, with an API key as a Bearer token (`https://be.12hpy.com/v1`). No endpoint was added for it.

- **The key.** Create it in the 12happy console under **API keys** with the **For automation tools** preset: `organizations:read`, `monitors:read`, `monitors:write` and `incidents:read`, nothing else. A key without a scope gets a 403 that names it. Writing needs an owner, admin or editor key. On the Free plan there is one key, shared with the MCP server.
- **The key lives only in the connection.** It is a `password` parameter, goes into the `Authorization` header in `general/base.iml.json` and nowhere else, and that header is listed under `log.sanitize`, so it is not in Make's execution logs. A test fails if any other file reads it, if it can reach a URL or a query, or if a module turns logging on unsanitized.
- **The connection test** is `GET https://be.12hpy.com/v1/organizations`; the connection is labelled with the organization's name. It is self-contained (absolute URL, its own `Authorization: Bearer {{parameters.apiKey}}` header, the same log sanitizing, a readable error on 401), because the base in `general/base.iml.json` is, as far as we know, not applied to a connection's own communication. **That is an assumption** from the reviewer's note on this repo, not re-verified against Make's docs; if it is wrong the test call still works, as it carries everything it needs. A test checks the URL is absolute and the header is there.
- **Errors** (`general/base.iml.json`): a 401 is Make's connection error (reconnect); a 429 is Make's rate-limit error with the `Retry-After` seconds in the message, and the app does not retry; a 403 or 422 shows the API's own sentence (a missing scope, "Maintenance windows are on the Pro and Agency plans", the field messages of a 422). The message is built from the response only, never the request or the key.
- **Rate limit.** 120 requests a minute per key on Free and Pro, 600 on Agency.
- **Who is calling.** Every request sends `User-Agent: 12happy-make/<version>` (a test keeps it equal to `package.json`). 12happy counts organizations by that prefix and records Make as the source of a first monitor created here. Links in items carry `utm_source=make&utm_medium=listing`.
- **Dropdowns** (RPCs): the key's organizations, and monitors with search and cursor pagination. The monitor dropdown lists the key's own organization; for an Agency client workspace, map the monitor's id into the field.

## Deduplication

Make remembers the incident `id` for each trigger module, so each of the two triggers reports an incident once. The same incident is one item on Watch New Incidents when it opens and one on Watch Resolved Incidents when it closes. Both order by their date field (`opened_at`, `closed_at`), newest first, and carry the incident id.

**Known edge.** The API lists incidents by when they opened, newest first, 100 at most per page. For Watch Resolved Incidents that means an old incident that closes now is seen only if fewer than 100 closed incidents opened after it (a long outage that holds many incidents inside it). Set the module's Limit to 100. The clean fix is a closed-order filter in the API (decision D4 of the plan; not in v1). The same sentence is in the module's help.

## Tests

```shell
npm test        # node --test, Node 22 or later; no network, no key, no Make, no dependencies
```

- Every JSON file parses and is listed in `makecomapp.json`; internal names follow Make's rule; every module, parameter and output has a label and a help text; every trigger and RPC has a `limit` (1 to 100); every trigger defines type, order and id.
- The key is read only in `general/base.iml.json`; log settings are sanitized; no secret is hard-coded anywhere (a grep); the User-Agent matches the version; the base URL is not a Heroku or AWS domain.
- **The API mapping.** `test/iml.js` is a small evaluator for the few `{{...}}` expressions this app uses (paths, `ifempty`, `if`, `join`, `switch`, `=`, `!=`); an expression it does not model fails a test, so logic cannot hide in a file. With it, each module's request (method, path, query, body) is built from sample parameters and compared with the API's documented shape, and each module's output mapping is run against a fixture in `test/fixtures/`: **a mapped field that does not exist in the fixture fails.** The error table (401, 403 scope, 403 plan, 422, 429 with Retry-After, 500) is run the same way.
- The fixtures were written from the API's resource classes (be at `62ee74b`: `IncidentResource`, `MonitorResource`, `MaintenanceWindowResource`, `OrganizationResource`, `ProblemRenderer`) and are not recorded responses. When a test key exists, replace them with real ones.

### Only inside Make

These cannot be shown without Make's own runtime, so they are the owner's first tests (each module also needs a scenario for Make's review anyway):

1. **The file layout deploys.** The file names (`component.code.iml.json`), `makecomapp.json` and the `codeFiles` keys follow Make's local-development layout as documented; they were not run through Make's CLI or extension. If the first deploy rejects a file, rename or re-clone from Make and diff.
2. **Empty optional fields are left out** of the query and body (Create a Monitor with only a target must not send `name`, `interval_seconds` and so on as empty strings; Open a Maintenance Window with no monitors must not send `monitors`). `test/iml.js` assumes Make drops them. If Make sends empty strings, the API answers 422 and the fix is in the body mappings.
3. **The connection test succeeds** with a real key (the base-versus-connection assumption above), and a wrong key shows the 401 sentence.
4. **`switch`, `if`, `ifempty` and `join`** behave in Make as the tests model them, including the `headers.\`retry-after\`` access in the 429 message.
5. **Watch ... Incidents**: the `iterate.condition` that skips suppressed incidents, and the date trigger with `id`; an opened incident fires within the poll time and a resolved one fires "resolved" once; no duplicates over 24 hours.
6. **A Free key** gets the plan sentence on Open a Maintenance Window; **one scenario returns an API error on purpose** (Make's review asks for it).
7. **Make an API Call** with a full URL is refused by the field's pattern.

## For the owner

Agents never sign in to Make, accept terms, hold keys or click Publish.

1. A Make account (support@12hpy.com, as the Trello card says), a Make **team for development** separate from any production one, and a Make API key with the scopes `sdk-apps:read` and `sdk-apps:write`. Keep the key in your shell or password manager; the local tooling reads it from `.secrets/apikey`, which `.gitignore` excludes.
2. In `makecomapp.json` set `origins[0].baseUrl` to your Make zone's API address (it says `eu1` as a placeholder) and decide `appId`: it is `twelvehappy` here, and **an app's name cannot be changed, and a published app cannot be deleted or made private again.**
3. Deploy these files with Make's tooling (the Make CLI, or the Make Apps Editor for VS Code, which Make marks deprecated). Check "Only inside Make" above.
4. Test with Elad: connect with a Pro test key, one scenario per module.
5. **Publish for the invite link** only after the tests pass: it is irreversible.
6. Fill and submit the public review form (logo PNG or SVG with transparency, support contact, API docs link, homepage, category, your relationship to 12happy), and answer Make's reviewers. Review time and fees are not stated in the docs read for the plan.
7. When the invite link exists, add it to the `/integrations` page of the website (one small PR).

Listing text:

> Know when your website or API goes down, and when it is back. Start a scenario when a monitor fails or recovers, create or pause monitors, and open a maintenance window before a deploy.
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
