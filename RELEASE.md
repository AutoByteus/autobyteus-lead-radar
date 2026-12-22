# Release Guide

How a verified change in this repository is finalized and released. Read it before merging into `main`, tagging or publishing. It holds what is specific to this repository; one release's runs and results belong in the ticket's release report.

## Finalization Target

- Remote `origin` = `https://github.com/AutoByteus/autobyteus-lead-radar` (**private** until the first release is decided; the repository's visibility is the user's decision, see Release Decision), branch `main`. Work happens on a ticket branch (`codex/<ticket>`) and reaches `main` by a fast-forward or a merge that the delivery step makes; never force-push `main`, never rewrite its history.
- Stage explicit paths (`git add <paths>`), never `git add -A` or `git commit -a`. Commit messages end with the co-author line the working agent is given.
- Before every push run `scripts/check_secrets.sh` (tracked files and the built package). It prints the file and the pattern, never the value. A hit blocks the push. Never commit `.env*`, key files, `node_modules/`, `dist/`, `release/` or `.autobyteus/` (`.gitignore` holds them).
- File names must check out on Linux, macOS and Windows: no `< > : " | ? * \`, no trailing dot or space, no Windows device names (`con`, `prn`, `aux`, `nul`, `com1`–`com9`, `lpt1`–`lpt9`), no two paths that differ only in case:

  ```
  git ls-files | grep -Ei '[<>:"|?*\\]|[ .]$|(^|/)(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|/|$)'   # must print nothing
  git ls-files | tr 'A-Z' 'a-z' | sort | uniq -d                                                      # must print nothing
  ```

## Release Decision

- Releases carry **semantic versions**, set in `package.json` (`application.json` has no version field; the release file's name comes from `package.json`). A version with a hyphen (`1.0.0-beta.1`) is published as a pre-release.
- A release is cut only when the user (Ryan) says so. Before it, **one real search with a real Tavily key** must pass, because the application cannot work without a Tavily key (the real-Tavily gate of the ticket's DEC-021: `tests/e2e/live/live-full-run.ts … real`, see TESTING.md). Only run it with the founder's approval, using `test.tavily.api-key` from the AutoByteus test vault selected by `AUTOBYTEUS_TEST_VAULT`: the HTTPS address of the test sharing node, whose owner chooses the key in Settings → Key Vault (TESTING.md). A `vault-stub` run checks that path with a placeholder, not the real service, and does not satisfy this gate. Until it has passed, neither the README nor the release notes may state a lead count; until a Claude login has been tested they may not say Claude runs were tested, and they may not name Nebius as tested. The licence is Apache-2.0 (`LICENSE`; `package.json` says the same). The repository stays private until the user makes it public.
- A release does not change what an installed application is until its owner installs the new file.

## Checks Before Tagging

Run on the commit to release, from a fresh clone (`TESTING.md`, "Fresh-Start Build"):

1. `npm ci --include=dev`, `npm run typecheck`, `npm test` (all pass; read the skipped count in the summary), `npm run build`, `npm run validate -- --target package`, `npm run package:release`.
2. `scripts/check_secrets.sh`, and the file-name checks above. A gitleaks scan of the whole history reports three `generic-api-key` hits on synthetic test-fixture constants, at the paths they were committed at (`tests/secret-gate.test.ts`, `tests/support/fake-app-context.ts`, `tests/tavily.test.ts`; the two test files are now `tests/others/secret-gate.test.ts` and `tests/tavily/tavily.test.ts`); read each finding's line before treating a new hit as the same.
3. For a change under `src/backend/` or `application.json`: the real-node suite and the live runs `TESTING.md` names, against a server built from the AutoByteus branch the release targets.
4. `sha256sum -c release/lead-radar-<version>.tar.gz.sha256` and `tar -tzf release/lead-radar-<version>.tar.gz`: only `applications/lead-radar/` and plain files at the root (the devkit's `README.md` and `LICENSE`, which `scripts/package-release.mjs` adds: Apache-2.0 asks that every copy carries it) are inside; `tar -tzf` shows `./LICENSE`.

## Cutting The Release

There is no release workflow yet; the file is made locally and published with the GitHub CLI.

1. On the commit to release (on `main`), set `version` in `package.json` (`npm version --no-git-tag-version <version>` edits the file and the lockfile without tagging), commit it, and run the checks above.
2. Tag it: `git tag v<version>` and `git push origin v<version>`. The tag must equal `package.json`'s version. Never move or delete a published tag; fix forward with the next version.
3. `gh release create v<version> release/lead-radar-<version>.tar.gz release/lead-radar-<version>.tar.gz.sha256 --notes-file <release notes>` (add `--prerelease` for a hyphenated version). The release file's sha256 is not reproducible across builds (entry times differ; the contents are identical), so publish the file you checked and never rebuild it afterwards.
4. The first release is followed by a listing entry `autobyteus/lead-radar` as a pull request on `AutoByteus/autobyteus-applications` (its `packageUrl` is the release asset, its SHA-256 the `.sha256` file's value, its `requires` values equal to what the package declares); open it as a draft until the owner's check has passed. The listing's own checks and signing are the maintainers'.

## Watching The Rollout

- The release page shows both assets; the checksum says OK; the listing's checks (when an entry exists) download the package and pass.
- On a clean AutoByteus node with Applications on: install the file (Settings → Applications → Install it yourself → From a file, or from the list once the entry is released), open Lead Radar, check that **Find leads** stays off until the Tavily key is saved, then run one search (`TESTING.md`, "Environments, Credentials And Data").

## Recovery And Rollback

- A failed publish step leaves no release: fix the cause, delete the tag (`git push origin :refs/tags/v<version>` and `git tag -d v<version>`) only while no release exists, and tag again. A release that is out is not edited: publish the next version.
- Rollback for a user is installing the previous version's file over it. Searches, leads and drafts are kept in the application's own database; a released schema is never edited, a change is a new numbered migration (`DESIGN.md`, "Schema changes"), so an older file cannot read what a newer one wrote.

## Workflow Reference

- `.github/workflows/check.yml`: every push and pull request: `npm ci --include=dev`, typecheck, `npm test`, `npm run build`, `npm run validate -- --target package`, `npm run package:release`, `scripts/check_secrets.sh`. It does not run the real-node suite (it needs a built AutoByteus server and a Codex login) or any live run.
