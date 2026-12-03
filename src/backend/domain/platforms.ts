/** The one list of sites Lead Radar can search: their values, labels and domains. The manifest's options must equal it. */
export const PLATFORMS = [
  { value: "reddit", label: "Reddit", domains: ["reddit.com"] },
  { value: "hackernews", label: "Hacker News", domains: ["news.ycombinator.com"] },
  { value: "indiehackers", label: "Indie Hackers", domains: ["indiehackers.com"] },
  { value: "stackoverflow", label: "Stack Overflow", domains: ["stackoverflow.com"] },
  { value: "x", label: "X", domains: ["x.com", "twitter.com"] },
  { value: "linkedin", label: "LinkedIn", domains: ["linkedin.com"] },
  { value: "devto", label: "dev.to", domains: ["dev.to"] },
  { value: "medium", label: "Medium", domains: ["medium.com"] },
] as const;

export type PlatformValue = (typeof PLATFORMS)[number]["value"];

export const PLATFORM_VALUES: readonly PlatformValue[] = PLATFORMS.map((platform) => platform.value);

export const isPlatformValue = (value: unknown): value is PlatformValue =>
  typeof value === "string" && (PLATFORM_VALUES as readonly string[]).includes(value);

/** The domains of the chosen platforms, in the list's order. */
export const domainsOf = (platforms: readonly PlatformValue[]): string[] =>
  PLATFORMS.filter((platform) => platforms.includes(platform.value)).flatMap((platform) => [...platform.domains]);
