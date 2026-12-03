# Lead Radar

Lead Radar is an [AutoByteus](https://github.com/AutoByteus/autobyteus-workspace) application. You give it a company website or a product name. An agent reads the product, searches the public web for people who ask for help with, or complain about, the problem it solves, scores each post as a sales lead, names companies that show a buying signal, and drafts replies for you to approve.

**Nothing is ever posted or sent.** Lead Radar only writes drafts. You approve, edit, reject and copy them, and you decide what to do with them.

## What you get from one search

- **A product profile:** what it does, the problems it solves, the ideal customer and how people describe the pain.
- **Leads:** public posts from the last year, best first. Each has the site, the author and date when known, a link to the post, a short quote, a fit score from 0 to 10 and a one-line reason.
- **Target companies** (up to 5): companies that would use the product and show a buying signal (hiring, a launch, funding), each with a source link.
- **Reply drafts** for the best leads (score 5 or more, up to 5). Each draft ends with an honest disclosure line, for example `disclosure: I'm Ryan and I work on Cal.com`.

Searches and their results are kept on your machine, listed in the app, and open again after AutoByteus restarts.

## Install

You need AutoByteus with **Applications** turned on (Settings → Applications).

- **From the list:** open Settings → Applications. Lead Radar appears under the available applications once the list carries it. Choose **Install**.
- **From a file:** download `lead-radar-<version>.tar.gz` from this repository's Releases page, then choose Settings → Applications → **Install it yourself → From a file**. AutoByteus tells you it has not checked the file, then runs its package checks.

## Set up

Open Lead Radar. Its setup page has two parts.

### 1. The runtime and model of the Lead Finder agent

Lead Radar runs one agent on **your own** runtime and model. It needs a model that can call tools and a way to search the web:

| Runtime | Needs | Web search |
| --- | --- | --- |
| **Codex** (the default, `gpt-5.6-luna`) | A ChatGPT login in AutoByteus | Built in |
| **Claude** | A Claude login in AutoByteus | Built in |
| **AutoByteus** with an API-key model, for example a model from [Nebius Token Factory](https://tokenfactory.nebius.com) added as a custom OpenAI-compatible provider | The provider's key in AutoByteus Settings | Add a search provider (Serper, SerpAPI or Vertex AI Search) in AutoByteus Settings, **or** a Tavily key below |

Without any web search, a search fails at once with a message that names these fixes.

### 2. Lead Radar's settings

| Setting | What it does | Default |
| --- | --- | --- |
| **Your name in the disclosure line** | Used in every draft's disclosure, for example `disclosure: I'm Ryan and I work on Cal.com`. Empty writes `disclosure: I work on <product>`. | empty |
| **Draft tone** | Friendly, Professional or Short | Friendly |
| **Sites to search** | Reddit, Hacker News, Indie Hackers, Stack Overflow, X, LinkedIn, dev.to, Medium. At least one. | all eight |
| **Maximum leads per search** | 1 to 20 | 20 |
| **Tavily API key** (optional) | Lead Radar searches through [Tavily](https://tavily.com) instead of your runtime's own search, and checks quotes against what Tavily returned. | not set |

You can change the settings later in the app's Configure panel. A search keeps the settings it started with; a change affects only the next search. The page shows what a new search will use.

## Use

1. Type a company website or a product name and choose **Find leads**.
2. Watch the stage (reading the product, finding posts, writing drafts). A search takes about 3 to 5 minutes, and you can leave the page open or come back later. **Stop** ends it.
3. Read the leads. Open the source link of any post before you use it.
4. For each draft: **Approve**, **Reject**, **Edit** or **Copy**. The decision is saved.

If nothing is found, the page lists the queries the agent tried and offers **Run again**.

### Quote labels

| Label | Meaning |
| --- | --- |
| *Quote found in the text the search returned* | Tavily search only. The quote is in the text Tavily returned for that page. Still open the source. |
| *Quote not found in the text the search returned* | Tavily search only. The agent's quote is not in what Tavily returned. Check it at the source. |
| *Quote taken from the web search. Confirm it at the source* | The page came from your runtime's own search, which Lead Radar cannot see. Confirm the quote yourself. |

## Limits

- **Time and usage:** about 3 to 5 minutes and roughly 150,000 tokens of your model's quota per search (measured on Codex). Your own subscription or key pays for it.
- **Tavily credits:** Lead Radar searches at advanced depth, which costs 2 Tavily credits per call, about 16 to 24 credits per search. The free plan's 1,000 credits cover roughly 40 to 60 searches a month.
- **A search interrupted by a restart** of AutoByteus or of the app is marked failed with a message; start it again.
- X and LinkedIn pages often return little text to a search, so more of their quotes read "not found". That is honest, not a fault.

## Privacy

- Your **Tavily key** is stored in AutoByteus's encrypted vault. Only Lead Radar's backend can read it, at the moment it calls Tavily. It is never shown on the page, given to the agent, stored in Lead Radar's data, or written to a log. Removing Lead Radar removes the key.
- Searches, leads, drafts and your decisions are stored in the app's own database on your machine.
- The product pages and posts the agent reads go to your chosen runtime and model, and the search queries go to Tavily if you set a key.

## Develop

```bash
npm ci --include=dev      # --include=dev: an environment with NODE_ENV=production skips the devkit otherwise
npm run typecheck
npm test
npm run build             # autobyteus-app pack -> dist/importable-package
npm run validate -- --target package
npm run package:release   # release/lead-radar-<version>.tar.gz and its .sha256
scripts/check_secrets.sh  # no key-like value in the files or the package
```

The design rules are in [DESIGN.md](DESIGN.md). `npm run dev` and `npm start` need an AutoByteus installation (see the devkit's README).

## Licence

No licence has been chosen yet.
