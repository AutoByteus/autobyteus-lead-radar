# Lead Radar

Lead Radar is an [AutoByteus](https://github.com/AutoByteus/autobyteus-workspace) application. You write your website or product, and anything the agent should pay attention to. An agent reads the product, searches the public web through [Tavily](https://tavily.com) for people who ask for help with, discuss or complain about the problem it solves, scores each post as a sales lead, names companies that show a buying signal, and drafts replies for you to approve. **Lead Radar needs a Tavily API key** (a free one is enough to start).

**Nothing is ever posted or sent.** Lead Radar only writes drafts. You approve, edit, reject and copy them, and you decide what to do with them.

## What you get from one search

- **A product profile:** what it does, the problems it solves, the ideal customer and how people describe the pain.
- **Leads:** public posts in the agent's order. The agent is instructed to leave out posts older than a year and favor recent, relevant posts. Check the source before replying: the model can miss a date or include an older post. Each lead shows the site, the author, how long ago it was posted when the agent supplies a date ("Date unknown" otherwise), a link to the post, what kind of post it is (asking, complaining, discussing, an article or a competitor), a short quote, a fit score from 0 to 10 and a one-line reason.
- **Target companies** (up to 5): companies that would use the product and show a buying signal (hiring, adopting a tool, struggling with the problem, funding), each with a source link.
- **Reply drafts** for the best leads (score 5 or more, up to 5). Each draft ends with an honest disclosure line, for example `disclosure: I'm Ryan and I work on Cal.com`.

Searches and their results are kept on your machine, listed in the app, and open again after AutoByteus restarts.

Use the **chat button** (the speech bubble at the bottom right) to ask for more leads, another order, other drafts or why a lead is ranked where it is. The results update as it works.

## Install

Lead Radar 1.4.0 requires **AutoByteus v1.5.16-beta.7 or a later node with frontend SDK contract 7**. On a new node, turn on **Applications** in **Server Settings**, then open Settings → Applications. If your node runs in Docker, install from the desktop app connected to that node (the phone web cannot open these settings).

If you use Lead Radar 1.1.0, update it to 1.4.0 when you upgrade AutoByteus to contract 7. Your existing searches, drafts and decisions are kept. Version 1.1.0 will not load on the new node.

- **From the list:** open Settings → Applications. Lead Radar appears under the available applications once the list carries it. Choose **Install**.
- **From a file:** download `lead-radar-<version>.tar.gz` from this repository's Releases page, then choose Settings → Applications → **Install it yourself → From a file**. AutoByteus tells you it has not checked the file, then runs its package checks.

## Set up

Open Lead Radar. Its setup page has two parts.

### 1. The runtime and model of the Lead Finder agent

Lead Radar runs one agent on **your own** runtime and model. It needs a model that can call tools. It does not use the runtime's built-in web search: all web access goes through Tavily.

| Runtime | Needs |
| --- | --- |
| **Codex** (the default, `gpt-5.6-luna`) | A ChatGPT login in AutoByteus |
| **Claude** | A Claude login in AutoByteus |
| **AutoByteus** with an API-key model, for example a model from [Nebius Token Factory](https://tokenfactory.nebius.com) added as a custom OpenAI-compatible provider | The provider's key in AutoByteus Settings |

### 2. Your Tavily API key (required)

1. Create a free account at [tavily.com](https://tavily.com) and copy your API key from its dashboard.
2. In Lead Radar's settings (the Configure panel), paste it into **Tavily API key** and save.

The key is stored in AutoByteus's encrypted vault. Until it is set, **Find leads** is off and the page says why. The free plan gives 1,000 credits a month. One search uses about **20 to 30 Tavily credits**, so the free plan covers roughly 35 to 50 searches a month.

### 3. Lead Radar's settings

| Setting | What it does | Default |
| --- | --- | --- |
| **Tavily API key** (required) | Lead Radar searches the web through Tavily with it. | not set |
| **Your name in the disclosure line** | Used in every draft's disclosure, for example `disclosure: I'm Ryan and I work on Cal.com`. Empty writes `disclosure: I work on <product>`. | empty |
| **Draft tone** | Friendly, Professional or Short | Friendly |
| **Sites to search** | Reddit, Hacker News, Indie Hackers, Stack Overflow, Quora, X, LinkedIn, dev.to, Medium. At least one. | all nine |
| **Maximum leads per search** | 1 to 20 | 20 |

You can change the settings later in the app's Configure panel. A search keeps the settings it started with; a change affects only the next search. The page shows what a new search will use.

## Use

1. Write your website or product name, and anything the agent should pay attention to (for example `cal.com, focus on small agencies`), up to 1,000 characters. **Enter** or **Find leads** starts; **Shift+Enter** adds a line.
2. Watch the stage (reading the product, finding posts, writing drafts). A search takes about 3 to 5 minutes, and you can leave the page open or come back later. **Stop** ends it and keeps what was found.
3. Read the leads. Open the source link of any post before you use it.
4. For each draft: **Approve**, **Reject**, **Edit** or **Copy**. The decision is saved.

If nothing is found, the page lists the queries the agent tried and offers **Run again**.

### The chat

The **chat button** (the speech bubble at the bottom right) opens the chat of the search you are looking at (one chat per search). Its first message is your sentence. Ask it to find more leads (for example "Find 5 more from the last month"), to order the leads another way, to rewrite drafts or to explain a lead. While it works, the search reads **Working** and the chat shows each step; new leads are added after the others, and a note in the chat with **Show** takes you to what changed. A rewritten draft waits for your decision again. Use **Stop** in the chat to stop the agent without losing what it found. To search for another product, use the search box: the chat stays with its search.

On **AutoByteus 1.5.20-beta.11 or later**, with the **Voice Input** extension on, the chat box has a microphone: click it, speak and click **Stop**. The words are added to the box for you to check, edit and send; dictation never sends a message. It works in the desktop app and in the AutoByteus phone app. Lead Radar itself never gets the microphone or the audio.

On **AutoByteus 1.5.18-beta.1 or later**, you can change the model for this search from the chat header while the agent is idle. No message is sent until you type one. Your choice stays with this chat. It does not change **Configure** or the model for a new search.

If a turn fails, **Continue** asks the agent to carry on without resending your question. At a usage limit, wait for the reset or choose **Switch model** and then **Switch and continue**. The picker offers models that can run now. If another device continues first, you do not start a second turn.

The chat also works for searches made by Lead Radar 1.1.0. Older contract-7 nodes keep the **Try again** action and do not show model switching.

**Delete** removes a search you no longer want, in any state, after you confirm: its leads, drafts and companies, and the
agent's run in AutoByteus (a running search is stopped first). It cannot be undone. If AutoByteus cannot delete the run
yet, the search stays as it was and the page says why.

### Quote labels

| Label | Meaning |
| --- | --- |
| *Quote found in the text the search returned* | The quote is in the title or text Tavily returned for that page. Still open the source. |
| *Quote not found in the text the search returned* | The agent's quote is not in what Tavily returned. Check it at the source. |

## Limits

- **Time and usage:** about 3 to 5 minutes and roughly 150,000 tokens of your model's quota per search (measured on Codex). Your own subscription or key pays for it.
- **Tavily credits:** the post searches run at Tavily's advanced depth, which costs 2 credits per request, so one search uses about 20 to 30 credits. The free plan's 1,000 credits cover roughly 35 to 50 searches a month. If your credits run out, the search stops with a message that says so.
- **No other web search:** if Tavily refuses your key, the search stops and asks you to replace it. Lead Radar never falls back to your runtime's built-in search.
- **A search interrupted by a restart** of AutoByteus or of the app is marked failed with a message; start it again.
- X and LinkedIn results often carry little text, so more of their quotes read "not found". That is honest, not a fault.

## Privacy

- Your **Tavily key** is stored in AutoByteus's encrypted vault. Only Lead Radar's backend can read it, at the moment it calls Tavily. It is never shown on the page, given to the agent, stored in Lead Radar's data, or written to a log. Removing Lead Radar removes the key.
- Searches, leads, drafts and your decisions are stored in the app's own database on your machine.
- The product pages and posts the agent reads go to your chosen runtime and model, and the search queries and page addresses go to Tavily.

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

Lead Radar is free and open source under the [Apache License 2.0](LICENSE). You pay only for your own Tavily searches (a free tier is available) and your own model provider.
