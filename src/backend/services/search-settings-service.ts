import type { ApplicationConfigurationSecretState } from "@autobyteus/application-backend-sdk";
import {
  DRAFT_TONES,
  TAVILY_KEY_FIELD,
  type DraftTone,
  type SearchMode,
  type SearchSettings,
  type SettingsSummary,
  type TavilyKeyState,
} from "../domain/lead-radar-model.js";
import type { LeadRadarContext } from "../domain/lead-radar-context.js";
import { isPlatformValue, type PlatformValue } from "../domain/platforms.js";

export type NewSearchSettings = { settings: SearchSettings; searchMode: SearchMode };

const TAVILY_KEY_STATES: Record<ApplicationConfigurationSecretState, TavilyKeyState> = {
  SET: "set",
  NOT_SET: "notSet",
  UNAVAILABLE: "unavailable",
};

const MIN_MAX_LEADS = 1;
const MAX_MAX_LEADS = 20;

/**
 * The only reader of the configuration snapshot (it never resolves the secret). It turns the user's settings into
 * what a new search uses and decides the search mode: a Tavily key that is set means `tavily`, none means `runtime`.
 */
export const createSearchSettingsService = (context: Pick<LeadRadarContext, "configuration">) => {
  const readSummary = async (): Promise<SettingsSummary> => {
    const snapshot = await context.configuration.read();
    const { draftTone, disclosureName, platforms, maxLeads } = snapshot.values;
    const secretState = snapshot.secrets[TAVILY_KEY_FIELD];
    if (!secretState) throw new Error(`The configuration snapshot has no state for ${TAVILY_KEY_FIELD}.`);
    const tavilyKey = TAVILY_KEY_STATES[secretState];
    return {
      draftTone: DRAFT_TONES.includes(draftTone as DraftTone) ? (draftTone as DraftTone) : null,
      disclosureName: typeof disclosureName === "string" && disclosureName.trim() ? disclosureName.trim() : null,
      platforms: Array.isArray(platforms) ? platforms.filter((value): value is PlatformValue => isPlatformValue(value)) : [],
      maxLeads:
        typeof maxLeads === "number" && Number.isInteger(maxLeads) && maxLeads >= MIN_MAX_LEADS && maxLeads <= MAX_MAX_LEADS
          ? maxLeads
          : null,
      tavilyKey,
      searchMode: tavilyKey === "unavailable" ? null : tavilyKey === "set" ? "tavily" : "runtime",
    };
  };

  return {
    /** What a new search would use, for the page. */
    summary: readSummary,

    /** The settings of a new search, or a refusal the form shows. */
    async forNewSearch(): Promise<NewSearchSettings> {
      const summary = await readSummary();
      if (summary.draftTone === null || summary.maxLeads === null) {
        throw new Error("Lead Radar's settings are incomplete. Open the Configure panel, check them and save.");
      }
      if (summary.platforms.length === 0) {
        throw new Error("Choose at least one site to search in Lead Radar's settings.");
      }
      if (summary.searchMode === null) {
        throw new Error(
          "Lead Radar cannot read your Tavily key right now. Try again, or remove the key in Lead Radar's settings to use your runtime's own search.",
        );
      }
      return {
        settings: {
          draftTone: summary.draftTone,
          disclosureName: summary.disclosureName,
          platforms: summary.platforms,
          maxLeads: summary.maxLeads,
        },
        searchMode: summary.searchMode,
      };
    },
  };
};
