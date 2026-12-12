/** Pure functions that check a model's quote against text Lead Radar saw (the hack-day rule). */

const MIN_QUOTE_LENGTH = 8;

/** Lower-cases, drops quote marks and markdown marks, turns ellipses into spaces and collapses whitespace. */
export const normalizeText = (text: string): string =>
  String(text ?? "")
    .toLowerCase()
    .replace(/[‘’“”"'`]/g, "")
    .replace(/…|\.\.\./g, " ")
    .replace(/[*_#>[\]()]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

/**
 * True when the quote is in the content, or when a quote joined with "…" has every part (of at least 8 characters)
 * in the content. A quote shorter than 8 characters is never found.
 */
export const quoteFound = (quote: string, content: string): boolean => {
  const wanted = normalizeText(quote);
  if (wanted.length < MIN_QUOTE_LENGTH) return false;
  const haystack = normalizeText(content);
  if (haystack.includes(wanted)) return true;
  const parts = String(quote)
    .split(/…|\.\.\./)
    .map(normalizeText)
    .filter((part) => part.length >= MIN_QUOTE_LENGTH);
  return parts.length > 1 && parts.every((part) => haystack.includes(part));
};

/**
 * The same page under one spelling: lower-case scheme and host, no `www.`, no fragment, no trailing "/". The query
 * string is kept: it is part of the page's identity (a Hacker News `item?id=N`). The hack day's `normalizeUrl` dropped
 * it, which merged every Hacker News item; that is deliberately not ported.
 */
export const normalizeUrl = (url: string): string => {
  try {
    const parsed = new URL(url.trim());
    const path = parsed.pathname.replace(/\/+$/, "");
    return `${parsed.protocol}//${parsed.host.replace(/^www\./, "")}${path}${parsed.search}`;
  } catch {
    return url.trim();
  }
};

const BARE_DOMAIN = /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}(?:[/?#]\S*)?$/i;

/**
 * The first web address in the user's sentence (autobyteus-789, REQ-001): a word with an `http(s)://` scheme, or a bare
 * `name.tld` (`cal.com`, `cal.com/pricing`), with the punctuation around it dropped; null when it names none.
 */
export const websiteIn = (sentence: string): string | null => {
  for (const word of sentence.split(/\s+/)) {
    const candidate = word.replace(/^[("'“‘<[]+/, "").replace(/[)"'”’>\].,;:!?]+$/, "");
    if (/^https?:\/\/\S+$/i.test(candidate) || BARE_DOMAIN.test(candidate)) return candidate;
  }
  return null;
};

/** The domain of a URL or a bare `name.tld`, lower-case and without `www.`; null when there is none. */
export const domainOf = (urlOrDomain: string): string | null => {
  const text = urlOrDomain.trim();
  try {
    const parsed = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`);
    const host = parsed.hostname.replace(/^www\./, "");
    return host.includes(".") ? host : null;
  } catch {
    return null;
  }
};

/** True when the URL is on the domain or on one of its subdomains. */
export const isOnDomain = (url: string, domain: string): boolean => {
  const host = domainOf(url);
  return host !== null && (host === domain || host.endsWith(`.${domain}`));
};

const MIN_PRODUCT_NAME_LENGTH = 4;
const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Whether the text names the product as a whole word, any case. Names under 4 characters never match. */
export const namesProduct = (text: string, productName: string): boolean => {
  const name = productName.trim();
  if (name.length < MIN_PRODUCT_NAME_LENGTH) return false;
  return new RegExp(`(?<![\\w])${escapeRegExp(name)}(?![\\w])`, "i").test(text);
};
