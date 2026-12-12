import { startApplication, type ApplicationBootstrappedContext } from "@autobyteus/application-frontend-sdk";
import { mountAgentChat } from "@autobyteus/application-frontend-sdk/agent-chat";
import { MAX_REQUEST_LENGTH } from "../backend/domain/lead-radar-model.js";
import { changeNotes, type ChangeTarget } from "./change-notes.js";
import { renderDetail, renderHistory, renderSettingsLine, updateTimer } from "./lead-radar-renderer.js";
import { CHAT_SUGGESTIONS, searchConversation } from "./search-chat.js";
import type { Actions, SearchDetail, SearchListItem, SettingsSummary } from "./view-model.js";

const SEARCH_CHANGED_TOPIC = "search-changed";
const TOAST_MILLISECONDS = 2500;
/** The search box grows to four lines of 24 px (plus its padding and border), then scrolls. */
const REQUEST_BOX_MAX_HEIGHT = 4 * 24 + 26;
/** The count shows from 80% of the limit. */
const REQUEST_COUNT_FROM = MAX_REQUEST_LENGTH * 0.8;

const mountLeadRadar = ({ applicationClient, rootElement }: ApplicationBootstrappedContext): void => {
  const { backend, notifications } = applicationClient;
  // The SDK's startup screen owns the root element until it is bootstrapped, so the page is built now.
  const shell = document.getElementById("lead-radar-shell") as HTMLTemplateElement;
  rootElement.replaceChildren(shell.content.cloneNode(true));
  const find = <T extends HTMLElement>(selector: string): T => rootElement.querySelector(selector) as T;
  const elements = {
    form: find<HTMLFormElement>("#search-form"),
    request: find<HTMLTextAreaElement>("#request"),
    requestCount: find("#request-count"),
    page: find("main.page"),
    startButton: find<HTMLButtonElement>("#start-button"),
    formError: find("#form-error"),
    settings: find("#settings"),
    history: find("#history"),
    detail: find("#detail"),
    toast: find("#toast"),
  };
  const state = {
    settings: null as SettingsSummary | null,
    searches: [] as SearchListItem[],
    selectedSearchId: null as string | null,
    detail: null as SearchDetail | null,
    editingDraftId: null as string | null,
    editText: "",
    /** A delete is in progress: its button waits, so it cannot be pressed twice. */
    deleting: false,
  };
  let toastTimer: ReturnType<typeof setTimeout> | undefined;

  const query = <T>(name: string, input?: unknown): Promise<T> => backend.query(name, input) as Promise<T>;
  const command = (name: string, input: unknown): Promise<unknown> => backend.command(name, input);
  const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error));

  const showToast = (message: string): void => {
    elements.toast.textContent = message;
    elements.toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { elements.toast.hidden = true; }, TOAST_MILLISECONDS);
  };

  const showFormError = (message: string | null): void => {
    elements.formError.textContent = message ?? "";
    elements.formError.hidden = !message;
  };

  const drawDetail = (): void =>
    renderDetail(elements.detail, state.detail,
      { editingDraftId: state.editingDraftId, editText: state.editText, now: Date.now(), deleting: state.deleting }, actions);
  const drawHistory = (): void => renderHistory(elements.history, state.searches, state.selectedSearchId, select);

  /** A search cannot start without the Tavily key: the button waits for it, and the settings line says why. */
  const updateStartAvailability = (): void => {
    elements.startButton.disabled = state.settings !== null && state.settings.tavilyKey !== "set";
  };

  // The host does not tell the page when settings are saved, so the page asks again (see the design: FW-015).
  const refreshSettings = async (): Promise<void> => {
    state.settings = await query<SettingsSummary>("getSettings");
    renderSettingsLine(elements.settings, state.settings);
    updateStartAvailability();
  };

  const refreshList = async (): Promise<void> => {
    state.searches = await query<SearchListItem[]>("listSearches");
    drawHistory();
  };

  const refreshDetail = async (): Promise<void> => {
    if (!state.selectedSearchId) return;
    const requested = state.selectedSearchId;
    const detail = await query<SearchDetail>("getSearch", { searchId: requested });
    if (requested !== state.selectedSearchId) return;
    const previous = state.detail;
    state.detail = detail;
    drawDetail();
    showSearchInChat(detail);
    // What the agent changed since the last reading is noted in the chat, with Show (DC-L07).
    const notes = previous ? changeNotes(previous, detail) : [];
    for (const note of notes) chat.addNote({ text: note.text, action: { label: "Show", run: () => showInPage(note.target) } });
  };

  const select = async (searchId: string): Promise<void> => {
    state.selectedSearchId = searchId;
    state.editingDraftId = null;
    state.detail = null;
    drawHistory();
    drawDetail();
    await refreshDetail();
  };

  /** Shows the newest search, or the empty state when there is none. */
  const selectFirst = async (): Promise<void> => {
    const [latest] = state.searches;
    if (latest) {
      await select(latest.searchId);
      return;
    }
    state.selectedSearchId = null;
    state.detail = null;
    drawHistory();
    drawDetail();
    showSearchInChat(null);
  };

  /** After the list was read: a shown search that is gone (deleted here or in another window) gives way to the first. */
  const reconcileSelection = async (changed: string | null): Promise<void> => {
    if (state.selectedSearchId && !state.searches.some((search) => search.searchId === state.selectedSearchId)) await selectFirst();
    else if (changed !== null && changed === state.selectedSearchId) await refreshDetail();
  };

  // The one place a failed backend call becomes visible: a toast, so the page stays usable.
  const guarded = (work: () => Promise<unknown>): Promise<void> => work().then(() => undefined, (error) => showToast(errorText(error)));

  // The page is an iframe, where the async clipboard API can be refused by the browser's permissions policy.
  const copyToClipboard = async (text: string): Promise<void> => {
    try {
      await navigator.clipboard.writeText(text);
      return;
    } catch {
      const area = document.createElement("textarea");
      area.value = text;
      area.setAttribute("readonly", "");
      area.style.position = "fixed";
      area.style.opacity = "0";
      document.body.append(area);
      area.select();
      const copied = document.execCommand("copy");
      area.remove();
      if (!copied) throw new Error("The browser did not allow copying. Select the text and copy it by hand.");
    }
  };

  /** Starts a search for the user's sentence; a refusal stays in the form, where the user can act on it. */
  const startSearch = async (request: string): Promise<void> => {
    showFormError(null);
    elements.startButton.disabled = true;
    try {
      await refreshSettings();
      const { searchId } = (await command("startSearch", { request })) as { searchId: string };
      elements.request.value = "";
      fitRequestBox();
      await refreshList();
      await select(searchId);
    } catch (error) {
      showFormError(errorText(error));
    } finally {
      updateStartAvailability();
    }
  };

  // ---- The chat with the shown search's agent (DC-L05): the framework's panel, one conversation per search. ----
  const chat = mountAgentChat({
    client: applicationClient,
    agentName: "Lead Finder",
    placeholder: "Ask about these leads, or ask for more",
    suggestions: CHAT_SUGGESTIONS,
    launcherLabel: "Chat with the agent",
    emptyTitle: "Ask Lead Finder about this search",
    emptyText: "Questions, more leads, other drafts. The results update as it works.",
    roomFor: elements.page,
    conversation: null,
  });
  chat.showLauncher(false);
  /** The conversation the panel shows: the shown search's binding (a search whose agent never started has none). */
  let chatShows: string | null = null;
  const showSearchInChat = (search: SearchDetail | null): void => {
    const conversation = search ? searchConversation(command, search) : null;
    const key = conversation ? conversation.address.bindingId : null;
    if (search) chat.setSubtitle(search.profile?.productName ?? search.request);
    if (key === chatShows) return;
    chatShows = key;
    chat.setConversation(conversation);
    chat.showLauncher(conversation !== null);
    if (!conversation) chat.close();
  };

  /** A note's Show: the page scrolls to what changed and highlights it. */
  const showInPage = (target: ChangeTarget): void => {
    const first =
      target.kind === "leads"
        ? target.leadIds[0] && rootElement.querySelector<HTMLElement>(`[data-lead-id="${CSS.escape(target.leadIds[0])}"]`)
        : target.draftIds[0] && rootElement.querySelector<HTMLElement>(`[data-draft-id="${CSS.escape(target.draftIds[0])}"]`);
    const element = first || rootElement.querySelector<HTMLElement>(target.kind === "leads" ? "#leads-card" : "#drafts-card");
    if (!element) return;
    element.scrollIntoView({ behavior: "smooth", block: "start" });
    element.classList.remove("flash");
    void element.offsetWidth; // restarts the highlight when Show is pressed again
    element.classList.add("flash");
  };

  const actions: Actions = {
    stopSearch: (searchId) => void guarded(() => command("stopSearch", { searchId })),
    deleteSearch: (search) => {
      if (state.deleting) return;
      const stopped = search.status === "running" ? " The search is stopped first." : "";
      const question = `Delete the search for ${search.profile?.productName ?? search.request}?${stopped} Its leads, drafts and the agent's run are deleted. This can't be undone.`;
      if (!window.confirm(question)) return;
      state.deleting = true;
      drawDetail();
      void guarded(async () => {
        try {
          await command("deleteSearch", { searchId: search.searchId });
          await refreshList();
          await reconcileSelection(null);
        } finally {
          state.deleting = false;
          drawDetail();
        }
      });
    },
    runAgain: (request) => {
      elements.request.value = request;
      fitRequestBox();
      void startSearch(request);
    },
    setDraftDecision: (draftId, decision) => void guarded(() => command("setDraftDecision", { draftId, decision })),
    startEdit: (draftId, text) => {
      state.editingDraftId = draftId;
      state.editText = text;
      drawDetail();
    },
    editTextChanged: (text) => { state.editText = text; },
    cancelEdit: () => {
      state.editingDraftId = null;
      state.editText = "";
      drawDetail();
    },
    saveEdit: (draftId) =>
      void guarded(async () => {
        await command("saveDraftEdit", { draftId, text: state.editText });
        state.editingDraftId = null;
        await refreshDetail();
      }),
    copy: (text) =>
      void guarded(async () => {
        await copyToClipboard(text);
        showToast("Copied to the clipboard");
      }),
  };

  // The search box (DC-L01): it grows with the sentence up to four lines; Enter starts, Shift+Enter adds a line; a count
  // shows near the limit (red over it; the backend's refusal names the limit).
  const fitRequestBox = (): void => {
    const box = elements.request;
    box.style.height = "auto";
    box.style.height = `${Math.min(box.scrollHeight, REQUEST_BOX_MAX_HEIGHT)}px`;
    const length = box.value.length;
    elements.requestCount.hidden = length < REQUEST_COUNT_FROM;
    elements.requestCount.textContent = `${length.toLocaleString("en-US")} / ${MAX_REQUEST_LENGTH.toLocaleString("en-US")}`;
    elements.requestCount.classList.toggle("over", length > MAX_REQUEST_LENGTH);
  };
  elements.request.addEventListener("input", fitRequestBox);
  elements.request.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      elements.form.requestSubmit();
    }
  });
  elements.form.addEventListener("submit", (event) => {
    event.preventDefault();
    const request = elements.request.value.trim();
    if (!request) {
      showFormError("Write a website, a product name or a sentence about it.");
      return;
    }
    void startSearch(request);
  });

  notifications.subscribe((message) => {
    if (message.topic !== SEARCH_CHANGED_TOPIC) return;
    const changed = (message.payload as { searchId?: string } | null)?.searchId;
    void guarded(async () => {
      await refreshList();
      await reconcileSelection(changed ?? null);
    });
  });

  window.addEventListener("focus", () => void guarded(refreshSettings));
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) void guarded(refreshSettings);
  });
  setInterval(() => updateTimer(elements.detail, state.detail?.status === "running" ? state.detail : null, Date.now()), 1000);

  void guarded(async () => {
    await Promise.all([refreshSettings(), refreshList()]);
    await selectFirst();
  });
};

const startupHandle = startApplication({
  rootElement: document.getElementById("app-root"),
  onBootstrapped: mountLeadRadar,
});

window.addEventListener("pagehide", () => startupHandle.dispose(), { once: true });
