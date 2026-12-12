// The result cards of a search: profile, leads with their quote labels, companies, the queries tried and the drafts.
import type { SearchDetail } from "./view-model.js";
import type { Actions, DetailUi } from "./view-model.js";
import { h, safeUrl } from "./dom.js";
import { postAge } from "./post-age.js";

type Lead = SearchDetail["leads"][number];

export const profileCard = (profile: NonNullable<SearchDetail["profile"]>): HTMLElement =>
  h(
    "section",
    { class: "card" },
    h("div", { class: "section-head" }, h("h2", {}, profile.productName)),
    h("p", { class: "profile-summary" }, profile.summary),
    h(
      "div",
      { class: "profile-grid" },
      h("div", {}, h("h3", {}, "Problems it solves"), h("ul", {}, profile.problems.map((problem) => h("li", {}, problem)))),
      h(
        "div",
        {},
        h("h3", {}, "Ideal customer"),
        h("p", {}, profile.idealCustomer),
        h("h3", {}, "How people describe the pain"),
        h("div", { class: "pills" }, profile.painPhrases.map((phrase) => h("span", { class: "pill pill-accent" }, phrase))),
      ),
    ),
  );

/** What the quote's check says to the user (REQ-006, REQ-015): found in what Lead Radar's search returned, or not. */
const QUOTE_LABELS: Record<Lead["quoteCheck"], { tone: string; text: string }> = {
  verified: { tone: "pill-success", text: "Quote found in the text the search returned. Still open the source before you use it." },
  unverified: { tone: "pill-warning", text: "Quote not found in the text the search returned. Check it at the source before you use it." },
};

const KIND_LABELS: Record<Lead["kind"], string> = {
  asking: "Asking for help",
  complaining: "Complaining",
  discussing: "Discussing",
  article: "Article",
  competitor: "Competitor",
};

const CLOCK_ICON =
  '<svg viewBox="0 0 20 20" width="14" height="14" fill="currentColor" aria-hidden="true"><path fill-rule="evenodd" d="M10 18a8 8 0 1 0 0-16 8 8 0 0 0 0 16Zm.75-12.25a.75.75 0 0 0-1.5 0V10c0 .2.08.39.22.53l2.5 2.5a.75.75 0 1 0 1.06-1.06l-2.28-2.28V5.75Z" clip-rule="evenodd"/></svg>';

/** The post's age, or "Date unknown": a frequent, normal state (many sources give no date). */
const leadDate = (lead: Lead, now: number): HTMLElement => {
  const age = postAge(lead.postedAt, now);
  if (!age) return h("span", { class: "lead-date lead-date-unknown", "data-testid": "lead-date" }, "Date unknown");
  const element = h("span", { class: `lead-date${age.old ? " lead-date-old" : ""}`, title: `Posted ${age.exact}`, "data-testid": "lead-date" }, age.text);
  element.insertAdjacentHTML("afterbegin", CLOCK_ICON);
  return element;
};

const leadCard = (lead: Lead, now: number): HTMLElement => {
  const tone = lead.score >= 8 ? "high" : lead.score >= 5 ? "mid" : "low";
  const label = QUOTE_LABELS[lead.quoteCheck];
  return h(
    "article",
    { class: "lead", "data-lead-id": lead.leadId },
    // The fit score keeps its circle; a small caption says what the number is (DC-L04).
    h("div", { class: "score-col" }, h("span", { class: `score score-${tone}`, title: "Fit score, 0 to 10" }, lead.score), h("span", { class: "score-caption" }, "fit")),
    h(
      "div",
      {},
      h(
        "div",
        { class: "lead-top" },
        h("span", { class: "pill pill-platform" }, lead.platform),
        h("span", { class: "pill pill-muted lead-kind", "data-kind": lead.kind }, KIND_LABELS[lead.kind]),
        lead.author && h("span", { class: "muted" }, lead.author),
        leadDate(lead, now),
      ),
      h("a", { class: "lead-title", href: safeUrl(lead.url), target: "_blank", rel: "noopener noreferrer" }, lead.title),
      h("p", { class: "lead-reason" }, lead.reason),
      h("blockquote", {}, `“${lead.quote}”`),
      h("span", { class: `pill ${label.tone} quote-label`, "data-quote-check": lead.quoteCheck }, label.text),
    ),
  );
};

/** With no leads, the user sees which searches were run, and can run the request again (REQ-012). */
const nothingFound = (search: SearchDetail, actions: Actions): HTMLElement =>
  h(
    "div",
    { class: "nothing-found" },
    h(
      "p",
      { class: "empty" },
      search.failureKind === "stopped" ? "Stopped before any leads were found. Ask the agent in the chat to go on." : "No matching public posts found",
    ),
    search.queriesRun && search.queriesRun.length > 0 &&
      h("div", {}, h("h3", {}, "Queries tried"), h("ul", { class: "queries" }, search.queriesRun.map((query) => h("li", {}, query)))),
    h("button", { type: "button", class: "btn btn-secondary", onclick: () => actions.runAgain(search.request) }, "Run again"),
  );

/** The list is the agent's order (DEC-003); another order is asked for in the chat. */
export const leadsCard = (search: SearchDetail, now: number, actions: Actions): HTMLElement =>
  h(
    "section",
    { class: "card", id: "leads-card" },
    h("div", { class: "section-head" }, h("h2", {}, "Leads"), h("span", { class: "muted" }, `${search.leads.length} found · in the agent's order`)),
    search.leads.length === 0
      ? nothingFound(search, actions)
      : h("div", { class: "lead-list" }, search.leads.map((lead) => leadCard(lead, now))),
  );

const SIGNAL_LABELS: Record<SearchDetail["companies"][number]["signal"], string> = {
  hiring: "Hiring",
  adopting: "Adopting",
  struggling: "Struggling",
  funding: "Funding",
};


export const companiesCard = (companies: SearchDetail["companies"]): HTMLElement | null =>
  companies.length === 0
    ? null
    : h(
        "section",
        { class: "card" },
        h("div", { class: "section-head" }, h("h2", {}, "Target companies"), h("span", { class: "muted" }, "Companies showing a buying signal")),
        h(
          "div",
          { class: "company-list" },
          companies.map((company) =>
            h(
              "article",
              { class: "company" },
              h(
                "div",
                { class: "lead-top" },
                h("span", { class: "pill pill-accent" }, SIGNAL_LABELS[company.signal]),
                company.website
                  ? h("a", { class: "lead-title", href: safeUrl(company.website), target: "_blank", rel: "noopener noreferrer" }, company.name)
                  : h("strong", {}, company.name),
              ),
              h("p", { class: "lead-reason" }, company.reason),
              h("a", { href: safeUrl(company.sourceUrl), target: "_blank", rel: "noopener noreferrer", class: "source-link" }, "Source"),
            ),
          ),
        ),
      );

const draftCard = (lead: Lead & { draft: NonNullable<Lead["draft"]> }, ui: DetailUi, actions: Actions): HTMLElement => {
  const { draft } = lead;
  const shownText = draft.editedText ?? draft.text;
  const editing = ui.editingDraftId === draft.draftId;
  const decisionButton = (decision: "approved" | "rejected", label: string) =>
    h(
      "button",
      {
        type: "button",
        class: `btn btn-secondary btn-${decision === "approved" ? "approve" : "reject"}${draft.decision === decision ? " active" : ""}`,
        "aria-pressed": String(draft.decision === decision),
        onclick: () => actions.setDraftDecision(draft.draftId, draft.decision === decision ? "pending" : decision),
      },
      label,
    );
  return h(
    "article",
    { class: `draft ${draft.decision}`, "data-draft-id": draft.draftId },
    h("div", { class: "draft-context" }, `Reply to: ${lead.title} (${lead.platform})`),
    editing
      ? h("textarea", { "aria-label": "Edit the draft", oninput: (event) => actions.editTextChanged((event.target as HTMLTextAreaElement).value) }, ui.editText)
      : h("div", { class: "draft-text" }, shownText),
    h(
      "div",
      { class: "draft-status" },
      draft.decision === "approved" && h("span", { class: "pill pill-success" }, "Approved"),
      draft.decision === "rejected" && h("span", { class: "pill pill-danger" }, "Rejected"),
      draft.editedText !== null && h("span", { class: "pill pill-muted" }, "Edited"),
    ),
    h(
      "div",
      { class: "draft-actions" },
      editing
        ? [
            h("button", { type: "button", class: "btn btn-primary", onclick: () => actions.saveEdit(draft.draftId) }, "Save"),
            h("button", { type: "button", class: "btn btn-secondary", onclick: () => actions.cancelEdit() }, "Cancel"),
          ]
        : [
            decisionButton("approved", "Approve"),
            decisionButton("rejected", "Reject"),
            h("button", { type: "button", class: "btn btn-secondary", onclick: () => actions.startEdit(draft.draftId, shownText) }, "Edit"),
            h("button", { type: "button", class: "btn btn-secondary", onclick: () => actions.copy(shownText) }, "Copy"),
          ],
    ),
  );
};

export const draftsCard = (search: SearchDetail, ui: DetailUi, actions: Actions): HTMLElement | null => {
  const withDrafts = search.leads.filter((lead): lead is Lead & { draft: NonNullable<Lead["draft"]> } => lead.draft !== null);
  if (withDrafts.length === 0) return null;
  const approved = withDrafts.filter((lead) => lead.draft.decision === "approved").length;
  return h(
    "section",
    { class: "card", id: "drafts-card" },
    h(
      "div",
      { class: "section-head" },
      h("h2", {}, "Reply drafts"),
      h("span", { class: "muted" }, `${approved} of ${withDrafts.length} approved · nothing is sent or posted by Lead Radar`),
    ),
    h("div", { class: "draft-list" }, withDrafts.map((lead) => draftCard(lead, ui, actions))),
  );
};
