# Testing

How Lead Radar is tested: which layers exist and what each proves, how to run them, the environments and
credentials they need, and the rules every test run follows. It holds what is specific to this project; general
testing practice is not repeated here. A ticket's results and evidence belong in that ticket's documents, one suite's
cases and fixtures in the test file's header.

## Setup

- Node 22 or newer (the backend uses `node:sqlite`). Work from the repository root.
- `npm ci --include=dev` (the `--include=dev` matters: the build and the tests are dev dependencies, and a shell with
  `NODE_ENV=production` skips them otherwise). The lockfile is `package-lock.json`.
- Build before anything that reads `dist/`: `npm run build` (packs the importable package into `dist/`), then
  `npm run package:release` (writes `release/lead-radar-<version>.tar.gz` and its `.sha256`).
- The application runs only inside an AutoByteus node; the repository does not contain one. Suites that need a node
  take the folder of a built `autobyteus-server-ts` (`dist/app.js` must exist) from `AUTOBYTEUS_SERVER_DIR`; build it
  in the AutoByteus worktree with `pnpm -C autobyteus-server-ts build`.

## Test Layers

| Layer | What it proves | Command |
| --- | --- | --- |
| Typecheck | backend, tests and frontend compile | `npm run typecheck` |
| Unit tests (`tests/<group>/*.test.ts`) | domain rules, services, repositories and the page's renderer against a fake context (`tests/support/fake-app-context.ts`); the secret gate's patterns | `npm test` |
| Secret gate | no Tavily-shaped or other key-shaped value is committed or packaged | `scripts/check_secrets.sh` (CI runs it; `tests/others/secret-gate.test.ts` tests the gate itself) |
| Package validation | the importable package is valid for the framework | `npm run validate` (after `npm run build`) |
| Real-node suite (`tests/e2e/real-node/lead-radar.e2e.test.ts`) | the application on a real AutoByteus node: import of the release file, configuration, vault, the application's own worker, the native runtime calling the seven tools, the Tavily key required (no key: no search), Tavily `search` and `extract` through a local stand-in, failures, Stop, restarts, long runs, database contention, the byte search for the key | `RUN_LEAD_RADAR_E2E=1 AUTOBYTEUS_SERVER_DIR=<built autobyteus-server-ts> npx vitest run tests/e2e/real-node/lead-radar.e2e.test.ts --no-watch` |
| Browser suite (`tests/e2e/page/lead-radar.ui.e2e.test.ts`) | the Studio setup page, the Configure panel and the results page in Chromium against a real node: defaults, entry blocked until the key is set, refusals, saved edits, the key, progress, leads with their kind and quote label, drafts and decisions after a reload, failure and Stop messages, the start button, the problem line and the key-state line without a key or a site, nothing in the browser holding the key | the same command with `AUTOBYTEUS_WEB_DIR=<autobyteus-web folder with node_modules>` and `tests/e2e/page/lead-radar.ui.e2e.test.ts` (skipped without `AUTOBYTEUS_WEB_DIR`) |

Gated suites: the real-node and browser suites run only with `RUN_LEAD_RADAR_E2E=1` (without it every case is skipped, so
`npm test` and CI stay fast). It also needs the release file (`npm run package:release`; or point
`LEAD_RADAR_RELEASE_FILE` at one; without a release file it uses `dist/importable-package`) and a Codex login at
`~/.codex/auth.json` (or `LEAD_RADAR_E2E_CODEX_AUTH`): the package's default runtime is Codex, AutoByteus keeps an
application whose default runtime is not runnable out of service, and the slot cannot be changed without it. The suite
only lets the node's readiness check read the login (it is linked into a throwaway `CODEX_HOME`); it makes no Codex
call.

## Fresh-Start Build

The CI job (`.github/workflows/check.yml`) starts from a clean clone: `npm ci --include=dev`, typecheck, `npm test`,
`npm run build`, `npm run validate`, `npm run package:release`, then the gate and the release file's checksum and
content. To prove a change the way the runner does, clone the commit into a new folder and run those steps in that
order, never on a tree that already holds `node_modules`, `dist` or `release`.

Build-input paths (a change to any of them requires this proof): `package.json`, `package-lock.json`,
`application.json`, `autobyteus-app.config.mjs`, `tsconfig*.json`, `vitest.config.ts`, `scripts/**`,
`.github/workflows/**`.

## Choosing The Path

**Investigate the full impact. Run the tests that prove it.** This applies from the
first round, not just to reruns. A folder name or a count of changed files is not a
test plan.

1. Compare the ticket with its base. Include added, modified, renamed and deleted
   files, configuration, schemas, fixtures and build inputs. Identify the behavior
   that changed, what disappeared and what must still work.
2. Trace each affected path from its entry point through shared code to callers,
   consumers and stored or displayed results. Search tests across layers, including
   gated tests, for the old and new behavior, not just filenames or imports. Inspect
   what each candidate drives and asserts. A changed-file filter is a starting point
   only.
3. Record the decisions in the ticket's coverage investigation before running tests.
   For each affected behavior and acceptance criterion, name the test file or case,
   the boundary it proves and the reason to **keep**, **update**, **add**, **replace**
   or **remove** coverage. Remove a test only when its guarantee is obsolete or
   covered elsewhere. For a bug fix, show the test catches the original failure
   where feasible. Where no test exists, add a regression test or explain how
   the gap will be checked. Group unaffected areas by why they are out of scope.
4. Check the map for gaps: include relevant refusals, recovery, persisted state and
   unchanged callers. Run the smallest set that directly proves those guarantees.
   Add a higher layer where the lower layer stops short of the real boundary.
   Record the selected commands, results, reused evidence and remaining gaps. A test
   not run is not a pass. Revisit the map if a failure reveals a dependency you missed.

For example, a changed request field calls for checking its producers, validation,
consumers and affected clients, including a caller that omits an optional field.
It does not by itself require every unrelated server or browser journey.

### Using The Test Catalog

Every test belongs to one group of the [test catalog](TEST-CATALOG.md). A group is one
feature; its folders hold only its tests. `others` holds the checks that read the whole
repository; it runs on every ticket. The catalog is the map for steps 2 and 3 above:

- **Step 2, find the tests.** Read the ticket's requirements and design, then the catalog. Pick
  every group whose feature the change touches, and every group that the catalog's "Changes that
  reach other features" names for this kind of change. Then search all tests, gated files
  included, for every name the change removes or renames (a tool name, a setting key, a failure kind, a status, a column, an exported function) and every changed owner.
  Every test the search finds is a candidate, whatever its group.
- **Step 3, record the decisions.** The groups not picked are the unaffected areas, each with its
  one-line reason. For the picked groups' tests and the search's hits, decide keep, update, add,
  replace or remove as step 3 says; a new test goes into its group's folder. A group's folder
  lines are its test files; the layer folder at the start of each path gives its command
  ([Test Layers](#test-layers)).
- **Where the record goes.** The implementation engineer writes it in the implementation handoff's
  "Test Impact Plan" before changing code. The API/E2E engineer picks the groups again on its own
  and records them in its coverage investigation's "Independent Group Pick" before it reads the
  handoff's plan, then works from the union. The code reviewer compares the picked groups with the
  diff: a test the ticket changed outside them means the plan or the catalog was wrong; fix the
  plan, and correct the catalog in the same ticket.

**What this can miss.** The catalog and the search find the tests a change reaches through a
feature or a name. They do not find a failure caused by the environment, a failure already on the
base, or a link no name or feature shows (shared data, timing, configuration): step 4's gap check
and "Expand only for a stated reason" stay for those.

### Keeping The Catalog True

The implementation engineer and the API/E2E engineer are the librarians of every test they add,
change or move; the code reviewer checks their work.

- A new test goes into its group's folder, with a name that says what it proves. A test that
  proves another group's feature moves to that group's folder.
- A new feature gets a new group in the same ticket: a folder and a catalog entry (title, what it
  proves, when it is needed, where its code lives, its folders).
- A folder line covers a folder whose tests are all one group; lines never nest. A test file in a
  folder no line covers is refused by the catalog's check (`tests/others/test-catalog.test.ts`, which `npm test` and CI runs), so a
  librarian adds the test to a group's folder or adds a line.
- When a group's description no longer matches what its tests prove, correct it in the ticket
  that noticed.

### What Runs

- Every change: typecheck and `npm test`, whole (seconds; every unit group and `others`). Picking groups still
  decides which tests the ticket changes, adds or removes.
- By picked group: the real-node suites. For each picked group with a folder under `tests/e2e/`, run every suite in
  that folder, whole and one file at a time (Rules: one heavy run at a time; never filtered with `-t`):
  `RUN_LEAD_RADAR_E2E=1 AUTOBYTEUS_SERVER_DIR=<built autobyteus-server-ts> <the suite's inputs below> npx vitest run tests/e2e/<group>/ --no-watch --no-file-parallelism`.
  Every suite also needs the inputs every gated suite needs (Test Layers, "Gated suites": the release file, a Codex
  login); a missing Codex login does not skip a suite, it fails it. A suite whose inputs in the table are missing is
  skipped, and the command still exits 0. **A skipped suite or case has not run:** read the summary, and supply the
  missing input, or record that suite as not run, with the reason.

  | Group folder | Suite | Inputs beyond the shared ones (the file's header has the rest) |
  | --- | --- | --- |
  | `tests/e2e/real-node/` | `lead-radar.e2e.test.ts` | none |
  | `tests/e2e/deletion/` | `search-deletion.e2e.test.ts` | none; run it as a user that cannot ignore folder modes (its one folder-mode case otherwise skips, saying so) |
  | `tests/e2e/page/` | `lead-radar.ui.e2e.test.ts` | `AUTOBYTEUS_WEB_DIR` (an `autobyteus-web` folder with `node_modules`) |
  | `tests/e2e/page/` | `lead-radar.phone.e2e.test.ts` | `AUTOBYTEUS_WEB_DIR` with the phone bundle built in it (`pnpm -C autobyteus-web build:mobile-web`, giving `dist/public/index.html`) |
  | `tests/e2e/database/` | `upgrade-from-1.1.0.e2e.test.ts` | `AUTOBYTEUS_BASE_SERVER_DIR` (a built server of the AutoByteus the upgrade starts from) and `LEAD_RADAR_110_RELEASE_FILE` (the 1.1.0 release file) |

  A ticket that adds a suite adds its row here.
- Whole: every real-node suite once per release candidate, with every input above, one file at a time, against a
  server built from the AutoByteus branch the release targets, and for a stated reason ("After A Merge And Whole
  Suites").

## Choosing The Layer

- Domain rules, refusals, failure kinds, the quote check, the renderer: unit tests with the fake context.
- Anything the framework does between the application and the user or the agent: the real-node suite. A fake context
  proves nothing about the vault, the worker process, run bindings, the event stream, SQLite contention with the node,
  the owner credential or the page's token path.
- The key never leaving the vault has two halves that need each other: the gate and its test (the repository), and the
  suite's byte search over a real run (the product). Neither replaces the other.
- A real model's behavior (Codex, Claude, an API-key model on the native runtime) needs a live run on the runtime in
  question. The scripted suite proves the application's side of every tool call, not what a model decides to call, and
  not how the model finds the tools: the scripted model names a tool directly, while a real model on the native runtime
  is sent only generic tools and reaches Lead Radar's tools through `search_tools` and `call_tool`. A change to the
  agent's prompt, its tool declarations or its tool schemas needs a live run on the native runtime and on Codex.
- A key-leak check is two halves that need each other (see below), and the byte search proves nothing until a mutant that
  leaks the key makes it fail; the node masks the exact key in what the worker prints and returns, so a leak must
  bypass that (a file, a database row, a direct write to file descriptor 2) to be visible to the search.
- The Studio setup page, the Configure panel and the results page are proven in a browser against a real node, not by
  the unit tests. A web-surface run does not prove Electron shell behavior.

## Environments, Credentials And Data

- Every real-node case starts its own built node: a clean environment, a launch owner credential, `APP_ENV=test` in a
  data folder under the system temp folder, its own port. It never touches `~/.autobyteus`, port 8000 or a running
  AutoByteus; it is stopped and its folder removed when the suite ends (`LEAD_RADAR_E2E_KEEP=1` keeps the folder).
- Inference is a scripted OpenAI-compatible model on a local port, announced to the node as an LM Studio host
  (`tests/e2e/support/scripted-model.ts`); the slot is moved to the node's native runtime with it. Tavily is a local
  stand-in (`tests/e2e/support/tavily-stub.ts`) reached through a preload that redirects only the application worker's
  calls to `https://api.tavily.com/search` and `https://api.tavily.com/extract` (`tavily-redirect.mjs`); the application's
  code is unchanged. A search needs the key (design SR-008), so every case that runs one sets it first.
- Keys are synthetic: a random `tvly-…` value per run, set through the node's configuration route. No real key is used
  or written anywhere. A real provider key reaches a node only through the AutoByteus test vault, a sharing node
  (`AUTOBYTEUS_TEST_VAULT`; AutoByteus `TESTING.md`, "Test vault"), never from an `.env` file or the environment.
- Fixtures are in `tests/e2e/support/corpus.ts`: public-looking synthetic posts.
- Live runs (a real model; none of this runs in CI or `npm test`): `tests/e2e/live/live-full-run.ts` (`npx vite-node`) starts a
  built node on its own port and data folder and runs one search to leads and drafts. `<host> <model id>` moves the slot to the
  native runtime with a model on an LM Studio host; `- codex-default` keeps the package default (Codex) and links the Codex login
  into a throwaway `CODEX_HOME`. Tavily is `stub` by default: a synthetic key goes into the vault and every Tavily call (`search`
  and `extract`) goes to the stand-in over the fictional corpus, so the quotes are `verified`. That proves the application, the
  runtime and the model, not Tavily.
  `vault-stub` uses that same stand-in with a placeholder from a **throwaway** AutoByteus test sharing node.
  `real` reaches api.tavily.com and requires the founder's approval for each run (about 20–30 credits per search).
  For both vault modes set `AUTOBYTEUS_TEST_VAULT` to the sharing node's HTTPS address, never a key. The node's access
  key is read from the owner-only file `~/.autobyteus-test/vault-access-key` in the caller's home (mode 0600). The script
  reads `test.tavily.api-key` using the built server's `autobyteus-ts`, so the server needs the shared test vault
  (autobyteus-779, v1.5.20-beta.5 and later), and sends it only to the throwaway node's own vault. The sharing node's
  owner chooses the keys in **Settings → Key Vault** (for `real`, only the assigned validation key) and grants access
  under **Sharing**.
  The script needs `AUTOBYTEUS_SERVER_DIR` and `LEAD_RADAR_RELEASE_FILE` and prints whether the key appears
  anywhere in the node's output or answers. `tests/e2e/live/lm-proxy.mjs` in front of the host records what the model is sent and
  answers. A Codex run spends the account's quota and fails with the provider's usage-limit message when it is spent; read the
  reset time from that message before planning the run. A Claude login or a Nebius key is never taken from the machine's own tools
  or environment: it is assigned to the validation (a throwaway home, or the test vault) or the check is `Not Tested`.

## After A Merge And Whole Suites

After every merge: typecheck, `npm test`, `npm run build`, `npm run package:release`. The real-node suites run once
per release candidate, against a server built from the AutoByteus branch the release targets, and for a change by its
picked groups ([What Runs](#what-runs)).

**Expand only for a stated reason.** Run a whole suite when the impact spans that
suite, when investigation cannot reliably bound it (for example a shared test
bootstrap), or when a required gate explicitly calls for it. Record why a narrower
selection is insufficient and which layer needs the wider run. A change to one
layer does not automatically require every suite in another.

## Rules

- Test a build of the current source: rebuild and repackage before the suite, which imports the release file.
- One heavy run at a time on a shared machine (a built node, a Nuxt dev server and a browser are heavy); run the two suites one after the other, not together.
- Run the real-node file whole. The byte search (API-13) runs after the cases that set the key; filtering cases with `-t`
  can make it pass or fail for the wrong reason.
- A case that depends on timing is made independent of it: hold the scripted model at a step (`heldBy`) and release it, rather
  than racing a poll against a delay.
- A wait in a browser test is for the thing the case itself caused (the search it started, through the application's own query), never for an element an earlier case may have left on the page.
- Stop what you started: the suite stops its node, scripted model and stand-in; a browser or dev server you start is
  stopped before you finish.
- Never print or store a credential. Evidence files hold no key value; the byte search reports file names only.
- The application's SQLite connections must wait for a writer (a busy timeout): the node reads the same files (its storage check on
  every backend call) while the application commits, and a connection that does not wait fails the tool call or the status
  write. Two halves prove it: `tests/database/busy-database.test.ts` runs in CI and `npm test` (a reader in another process holds the
  database while a tool write and a failure write wait for it), and the real-node cases API-31 and API-32 prove it against a built node; a new
  connection to the application's database goes through `withAppDatabase`.
- The suite reads the node's SQLite files read-only and retries a read that meets a lock. The node's own storage check
  does not wait for a writer, so the suite counts how many reads the node refused and does not treat them as failures.

## Evidence

Test output, logs and screenshots of a ticket go to that ticket's evidence folder, each with a header (command,
commit, environment, date, case). Nothing under `release/`, `dist/` or a kept temp folder is committed.
