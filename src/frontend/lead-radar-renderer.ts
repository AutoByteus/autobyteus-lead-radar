// Rendering only: turns the backend's settings, search list and detail into DOM.
import { PLATFORMS } from "../backend/domain/platforms.js";
import { formatDate, formatDuration, h } from "./dom.js";
import { companiesCard, draftsCard, leadsCard, profileCard } from "./results-renderer.js";
import type { Actions, DetailUi, SearchDetail, SearchListItem, SettingsSummary } from "./view-model.js";

const STAGES: Array<{ key: SearchDetail["stage"]; label: string }> = [
  { key: "reading_product", label: "Reading the product" },
  { key: "finding_posts", label: "Finding posts" },
  { key: "writing_drafts", label: "Writing drafts" },
];

type Failure = { title: string; fix: string };

/** What the user sees per failure kind: a title, and what to do about it (REQ-008). */
const FAILURES: Record<NonNullable<SearchDetail["failureKind"]>, Failure> = {
  launch_failed: {
    title: "Lead Radar could not start the agent",
    fix: "Open the Lead Finder setup and check the runtime: sign in to Codex or Claude, or add your key in AutoByteus Settings for an API-key model. Then start the search again.",
  },
  no_web_search: {
    title: "The chosen runtime has no web search",
    fix: "Choose Codex or Claude in the Lead Finder setup, add a search provider (Serper, SerpAPI or Vertex AI Search) in AutoByteus Settings, or add a Tavily API key in Lead Radar's Configure settings.",
  },
  agent_reported: {
    title: "The agent could not complete the search",
    fix: "Try again. If it repeats, choose another runtime or model in the Lead Finder setup.",
  },
  incomplete: {
    title: "The agent stopped before delivering results",
    fix: "Try again, or choose a more capable model in the Lead Finder setup.",
  },
  run_failed: {
    title: "The run failed",
    fix: "Check the runtime's sign-in and usage limits, then start the search again.",
  },
  stopped: {
    title: "The search was stopped",
    fix: "Start it again when you are ready.",
  },
  interrupted: {
    title: "The search was interrupted",
    fix: "AutoByteus or the Lead Radar app restarted while it ran. Start the search again.",
  },
  tavily_failed: {
    title: "The Tavily search stopped this search",
    fix: "Check your Tavily key and credits in Lead Radar's Configure settings, or remove the key to use your runtime's own web search. Then start the search again.",
  },
};

const elapsedOf = (search: Pick<SearchDetail, "createdAt" | "finishedAt">, now: number): string =>
  formatDuration((search.finishedAt ? Date.parse(search.finishedAt) : now) - Date.parse(search.createdAt));

const STATUS_PILLS = {
  running: { label: "Running", tone: "accent" },
  done: { label: "Done", tone: "success" },
  failed: { label: "Failed", tone: "danger" },
} as const;

const statusPill = (status: SearchDetail["status"]): HTMLElement =>
  h("span", { class: `pill pill-${STATUS_PILLS[status].tone}` }, STATUS_PILLS[status].label);

const TONE_LABELS = { friendly: "Friendly tone", professional: "Professional tone", short: "Short drafts" };

const platformLabels = (platforms: readonly string[]): string =>
  PLATFORMS.filter((platform) => platforms.includes(platform.value)).map((platform) => platform.label).join(", ");

const searchWayLabel = (mode: "tavily" | "runtime"): string =>
  mode === "tavily" ? "Tavily search" : "your runtime's web search";

/** What a new search would use (REQ-012). The key is never shown, only whether it is set. */
export const renderSettingsLine = (container: HTMLElement, settings: SettingsSummary | null): void => {
  if (settings === null) {
    container.replaceChildren();
    return;
  }
  const problem =
    settings.platforms.length === 0
      ? "Choose at least one site in Lead Radar's Configure settings before you search."
      : settings.searchMode === null
        ? "Lead Radar cannot read your Tavily key right now. Try again, or remove the key in the Configure settings."
        : null;
  const lines = [
    h(
      "p",
      { class: "settings-line" },
      h("strong", {}, "New searches use: "),
      [
        settings.draftTone ? TONE_LABELS[settings.draftTone] : "tone not set",
        `${settings.platforms.length} of ${PLATFORMS.length} sites`,
        settings.maxLeads === null ? "leads limit not set" : `up to ${settings.maxLeads} leads`,
        settings.searchMode === null ? "Tavily key unreadable" : searchWayLabel(settings.searchMode),
        settings.disclosureName ? `disclosure as ${settings.disclosureName}` : "disclosure without your name",
      ].join(" · "),
      " ",
      h("span", { class: "muted" }, "Change them in the Configure panel."),
    ),
    problem ? h("p", { class: "settings-problem", role: "status" }, problem) : null,
  ];
  container.replaceChildren(...lines.filter((line): line is HTMLElement => line !== null));
};

export const renderHistory = (
  container: HTMLElement,
  searches: readonly SearchListItem[],
  selectedSearchId: string | null,
  onSelect: (searchId: string) => void,
): void => {
  if (searches.length === 0) {
    container.replaceChildren(h("p", { class: "muted" }, "No searches yet."));
    return;
  }
  container.replaceChildren(
    ...searches.map((search) =>
      h(
        "button",
        {
          type: "button",
          class: `history-item${search.searchId === selectedSearchId ? " selected" : ""}`,
          onclick: () => onSelect(search.searchId),
        },
        h("span", { class: "history-target" }, search.productName ?? search.target),
        h(
          "span",
          { class: "history-meta" },
          statusPill(search.status),
          h("span", {}, `${search.leadCount} leads`),
          h("span", {}, formatDate(search.createdAt)),
        ),
      ),
    ),
  );
};

const stepper = (search: SearchDetail): HTMLElement => {
  const reached = STAGES.findIndex((stage) => stage.key === search.stage);
  return h(
    "ol",
    { class: "stepper" },
    STAGES.map((stage, index) => {
      let state = "";
      if (search.status === "done" || index < reached) state = "done";
      else if (index === reached) state = search.status === "failed" ? "failed" : "active";
      const mark = state === "done" ? "✓" : state === "failed" ? "!" : String(index + 1);
      return h("li", { class: `step ${state}` }, h("span", { class: "step-dot", "aria-hidden": "true" }, mark), stage.label);
    }),
  );
};

const progressCard = (search: SearchDetail, now: number, actions: Actions): HTMLElement =>
  h(
    "section",
    { class: "card" },
    h(
      "div",
      { class: "progress-head" },
      h("span", { class: "progress-title" }, "Searching the web for people who need this product…"),
      h("span", { class: "timer", "data-timer": "" }, elapsedOf(search, now)),
      h("button", { type: "button", class: "btn btn-danger", onclick: () => actions.stopSearch(search.searchId) }, "Stop"),
    ),
    stepper(search),
    h("p", { class: "progress-note" }, "This usually takes 3 to 5 minutes. You can leave this page open or come back later."),
  );

const failureCard = (search: SearchDetail): HTMLElement | null => {
  if (search.failureKind === null) return null;
  const failure = FAILURES[search.failureKind];
  const detail = (search.failureMessage ?? "").slice(0, 400);
  return h(
    "section",
    { class: "alert", role: "alert" },
    h("span", { class: "alert-icon", "aria-hidden": "true" }, "!"),
    h(
      "div",
      { class: "alert-body" },
      h("strong", {}, failure.title),
      h("div", {}, failure.fix),
      detail && h("p", { class: "alert-detail" }, `Details: ${detail}`),
    ),
  );
};

/** The settings this search ran with; they are fixed when a search starts. */
const searchSettingsLine = (settings: SearchDetail["settings"]): HTMLElement =>
  h(
    "p",
    { class: "settings-line search-settings" },
    [
      TONE_LABELS[settings.draftTone],
      platformLabels(settings.platforms),
      `up to ${settings.maxLeads} leads`,
      searchWayLabel(settings.searchMode),
      settings.disclosureName ? `disclosure as ${settings.disclosureName}` : "disclosure without a name",
    ].join(" · "),
  );

export const renderDetail = (container: HTMLElement, search: SearchDetail | null, ui: DetailUi, actions: Actions): void => {
  if (search === null) {
    container.replaceChildren(h("p", { class: "empty" }, "Start a search above, or open an earlier one from the list."));
    return;
  }
  const sections = [
    h(
      "div",
      { class: "section-head" },
      h(
        "div",
        {},
        h("h2", { class: "detail-title" }, search.target),
        h("span", { class: "muted" }, `Started ${formatDate(search.createdAt)}`),
        searchSettingsLine(search.settings),
      ),
      h("div", {}, statusPill(search.status), search.status !== "running" && h("span", { class: "muted" }, ` · took ${elapsedOf(search, ui.now)}`)),
    ),
    search.status === "running" && progressCard(search, ui.now, actions),
    search.status === "failed" && failureCard(search),
    search.profile && profileCard(search.profile),
    (search.status === "done" || search.leads.length > 0) && leadsCard(search, actions),
    companiesCard(search.companies),
    draftsCard(search, ui, actions),
  ];
  container.replaceChildren(...sections.filter((section): section is HTMLElement => Boolean(section)));
};

/** Updates only the elapsed time of a running search, so a timer tick never rebuilds the page. */
export const updateTimer = (container: HTMLElement, search: SearchDetail | null, now: number): void => {
  const timer = container.querySelector("[data-timer]");
  if (timer && search) timer.textContent = elapsedOf(search, now);
};
