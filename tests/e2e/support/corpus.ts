// NOT UPDATED FOR DESIGN SR-008 (Tavily required, no runtime mode, lead kind, read_web_page): this file still has the SR-006 shape and is rewritten by API/E2E (design Removal Plan). See implementation-handoff.md, IR-006.
// A small, fixed set of fictional public posts. Real Tavily returns this shape; the content is what a lead's quote is
// checked against, so the scripted model copies a quote from here (verified), alters one (unverified) or cites a page
// no search returned (unchecked).
import type { CorpusPost } from "./tavily-stub.js";

export const POSTS: Record<string, CorpusPost> = {
  redditAsk: {
    url: "https://www.reddit.com/r/SaaS/comments/lr0001/anyone_found_a_scheduling_tool_that_does_not_double_book/",
    title: "Anyone found a scheduling tool that does not double book?",
    content:
      "We run a small agency and every week two clients end up booked into the same slot. I need a scheduling tool that checks my calendar before it offers a time. What do you all use?",
  },
  redditPain: {
    url: "https://www.reddit.com/r/startups/comments/lr0002/calendar_ping_pong_is_killing_my_sales_calls/",
    title: "Calendar ping pong is killing my sales calls",
    content:
      "Eight emails to agree on one call. There has to be a better way than sending times back and forth. I would pay for something that lets prospects pick a slot themselves.",
  },
  hnAsk: {
    url: "https://news.ycombinator.com/item?id=900001",
    title: "Ask HN: Self-hosted scheduling for a small team?",
    content:
      "Looking for an open source scheduling link we can host ourselves. Calendly is fine but the per seat price stings for a five person team.",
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
  companyHiring: {
    url: "https://www.indiehackers.com/post/lr0004-we-are-hiring-our-first-customer-success-lead",
    title: "We are hiring our first customer success lead",
    content: "Northwind Studio is hiring its first customer success lead to own onboarding calls for new agencies.",
  },
};

export const ALL_POSTS: CorpusPost[] = Object.values(POSTS);
export const PRODUCT_PAGE: CorpusPost = {
  url: "https://cal.com/",
  title: "Cal.com | Scheduling infrastructure for absolutely everyone",
  content: "Cal.com is open source scheduling software that lets people book time with you without the back and forth.",
};

/** A sentence of a post's content, to copy as a verbatim quote. */
export const quoteOf = (post: CorpusPost, from = 0, words = 14): string => post.content.split(/\s+/).slice(from, from + words).join(" ");
