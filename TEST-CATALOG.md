# Test Catalog

Every test of this repository belongs to one group below. A group is one product feature; its folders hold only its
tests. `others` holds the checks that read the whole code base and runs on every ticket. TESTING.md ("Choosing The
Path", "Using The Test Catalog") says how a ticket uses this catalog and where each role records its plan.

## How to use

- **Pick groups.** Read the ticket's requirements and design, then this catalog. Pick every group whose feature the
  change touches, and every group that "Changes that reach other features" names for this kind of change. Then search
  all tests for every name the change removes or renames and every changed owner; a test the search finds is a
  candidate whatever its group.
- **Their tests.** A group's folder lines are its test files. The layer folder at the start of each path gives the
  command that runs it (TESTING.md "Test Layers"): `tests/<group>/` runs in `npm test`, `tests/e2e/<group>/` in the
  gated real-node suites.
- **Keep it true.** The catalog's check (`tests/others/test-catalog.test.ts`, run by `npm test` and CI) refuses a test
  file that no folder line covers, and every malformed line or group. A new test goes into its group's folder, with a
  name that says what it proves; a new feature gets a new group in the same ticket.

**A test file** is any file named `*.test.*` or `*.spec.*` (`js`, `jsx`, `ts`, `tsx`, `mjs`, `mts`), outside
`tickets/`, `node_modules/`, dot-folders and `dist/`, `release/`.

**The format** of each group, under `## Groups`:

```markdown
### `<id>`: <title>
- Proves: <what its tests prove>
- Needed when: <which changes need it>
- Code: <where the feature's code lives>
- Folders:
  - `<repository-relative folder>/`
```

- A group id holds only `a-z`, `0-9` and `-`, and is unique. Every group has at least one folder line.
- A folder line names an existing folder, ending in `/`, and covers every test file under it, sub-folders included. All
  of those tests belong to its group, and it covers at least one.
- **Lines never nest.** A folder whose sub-folders hold tests of different groups gets no line and keeps no test file of
  its own: its tests sit in one sub-folder per group (`<folder>/<group>/`). A test added straight into such a folder
  is refused by the check; move it into its group's sub-folder, or into a folder with a line.

## Changes that reach other features

Most changes need only their own feature's groups. These kinds of change also reach the
groups listed, because tests there build, assert or read the changed thing:

1. **The search state machine, run events or the work queue** (`search-lifecycle-service.ts`,
   `search-run-monitor.ts`, `search-work-queue.ts`): `lifecycle`, `start`, `results`, `tavily`, `chat`,
   `deletion`, `real-node`.
2. **The fake context or the sample results** (`tests/support/`): every group with a folder under `tests/`
   outside `tests/e2e/`.
3. **The real-node harness** (`tests/e2e/support/`): `real-node`, `page`, `deletion`, `database`.
4. **The schema, a migration or a repository**: `database`, and every group whose service reads or writes the
   changed table.
5. **A tool, its schema or description, or the tool lists** (`application.json` `agentTools`,
   `agent-config.json`, `agent-tools/`): `agent`, the group whose rule the tool applies, `real-node`, and a live
   run (TESTING.md "Choosing The Layer").
6. **The settings** (`configurationFields`, `SearchSettingsService`): `start`, `tavily`, `page`, `real-node`.
7. **A behavior removed or replaced** (a limit, a refusal, a failure kind, a status, a default, the shape of a
   field): every group with a test that asserts the old behavior.

## Groups

### `start`: Settings and starting a search
- Proves: The settings are read once and stored on the search, so a search keeps the settings it started with; the launch message is built from the search row; a search does not start without the Tavily key, and a refused start writes no row.
- Needed when: Changes to the settings, starting a search, the launch message or the domain types.
- Code: `src/backend/services/search-settings-service.ts`; `src/backend/services/search-launch-service.ts`; `src/backend/domain/`
- Folders:
  - `tests/start/`

### `results`: Results the agent submits
- Proves: Which profile, leads, companies and drafts are accepted when, the ranking and rewritten drafts, the lead limit and the posts-result rule, the quote check against what Tavily returned, a search's read and the user's draft decisions.
- Needed when: Changes to a result tool's rule, the quote check, the read of a search or the draft decisions.
- Code: `src/backend/services/search-result-service.ts`; `src/backend/services/company-result-service.ts`; `src/backend/services/quote-matcher.ts`; `src/backend/services/search-read-service.ts`; `src/backend/services/draft-decision-service.ts`; `src/backend/services/draft-rules.ts`; `src/backend/agent-tools/`
- Folders:
  - `tests/results/`

### `tavily`: Tavily search and page reads
- Proves: The Tavily client at its I/O boundary (the key's handling, errors mapped to fixed messages) and `search_tavily` and `read_web_page`: the request for each scope and what is recorded. Also the live check's test-vault key reader and its refusals.
- Needed when: Changes to the Tavily client, the two web tools, what a search records of them, or the live check's key source.
- Code: `src/backend/services/tavily-client.ts`; `src/backend/services/tavily-search-service.ts`; `src/backend/agent-tools/search-tavily.ts`; `src/backend/agent-tools/read-web-page.ts`; `tests/e2e/support/test-vault-key.ts`
- Folders:
  - `tests/tavily/`

### `lifecycle`: A search's lifecycle
- Proves: Starting a search's run, the failure rules, startup recovery, the run-end rules for stream signals and run events, chat work and the idle shutdown, and the per-search queue.
- Needed when: Changes to the search state machine, run events, the idle shutdown or the work queue.
- Code: `src/backend/services/search-lifecycle-service.ts`; `src/backend/services/search-run-monitor.ts`; `src/backend/services/search-work-queue.ts`; `src/backend/event-handlers/`
- Folders:
  - `tests/lifecycle/`

### `chat`: Chatting with a search
- Proves: `sendChatMessage` (chat work opens, an ended run is reopened with its conversation, then the message is sent), the chat's first message, the panel's step words, the conversation Lead Radar gives the panel and the notes about what the agent changed.
- Needed when: Changes to the chat service or the page's chat panel and its notes.
- Code: `src/backend/services/search-chat-service.ts`; `src/frontend/search-chat.ts`; `src/frontend/change-notes.ts`
- Folders:
  - `tests/chat/`

### `deletion`: Deleting a search
- Proves: The search's run is deleted first, then its rows in one write transaction; a refused run delete leaves the search untouched and deleting again completes; on a real node, everything the node removes for every state a search can be in, and what the user sees of a working search's run.
- Needed when: Changes to deleting a search or to what a search's run leaves on the node.
- Code: `src/backend/services/search-deletion-service.ts`
- Folders:
  - `tests/deletion/`
  - `tests/e2e/deletion/`

### `database`: The database, its schema and upgrades
- Proves: Writes wait for a reader in another process (the busy timeout and the write lock), migration 002 on a 1.1.0 database, and a 1.1.0 search after the upgrade on a real node.
- Needed when: Changes to the schema, a migration, a repository or how the backend opens the database.
- Code: `src/backend/repositories/`; `src/backend/migrations/`
- Folders:
  - `tests/database/`
  - `tests/e2e/database/`

### `page`: The page
- Proves: The page's styles; Lead Radar in Studio's web frontend and on a paired phone against a real node (setup page, Configure panel, results, drafts, chat).
- Needed when: Changes to the page, its renderers or its styles, or to what the page reads from the backend.
- Code: `src/frontend/`
- Folders:
  - `tests/page/`
  - `tests/e2e/page/`

### `agent`: The agent and the manifest
- Proves: The agent's instructions (the agent decides which posts to deliver; the first search's end ends that turn only), the manifest against the code, the tool lists equal to `agent-config.json`, and the platforms.
- Needed when: Changes to the agent's instructions or config, `application.json`, a tool's declaration or the platform list.
- Code: `application.json`; `src/agents/lead-radar/`; `src/backend/domain/platforms.ts`
- Folders:
  - `tests/agent/`

### `real-node`: Lead Radar on a real AutoByteus node
- Proves: What only a node proves: import of the release file, configuration and vault, the application's own worker, the native runtime calling the tools, the Tavily key required, failures, Stop, restarts, long runs, database contention, and the byte search for the key.
- Needed when: A change to anything the framework does between the application and the user or the agent, as TESTING.md "Choosing The Layer" says: a tool handler or its binding, run events and the lifecycle, the settings or the key's path, a database connection, `application.json`, the release file.
- Code: The whole backend as the node runs it: `src/backend/`; `application.json`
- Folders:
  - `tests/e2e/real-node/`

### `others`: Others (always run)
- Proves: The secret gate fails on every key format, and the catalog's check: every test file sits under exactly one folder line and every line and group is well formed.
- Needed when: Every ticket.
- Code: `scripts/check_secrets.sh`; `TEST-CATALOG.md`; `tests/others/test-catalog.ts`
- Folders:
  - `tests/others/`
