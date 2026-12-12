import type { SearchSettings } from "../domain/lead-radar-model.js";

/**
 * The disclosure rules every draft text follows, written or rewritten: a line with the word "disclosure", naming the
 * search's disclosure name when it has one. The first refusal, or null.
 */
export const disclosureRefusal = (texts: readonly string[], settings: Pick<SearchSettings, "disclosureName">): string | null => {
  if (texts.some((text) => !text.toLowerCase().includes("disclosure"))) {
    return "Each draft needs a disclosure line containing the word 'disclosure'.";
  }
  const { disclosureName } = settings;
  if (disclosureName && texts.some((text) => !text.toLowerCase().includes(disclosureName.toLowerCase()))) {
    return `Each draft's disclosure line must name ${disclosureName}.`;
  }
  return null;
};
