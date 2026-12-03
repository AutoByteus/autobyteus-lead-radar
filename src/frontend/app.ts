import { startApplication } from "@autobyteus/application-frontend-sdk";
import { renderDetail, renderHistory, updateTimer } from "./lead-radar-renderer.js";

const SEARCH_CHANGED_TOPIC = "search-changed";

const mountLeadRadar = ({ applicationClient, rootElement }) => {
  const { backend, notifications } = applicationClient;
  // The SDK's startup screen owns the root element until it is bootstrapped, so the page is built now.
  rootElement.replaceChildren(document.getElementById("lead-radar-shell").content.cloneNode(true));
  const elements = {
    form: rootElement.querySelector("#search-form"),
    target: rootElement.querySelector("#target"),
    startButton: rootElement.querySelector("#start-button"),
    formError: rootElement.querySelector("#form-error"),
    history: rootElement.querySelector("#history"),
    detail: rootElement.querySelector("#detail"),
    toast: rootElement.querySelector("#toast"),
  };
  const state = { searches: [], selectedSearchId: null, detail: null, editingDraftId: null, editText: "" };
  let toastTimer = null;

  const errorText = (error) => (error instanceof Error ? error.message : String(error));

  const showToast = (message) => {
    elements.toast.textContent = message;
    elements.toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { elements.toast.hidden = true; }, 2500);
  };

  const showFormError = (message) => {
    elements.formError.textContent = message ?? "";
    elements.formError.hidden = !message;
  };

  const renderAll = () => {
    renderHistory(elements.history, state.searches, state.selectedSearchId, select);
    renderDetail(elements.detail, state.detail, { editingDraftId: state.editingDraftId, editText: state.editText, now: Date.now() }, actions);
  };

  const refreshList = async () => {
    state.searches = await backend.query("listSearches");
    renderHistory(elements.history, state.searches, state.selectedSearchId, select);
  };

  const refreshDetail = async () => {
    if (!state.selectedSearchId) return;
    const requested = state.selectedSearchId;
    const detail = await backend.query("getSearch", { searchId: requested });
    if (requested !== state.selectedSearchId) return;
    state.detail = detail;
    renderDetail(elements.detail, state.detail, { editingDraftId: state.editingDraftId, editText: state.editText, now: Date.now() }, actions);
  };

  const select = async (searchId) => {
    state.selectedSearchId = searchId;
    state.editingDraftId = null;
    state.detail = null;
    renderAll();
    await refreshDetail();
    renderHistory(elements.history, state.searches, state.selectedSearchId, select);
  };

  // The one place a failed backend call becomes visible: a toast, so the page stays usable.
  const guarded = (work) => work().catch((error) => showToast(errorText(error)));

  const actions = {
    stopSearch: (searchId) => guarded(() => backend.command("stopSearch", { searchId })),
    setDraftDecision: (draftId, decision) => guarded(() => backend.command("setDraftDecision", { draftId, decision })),
    startEdit: (draftId, text) => {
      state.editingDraftId = draftId;
      state.editText = text;
      renderDetail(elements.detail, state.detail, { editingDraftId: draftId, editText: text, now: Date.now() }, actions);
    },
    editTextChanged: (text) => { state.editText = text; },
    cancelEdit: () => {
      state.editingDraftId = null;
      renderDetail(elements.detail, state.detail, { editingDraftId: null, editText: "", now: Date.now() }, actions);
    },
    saveEdit: (draftId) =>
      guarded(async () => {
        await backend.command("saveDraftEdit", { draftId, text: state.editText });
        state.editingDraftId = null;
        await refreshDetail();
      }),
    copy: (text) =>
      guarded(async () => {
        await copyToClipboard(text);
        showToast("Copied to the clipboard");
      }),
  };

  // The page is an iframe, where the async clipboard API can be refused by the browser's permissions policy.
  const copyToClipboard = async (text) => {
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

  elements.form.addEventListener("submit", (event) => {
    event.preventDefault();
    const target = elements.target.value.trim();
    if (!target) {
      showFormError("Enter a company website or a product name.");
      return;
    }
    showFormError(null);
    elements.startButton.disabled = true;
    backend
      .command("startSearch", { target })
      .then(async ({ searchId }) => {
        elements.target.value = "";
        await refreshList();
        await select(searchId);
      })
      .catch((error) => showFormError(errorText(error)))
      .finally(() => { elements.startButton.disabled = false; });
  });

  notifications.subscribe((message) => {
    if (message.topic !== SEARCH_CHANGED_TOPIC) return;
    guarded(async () => {
      await refreshList();
      if (message.payload?.searchId === state.selectedSearchId) await refreshDetail();
    });
  });

  setInterval(() => updateTimer(elements.detail, state.detail?.status === "running" ? state.detail : null, Date.now()), 1000);

  guarded(async () => {
    await refreshList();
    if (state.searches.length > 0) await select(state.searches[0].searchId);
    else renderAll();
  });
};

const startupHandle = startApplication({
  rootElement: document.getElementById("app-root"),
  onBootstrapped: mountLeadRadar,
});

window.addEventListener("pagehide", () => startupHandle.dispose(), { once: true });
