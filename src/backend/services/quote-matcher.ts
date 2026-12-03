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

/** The same page under one spelling: lower-case scheme and host, no fragment, no trailing "/". */
export const normalizeUrl = (url: string): string => {
  try {
    const parsed = new URL(url.trim());
    const path = parsed.pathname.replace(/\/+$/, "");
    return `${parsed.protocol}//${parsed.host}${path}${parsed.search}`;
  } catch {
    return url.trim();
  }
};
