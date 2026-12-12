// A small, fixed set of fictional public posts. Real Tavily returns this shape; the content is what a lead's quote is
// checked against, so the scripted model copies a quote from here (verified) or alters one (unverified). A lead may
// cite only a url one of the search's `posts` queries returned, and only when a result for it does not name the product.
import type { CorpusPost } from "./tavily-stub.js";

const DAY_MS = 86_400_000;
/** A date `days` before the run, in the two forms Tavily's `published_date` takes (ISO and an RFC 1123 string). */
export const daysAgoIso = (days: number): string => new Date(Date.now() - days * DAY_MS).toISOString();
export const daysAgoRfc = (days: number): string => new Date(Date.now() - days * DAY_MS).toUTCString();
/** The `YYYY-MM-DD` Lead Radar gives the agent for such a date. */
export const dayOf = (days: number): string => new Date(Date.now() - days * DAY_MS).toISOString().slice(0, 10);
/**
 * The posts' ages (autobyteus-789): two recent posts, one older than six months, one older than twelve months, and
 * posts the source gives no date for (the medium tutorial, the X post and the others).
 */
export const POST_AGE_DAYS = { redditAsk: 12, redditPain: 40, hnAsk: 230, indieAsk: 400 } as const;

export const POSTS: Record<string, CorpusPost> = {
  redditAsk: {
    url: "https://www.reddit.com/r/SaaS/comments/lr0001/anyone_found_a_scheduling_tool_that_does_not_double_book/",
    title: "Anyone found a scheduling tool that does not double book?",
    content:
      "We run a small agency and every week two clients end up booked into the same slot. I need a scheduling tool that checks my calendar before it offers a time. What do you all use?",
    publishedDate: daysAgoIso(POST_AGE_DAYS.redditAsk),
  },
  redditPain: {
    url: "https://www.reddit.com/r/startups/comments/lr0002/calendar_ping_pong_is_killing_my_sales_calls/",
    title: "Calendar ping pong is killing my sales calls",
    content:
      "Eight emails to agree on one call. There has to be a better way than sending times back and forth. I would pay for something that lets prospects pick a slot themselves.",
    publishedDate: daysAgoRfc(POST_AGE_DAYS.redditPain),
  },
  hnAsk: {
    url: "https://news.ycombinator.com/item?id=900001",
    title: "Ask HN: Self-hosted scheduling for a small team?",
    content:
      "Looking for an open source scheduling link we can host ourselves. Calendly is fine but the per seat price stings for a five person team.",
    publishedDate: daysAgoIso(POST_AGE_DAYS.hnAsk),
  },
  hnArticle: {
    url: "https://news.ycombinator.com/item?id=900002",
    title: "Show HN: A scheduling comparison table",
    content: "A comparison of six scheduling tools by price, calendar support and self hosting.",
  },
  indieAsk: {
    url: "https://www.indiehackers.com/post/lr0003-how-do-you-handle-booking-for-coaching-calls",
    title: "How do you handle booking for coaching calls?",
    content:
      "I coach founders and book twelve calls a week by hand. Looking for a booking page that takes payment and syncs to Google Calendar.",
    publishedDate: daysAgoIso(POST_AGE_DAYS.indieAsk),
  },
  mediumTutorial: {
    url: "https://medium.com/@someone/how-to-set-up-a-booking-page-5a5a5a",
    title: "How to set up a booking page in ten minutes",
    content: "A tutorial on setting up a booking page, with screenshots and tips on time zones.",
  },
  xPost: {
    url: "https://x.com/someone/status/1700000000000000001",
    title: "someone on X",
    content: "scheduling links that cannot see my real calendar are useless",
  },
  /** A post that names the product: a lead from it is refused ("already names the product"). */
  namesProduct: {
    url: "https://www.reddit.com/r/SaaS/comments/lr0005/we_moved_our_booking_to_cal_com/",
    title: "We moved our booking to Cal.com",
    content: "After a month with Cal.com our no-shows dropped. Happy to share how we set it up.",
  },
  /** A page on the product's own site: a lead or a company source on it is refused ("the product's own site"). */
  ownSitePricing: {
    url: "https://cal.com/pricing",
    title: "Pricing | Cal.com",
    content: "Cal.com is free for individuals. Teams pay per seat.",
  },
  /** A post on a discussion site, found only by a `news` or `web` search: a company source. */
  companyHiring: {
    url: "https://www.indiehackers.com/post/lr0004-we-are-hiring-our-first-customer-success-lead",
    title: "We are hiring our first customer success lead",
    content: "Northwind Studio is hiring its first customer success lead to own onboarding calls for new agencies.",
  },
};

export const PRODUCT_PAGE: CorpusPost = {
  url: "https://cal.com/",
  title: "Cal.com | Scheduling infrastructure for absolutely everyone",
  content: "Cal.com is open source scheduling software that lets people book time with you without the back and forth.",
};

/** Everything the stand-in can return: the posts and the product's own home page (a `site` search and a page read find it). */
export const ALL_POSTS: CorpusPost[] = [...Object.values(POSTS), PRODUCT_PAGE];

/** A sentence of a post's content, to copy as a verbatim quote. */
export const quoteOf = (post: CorpusPost, from = 0, words = 14): string => post.content.split(/\s+/).slice(from, from + words).join(" ");
