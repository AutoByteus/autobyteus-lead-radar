/** `discussion` sites are where people ask and complain; `article` sites are long-form (the hack day's two source groups). */
export type PlatformGroup = "discussion" | "article";

/** The one list of sites Lead Radar can search: their values, labels, groups and domains. The manifest's options must equal it. */
export const PLATFORMS = [
  { value: "reddit", label: "Reddit", group: "discussion", domains: ["reddit.com"] },
  { value: "hackernews", label: "Hacker News", group: "discussion", domains: ["news.ycombinator.com"] },
  { value: "indiehackers", label: "Indie Hackers", group: "discussion", domains: ["indiehackers.com"] },
  { value: "stackoverflow", label: "Stack Overflow", group: "discussion", domains: ["stackoverflow.com"] },
  { value: "quora", label: "Quora", group: "discussion", domains: ["quora.com"] },
  { value: "x", label: "X", group: "discussion", domains: ["x.com", "twitter.com"] },
  { value: "linkedin", label: "LinkedIn", group: "article", domains: ["linkedin.com"] },
  { value: "devto", label: "dev.to", group: "article", domains: ["dev.to"] },
  { value: "medium", label: "Medium", group: "article", domains: ["medium.com"] },
] as const;

export type PlatformValue = (typeof PLATFORMS)[number]["value"];

export const PLATFORM_VALUES: readonly PlatformValue[] = PLATFORMS.map((platform) => platform.value);

export const isPlatformValue = (value: unknown): value is PlatformValue =>
  typeof value === "string" && (PLATFORM_VALUES as readonly string[]).includes(value);

/** The domains of the chosen platforms, in the list's order; only one group when `group` is given. */
export const domainsOf = (platforms: readonly PlatformValue[], group?: PlatformGroup): string[] =>
  PLATFORMS.filter((platform) => platforms.includes(platform.value) && (!group || platform.group === group)).flatMap(
    (platform) => [...platform.domains],
  );
