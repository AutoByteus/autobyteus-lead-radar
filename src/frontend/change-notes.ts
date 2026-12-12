// What changed between two readings of the same search, as the chat's notes (DC-L07, DS-L4): the page compares what it
// showed with what it reads after a change and says so in the chat, with Show pointing at it. Notes are not stored.
import type { SearchDetail } from "./view-model.js";

/** Where a note's Show goes: the first of these leads, or the drafts card. */
export type ChangeTarget = { kind: "leads"; leadIds: string[] } | { kind: "drafts"; draftIds: string[] };
export type ChangeNote = { text: string; target: ChangeTarget };

const count = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

export const changeNotes = (previous: SearchDetail, next: SearchDetail): ChangeNote[] => {
  if (previous.searchId !== next.searchId) return [];
  const notes: ChangeNote[] = [];

  const before = new Set(previous.leads.map((lead) => lead.leadId));
  const added = next.leads.filter((lead) => !before.has(lead.leadId)).map((lead) => lead.leadId);
  if (added.length > 0) {
    notes.push({ text: `${count(added.length, "new lead", "new leads")} added`, target: { kind: "leads", leadIds: added } });
  } else {
    const order = (detail: SearchDetail) => detail.leads.map((lead) => lead.leadId).join(" ");
    if (previous.leads.length > 1 && order(previous) !== order(next)) {
      notes.push({ text: "Leads ranked again", target: { kind: "leads", leadIds: [] } });
    }
  }

  const draftsBefore = new Map(previous.leads.flatMap((lead) => (lead.draft ? [[lead.draft.draftId, lead.draft.text] as const] : [])));
  const drafts = next.leads.flatMap((lead) => (lead.draft ? [lead.draft] : []));
  const newDrafts = drafts.filter((draft) => !draftsBefore.has(draft.draftId)).map((draft) => draft.draftId);
  const rewritten = drafts
    .filter((draft) => draftsBefore.has(draft.draftId) && draftsBefore.get(draft.draftId) !== draft.text)
    .map((draft) => draft.draftId);
  if (newDrafts.length > 0) {
    notes.push({ text: `${count(newDrafts.length, "reply draft", "reply drafts")} added`, target: { kind: "drafts", draftIds: newDrafts } });
  }
  if (rewritten.length > 0) {
    notes.push({
      text: `${count(rewritten.length, "draft", "drafts")} rewritten · waiting for your decision again`,
      target: { kind: "drafts", draftIds: rewritten },
    });
  }
  return notes;
};
