# Design

How Lead Radar is built and the design rules a change here follows. Read it
before designing a change, and during implementation and review. General design
practice is not repeated here.

## Architecture Overview

Lead Radar is an AutoByteus application: a company website or product name goes
in, and public posts by people with the problem the product solves come out,
with scores, target companies and reply drafts the user approves. Nothing is
ever posted.

It is a standalone project built only on the published npm packages
`@autobyteus/application-{sdk-contracts,frontend-sdk,backend-sdk,devkit}`. It
never depends on the AutoByteus source repository.

| Part | Lives in | Owns |
| --- | --- | --- |
| Manifest | `application.json` | Identity, the AGENT slot `leadFinder`, the agent tools (`agentTools`), the user settings (`configurationFields`) |
| Build config | `autobyteus-app.config.mjs` | Source folders and which backend exposures are on (queries, commands, notifications, event handlers) |
| Page | `src/frontend/` | Showing settings, history, a search's progress and results; draft actions. Talks to the backend only through queries, commands and the `search-changed` notification |
| Backend | `src/backend/` | All rules and all writes. `index.ts` composes; `agent-tools/` and the query and command handlers are thin entries; `services/` own the rules; `repositories/` hold SQL only; `domain/` holds types and the platform list; `migrations/` the schema |
| Agent | `src/agents/lead-radar/` | Instructions and default config of the bundled agent that does the search on the user's runtime |

Main flows:

- **Start.** The page calls `startSearch`. Settings are read once and stored on
  the search row, the agent run is started with the search ID as its launch
  request ID, and the launch message is built from the row.
- **Results.** The agent delivers everything through the app tools
  (`submit_profile`, `submit_leads`, `submit_companies`, `submit_drafts`,
  `rank_leads`, `rewrite_drafts`, `report_search_failure`) and the two web tools (`search_tavily`,
  `read_web_page`). Each tool finds its search from the caller's binding, applies
  the rule, writes and notifies the page. Declaring a tool in `application.json`
  does not give it to the agent: the node exposes only the tools the agent's
  `agent-config.json` selects, so a new tool goes in both (`tests/agent/manifest.test.ts`
  keeps the two lists equal).
- **Tavily only.** The Tavily key is required: a search does not start without
  one. The agent has no other web access. The backend calls Tavily and records
  what `search_tavily` returned, so every lead's quote and source are checked
  against it. A page read (`read_web_page`) is not recorded: it feeds the profile
  only.
- **Lifecycle.** A search has work open during its first search (`running`)
  and while the agent works from a chat message or continuation (chat work,
  `chat_work_since`); the tools work only then. At each turn end Lead Radar
  asks AutoByteus to shut the run down if it is idle (`shutDownIfIdle`); only
  when it did does the work end (the first search fails if it is still running;
  chat work is cleared). Every other run end (a failed or stopped run, a lost
  stream, a Stop, the worker start) ends the work too, so nothing stays open.
  The idle shutdown's own end event (`idle_shutdown`) writes nothing. All
  signals of one search run in its queue (`search-work-queue.ts`).
- **Chat.** The page shows the framework's chat panel
  (`@autobyteus/application-frontend-sdk/agent-chat`) for the selected search.
  A message goes through `sendChatMessage`: chat work opens, an ended run is
  reopened with its conversation and followed again, then the message is sent.
  A failed turn goes through `continueChat` in the same search queue. If
  requested, switch the conversation first and stop unless it succeeds. Open
  chat work, reopen when needed, follow the binding and claim the failed turn
  via `continueTurn`. Do not send the original input again. On refusal, close
  only the work this attempt opened: another device may be working already.
  A committed switch survives a refused continuation. A header change sets
  the model for the next input without opening work. Neither path writes the
  configured slot for new searches.
  Lead Radar supplies the panel's step words and shows only the user's sentence
  as the first message. The page notes what the agent changed (new leads, a new
  order, drafts) from its own redraw; the notes are not stored.
- **Delete.** The page calls `deleteSearch` after the user confirms. The
  search's run goes first, through AutoByteus (`agentExecution.delete` stops a
  running one and deletes its binding, run, folder and memory), then the watch
  of its run ends, then the search's rows go in one write transaction, then the
  page is told. A refused run delete leaves the search untouched; rows that fail
  after the run was deleted leave the search listed, and deleting again
  completes. A late run event of a deleted search changes nothing (every status
  write is a conditional `UPDATE`).

## Terminology

The app's words, used the same in code, tables, tools and UI.

| Word | Meaning |
| --- | --- |
| Search | One Lead Radar request. It owns one agent run and its conversation |
| Request | What the user wrote: a website, a product name or a sentence about it (up to 1,000 characters). A 1.1.0 search's target is its request |
| Chat work | The agent works from a message or continuation on the search; open from that request until the run is shut down idle or ends |
| Settings | The user's Lead Radar configuration: tone, disclosure name, platforms, max leads, Tavily key (required) |
| Platform | A site to search (Reddit, Hacker News…). In this app, never the AutoByteus platform |
| Platform group | `discussion` (Reddit, Hacker News, Indie Hackers, Stack Overflow, Quora, X) or `article` (LinkedIn, dev.to, Medium). A `posts` search asks each group on its own, so long articles do not crowd the discussions out |
| Target domain | The product's website domain (from a web address in the request, or from the agent's profile while none is known). Posts and company sources on it are refused |
| Page read | `read_web_page`: one page's text through Tavily, at most 7,000 characters, not recorded |
| Profile | The agent's description of the product |
| Stage | Where a running search is: `reading_product`, `finding_posts` or `writing_drafts`. Derived when reading, not stored |
| Lead | One public post by a person, with source URL, kind, posted date (as the source gives it, or none), quote, score, reason and quote check. Leads are kept in the agent's order (`position`) |
| Lead kind | `asking` \| `complaining` \| `discussing` \| `article` \| `competitor`: what the post is |
| Quote check | `verified` \| `unverified`: whether the quote was found in the title or text Tavily returned for that URL |
| Company | A target company showing a buying signal (`hiring`, `adopting`, `struggling`, `funding`) |
| Draft | A suggested reply to one lead, with a decision (`pending`, `approved`, `rejected`) |
| Disclosure line | The sentence in every draft that says the writer works on the product |
| Tavily query | One `search_tavily` call (scope `posts`, `site`, `news` or `web`) and its results, recorded for quote and source checks |
| Failure kind | Why a search failed; one kind per cause |

## Conventions

- **One owner per rule.** Each rule lives in one service: settings in
  `SearchSettingsService`, Tavily and the key in `TavilySearchService`, results
  in `SearchResultService`, the search state machine in
  `SearchLifecycleService`, deleting a search in `SearchDeletionService`.
  Handlers and the page never repeat a rule.
- **The model never names a search.** App tools identify the search by the
  caller binding, never by an ID the model passes.
- **Settings are fixed per search.** Read the user's configuration only through
  `SearchSettingsService`, and only to start a search or to answer
  `getSettings`. Every later rule reads the search row. A settings change
  affects only new searches.
- **Store what you decide.** Write the target domain, the quote check and the
  failure kind as stored values, never inferred later from missing rows.
- **The Tavily key.** Only `TavilySearchService` calls `resolveSecret`, and only
  for the moment of the request. Never store, log, return or notify the key,
  and never return a Tavily error body to the agent: map errors to fixed
  messages. Tests use a synthetic key and assert it appears in no output.
- **State changes are conditional.** Every write of a search's status is one
  `UPDATE … WHERE status = 'running'`, and chat work is set and cleared with
  `WHERE chat_work_since IS [NOT] NULL`, so concurrent events cannot overwrite a
  finished search. Run events arrive at least once.
- **Tool input limits.** The tool schema can state only types, enums and
  patterns. Lengths and list sizes are refused by the handler, and the tool's
  description states them.
- **Platform list.** `src/backend/domain/platforms.ts` is the only list of the
  sites to search and their domains. The manifest's `platforms` options must
  equal it; a unit test checks this.
- **A busy database waits.** Every connection to `app.sqlite` sets a busy
  timeout, and a transaction that writes takes the write lock first. The
  AutoByteus node itself reads the database on every backend call, so a
  connection that fails at once on `SQLITE_BUSY` breaks calls at random.
- **Schema changes.** The schema lives in numbered SQL files in
  `src/backend/migrations/`. Once a version is released, change the schema only
  with a new numbered file; never edit a released one.
- **Size.** Keep each source file under 500 lines; split by responsibility
  before that.
- **Build.** Use `npm ci --include=dev`: an environment with
  `NODE_ENV=production` otherwise skips the devkit.
- **Release file.** A release asset is `lead-radar-<version>.tar.gz`, made by
  `tar -C dist/importable-package -czf …` and holding exactly
  `applications/lead-radar/`, together with its SHA-256. That is the format the
  AutoByteus Applications listing installs. The listing entry
  (`autobyteus/lead-radar`) is a pull request on
  `AutoByteus/autobyteus-applications`, and its `requires` values must equal
  what the package declares. A new version is a new release file and an entry
  with a higher `version`.

## Design Cases

None yet.
