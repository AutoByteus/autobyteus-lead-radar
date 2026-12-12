// A lead's age as the page shows it (DC-L03): in words, with the exact date for the tooltip.

const DAY_MILLISECONDS = 86_400_000;
const OLD_AFTER_DAYS = 182;

/** A date the page can place: `YYYY-MM-DD` (new rows), or a 1.1.0 row's text that starts with one. */
const DATE_PREFIX = /^(\d{4})-(\d{2})-(\d{2})/;

/**
 * A post's age in calendar days, in words ("3 days ago", "5 months ago"), with the exact date for the tooltip (DC-L03).
 * Older than six months is `old` (shown in amber). Null when the date is unknown ("Date unknown" is a normal state).
 */
export const postAge = (postedAt: string | null, now: number): { text: string; exact: string; old: boolean } | null => {
  const parts = postedAt ? DATE_PREFIX.exec(postedAt) : null;
  if (!parts) return null;
  const [year, month, day] = parts.slice(1).map(Number) as [number, number, number];
  const posted = new Date(year, month - 1, day);
  const today = new Date(now);
  const startOfToday = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  const days = Math.max(0, Math.round((startOfToday.getTime() - posted.getTime()) / DAY_MILLISECONDS));
  const months = Math.floor(days / 30.4);
  const text =
    days === 0 ? "Today"
    : days === 1 ? "Yesterday"
    : days < 14 ? `${days} days ago`
    : days < 60 ? `${Math.floor(days / 7)} weeks ago`
    : months < 12 ? `${months} months ago`
    : "Over a year ago";
  return { text, exact: posted.toLocaleDateString("en-US", { day: "numeric", month: "long", year: "numeric" }), old: days > OLD_AFTER_DAYS };
};
