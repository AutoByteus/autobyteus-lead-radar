import type { LeadInput, SearchProfile } from "../../src/backend/domain/lead-radar-model.js";

export const profile: SearchProfile = {
  productName: "Cal.com",
  summary: "Open scheduling infrastructure.",
  problems: ["Back-and-forth to find a meeting time"],
  idealCustomer: "Small teams and freelancers",
  painPhrases: ["I still schedule by hand"],
};

export const lead = (n: number, score: number, extra: Partial<LeadInput> = {}): LeadInput => ({
  url: `https://www.reddit.com/r/smallbusiness/comments/post${n}/`,
  platform: "Reddit",
  title: `Post ${n}`,
  quote: `quote ${n}`,
  score,
  reason: `reason ${n}`,
  ...extra,
});

export const leadList = (scores: number[]): LeadInput[] => scores.map((score, index) => lead(index + 1, score));
