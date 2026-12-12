// What the page needs to know about the backend's answers: the backend's own types, so there is one definition.
import type { DraftDecision, SearchDetail, SearchListItem, SettingsSummary } from "../backend/domain/lead-radar-model.js";

export type { DraftDecision, SearchDetail, SearchListItem, SettingsSummary };

/** What the user is doing on the page right now (not stored anywhere). */
export type DetailUi = { editingDraftId: string | null; editText: string; now: number; deleting: boolean };

/** What a click on the page asks the app to do. */
export type Actions = {
  stopSearch: (searchId: string) => void;
  deleteSearch: (search: SearchDetail) => void;
  runAgain: (request: string) => void;
  setDraftDecision: (draftId: string, decision: DraftDecision) => void;
  startEdit: (draftId: string, text: string) => void;
  editTextChanged: (text: string) => void;
  cancelEdit: () => void;
  saveEdit: (draftId: string) => void;
  copy: (text: string) => void;
};
