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
    fix: "Check your Tavily key and credits in Lead Radar's Configure settings. Then start the search again.",
  },
};

const elapsedOf = (search: Pick<SearchDetail, "createdAt" | "finishedAt">, now: number): string =>
  formatDuration((search.finishedAt ? Date.parse(search.finishedAt) : now) - Date.parse(search.createdAt));

const STATUS_PILLS = {
  running: { label: "Running", tone: "accent" },
  done: { label: "Done", tone: "success" },
  failed: { label: "Failed", tone: "danger" },
} as const;

/**
 * The search's own status follows the agent (DC-L06): "Working" while it works from a chat message, "Stopped" when the
 * user stopped the first search; otherwise Running, Done or Failed.
 */
const statusPill = (search: { status: SearchDetail["status"]; working: boolean; stopped: boolean }): HTMLElement =>
  search.working
    ? h("span", { class: "pill pill-accent", "data-testid": "status-working" }, "Working")
    : search.stopped
      ? h("span", { class: "pill pill-warning", "data-testid": "status-stopped" }, "Stopped")
      : h("span", { class: `pill pill-${STATUS_PILLS[search.status].tone}` }, STATUS_PILLS[search.status].label);

const isStopped = (search: SearchDetail): boolean => search.failureKind === "stopped";

const TONE_LABELS = { friendly: "Friendly tone", professional: "Professional tone", short: "Short drafts" };

const platformLabels = (platforms: readonly string[]): string =>
  PLATFORMS.filter((platform) => platforms.includes(platform.value)).map((platform) => platform.label).join(", ");

const KEY_LABELS = { set: "Tavily key set", notSet: "Tavily key not set", unavailable: "Tavily key cannot be read" } as const;

/** What a new search would use (REQ-012). The key is never shown, only whether it is set. */
export const renderSettingsLine = (container: HTMLElement, settings: SettingsSummary | null): void => {
  if (settings === null) {
    container.replaceChildren();
    return;
  }
  const problem =
    settings.platforms.length === 0
      ? "Choose at least one site in Lead Radar's Configure settings before you search."
      : settings.tavilyKey === "notSet"
        ? "Add your Tavily API key in Lead Radar's Configure settings before you search."
        : settings.tavilyKey === "unavailable"
          ? "Lead Radar cannot read your Tavily key right now. Try again in a moment."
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
        KEY_LABELS[settings.tavilyKey],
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
        h("span", { class: "history-target" }, search.productName ?? search.request),
        h(
          "span",
          { class: "history-meta" },
          statusPill(search),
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
    h("p", { class: "progress-note" }, "This usually takes 3 to 5 minutes. You can leave this page open, or open the chat to tell the agent what to pay attention to."),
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
      "Tavily search",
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
        { class: "detail-heading" },
        // The title is the product's name once the agent knows it; the user's sentence stays under it, in full (DC-L02).
        h("h2", { class: "detail-title" }, search.profile?.productName ?? search.request),
        search.profile &&
          h("p", { class: "detail-request", "data-testid": "detail-request" }, h("span", { class: "muted" }, "You asked: "), `“${search.request}”`),
        h("span", { class: "muted" }, `Started ${formatDate(search.createdAt)}`),
        searchSettingsLine(search.settings),
      ),
      h(
        "div",
        { class: "detail-actions" },
        statusPill({ status: search.status, working: search.working, stopped: isStopped(search) }),
        search.status !== "running" && !search.working && h("span", { class: "muted" }, ` · took ${elapsedOf(search, ui.now)}`),
        h(
          "button",
          { type: "button", class: "btn btn-danger", disabled: ui.deleting, onclick: () => actions.deleteSearch(search) },
          ui.deleting ? "Deleting…" : "Delete",
        ),
      ),
    ),
    search.status === "running" && progressCard(search, ui.now, actions),
    // A stopped search keeps what the agent found, and the chat can go on with it: its pill says so, not an alert.
    search.status === "failed" && !isStopped(search) && failureCard(search),
    search.profile && profileCard(search.profile),
    (search.status === "done" || isStopped(search) || search.leads.length > 0) && leadsCard(search, ui.now, actions),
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
