// Rendering only: turns the backend's search list and detail into DOM. Every text that came from the user or the
// agent is set as text (never as HTML).

const h = (tag, attrs = {}, ...children) => {
  const element = document.createElement(tag);
  for (const [name, value] of Object.entries(attrs)) {
    if (value === false || value === null || value === undefined) continue;
    if (name === "class") element.className = value;
    else if (name.startsWith("on")) element.addEventListener(name.slice(2), value);
    else element.setAttribute(name, value === true ? "" : value);
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue;
    element.append(typeof child === "object" ? child : document.createTextNode(String(child)));
  }
  return element;
};

const STAGES = [
  { key: "reading_product", label: "Reading the product" },
  { key: "finding_posts", label: "Finding posts" },
  { key: "writing_drafts", label: "Writing drafts" },
];

/** What the user sees per failure kind: a title, and what to do about it (REQ-008). */
const FAILURES = {
  launch_failed: {
    title: "Lead Radar could not start the agent",
    fix: "Open the Lead Finder setup and check the runtime: sign in to Codex or Claude, or add your key in AutoByteus Settings for an API-key model. Then start the search again.",
  },
  no_web_search: {
    title: "The chosen runtime has no web search",
    fix: "Choose Codex or Claude in the Lead Finder setup. For an API-key model, add a search provider (Serper, SerpAPI or Vertex AI Search) in AutoByteus Settings.",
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
};

const formatDuration = (milliseconds) => {
  const seconds = Math.max(0, Math.round(milliseconds / 1000));
  return seconds < 60 ? `${seconds} s` : `${Math.floor(seconds / 60)} min ${String(seconds % 60).padStart(2, "0")} s`;
};

const formatDate = (iso) => new Date(iso).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });

const elapsedOf = (search, now) => formatDuration((search.finishedAt ? Date.parse(search.finishedAt) : now) - Date.parse(search.createdAt));

const STATUS_PILLS = {
  running: { label: "Running", tone: "accent" },
  done: { label: "Done", tone: "success" },
  failed: { label: "Failed", tone: "danger" },
};

const statusPill = (status) => h("span", { class: `pill pill-${STATUS_PILLS[status].tone}` }, STATUS_PILLS[status].label);

export const renderHistory = (container, searches, selectedSearchId, onSelect) => {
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

const stepper = (search) => {
  const reached = STAGES.findIndex((stage) => stage.key === search.stage);
  return h(
    "ol",
    { class: "stepper" },
    STAGES.map((stage, index) => {
      let state = "";
      if (search.status === "done") state = "done";
      else if (index < reached) state = "done";
      else if (index === reached) state = search.status === "failed" ? "failed" : "active";
      const mark = state === "done" ? "✓" : state === "failed" ? "!" : String(index + 1);
      return h("li", { class: `step ${state}` }, h("span", { class: "step-dot", "aria-hidden": "true" }, mark), stage.label);
    }),
  );
};

const progressCard = (search, now, actions) =>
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

const failureCard = (search) => {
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

const profileCard = (profile) =>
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

const safeUrl = (url) => (/^https?:\/\//.test(url) ? url : null);

const leadCard = (lead) => {
  const tone = lead.score >= 8 ? "high" : lead.score >= 5 ? "mid" : "low";
  const title = h("a", { class: "lead-title", href: safeUrl(lead.url), target: "_blank", rel: "noopener noreferrer" }, lead.title);
  return h(
    "article",
    { class: "lead" },
    h("div", {}, h("span", { class: `score score-${tone}`, title: "Fit score, 0 to 10" }, lead.score)),
    h(
      "div",
      {},
      h(
        "div",
        { class: "lead-top" },
        h("span", { class: "pill pill-platform" }, lead.platform),
        lead.author && h("span", { class: "muted" }, lead.author),
        lead.postedAt && h("span", { class: "muted" }, lead.postedAt),
      ),
      title,
      h("p", { class: "lead-reason" }, lead.reason),
      h("blockquote", {}, `“${lead.quote}”`),
      h("span", { class: "quote-label" }, "Quote taken from the web search. Confirm it at the source before you use it."),
    ),
  );
};

const leadsCard = (search) =>
  h(
    "section",
    { class: "card" },
    h("div", { class: "section-head" }, h("h2", {}, "Leads"), h("span", { class: "muted" }, `${search.leads.length} found, best first`)),
    search.leads.length === 0
      ? h("p", { class: "empty" }, "No public posts found for this target.")
      : h("div", { class: "lead-list" }, search.leads.map(leadCard)),
  );

const draftCard = (lead, ui, actions) => {
  const { draft } = lead;
  const shownText = draft.editedText ?? draft.text;
  const editing = ui.editingDraftId === draft.draftId;
  const decisionButton = (decision, label) =>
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
  const textarea = editing
    ? h("textarea", { "aria-label": "Edit the draft", oninput: (event) => actions.editTextChanged(event.target.value) }, ui.editText)
    : null;
  return h(
    "article",
    { class: `draft ${draft.decision}` },
    h("div", { class: "draft-context" }, `Reply to: ${lead.title} (${lead.platform})`),
    editing ? textarea : h("div", { class: "draft-text" }, shownText),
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

const draftsCard = (search, ui, actions) => {
  const withDrafts = search.leads.filter((lead) => lead.draft !== null);
  if (withDrafts.length === 0) return null;
  const approved = withDrafts.filter((lead) => lead.draft.decision === "approved").length;
  return h(
    "section",
    { class: "card" },
    h(
      "div",
      { class: "section-head" },
      h("h2", {}, "Reply drafts"),
      h("span", { class: "muted" }, `${approved} of ${withDrafts.length} approved · nothing is sent or posted by Lead Radar`),
    ),
    h("div", { class: "draft-list" }, withDrafts.map((lead) => draftCard(lead, ui, actions))),
  );
};

export const renderDetail = (container, search, ui, actions) => {
  if (search === null) {
    container.replaceChildren(h("p", { class: "empty" }, "Start a search above, or open an earlier one from the list."));
    return;
  }
  const sections = [
    h(
      "div",
      { class: "section-head" },
      h("div", {}, h("h2", { class: "detail-title" }, search.target), h("span", { class: "muted" }, `Started ${formatDate(search.createdAt)}`)),
      h("div", {}, statusPill(search.status), search.status !== "running" && h("span", { class: "muted" }, ` · took ${elapsedOf(search, ui.now)}`)),
    ),
    search.status === "running" && progressCard(search, ui.now, actions),
    search.status === "failed" && failureCard(search),
    search.profile && profileCard(search.profile),
    (search.status === "done" || search.leads.length > 0) && leadsCard(search),
    draftsCard(search, ui, actions),
  ];
  container.replaceChildren(...sections.filter(Boolean));
};

/** Updates only the elapsed time of a running search, so a timer tick never rebuilds the page. */
export const updateTimer = (container, search, now) => {
  const timer = container.querySelector("[data-timer]");
  if (timer && search) timer.textContent = elapsedOf(search, now);
};
