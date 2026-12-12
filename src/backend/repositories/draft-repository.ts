import type { DatabaseSync } from "node:sqlite";
import type { DraftDecision, DraftRow } from "../domain/lead-radar-model.js";

type DraftDbRow = {
  draft_id: string;
  lead_id: string;
  text: string;
  edited_text: string | null;
  decision: DraftDecision;
  decided_at: string | null;
};

const COLUMNS = "draft_id, lead_id, text, edited_text, decision, decided_at";

const mapRow = (row: DraftDbRow): DraftRow => ({
  draftId: row.draft_id,
  leadId: row.lead_id,
  text: row.text,
  editedText: row.edited_text,
  decision: row.decision,
  decidedAt: row.decided_at,
});

export const createDraftRepository = (db: DatabaseSync) => ({
  insertPending(drafts: ReadonlyArray<{ draftId: string; leadId: string; text: string }>): void {
    const insert = db.prepare(
      `INSERT INTO drafts (${COLUMNS}) VALUES (?, ?, ?, NULL, 'pending', NULL)`,
    );
    for (const draft of drafts) {
      insert.run(draft.draftId, draft.leadId, draft.text);
    }
  },

  listBySearch(searchId: string): DraftRow[] {
    const rows = db
      .prepare(
        `SELECT ${COLUMNS.split(", ").map((column) => `d.${column}`).join(", ")}
           FROM drafts d JOIN leads l ON l.lead_id = d.lead_id
          WHERE l.search_id = ?`,
      )
      .all(searchId) as DraftDbRow[];
    return rows.map(mapRow);
  },

  /** The search that owns a draft, or null when the draft does not exist. */
  findSearchId(draftId: string): string | null {
    const row = db
      .prepare(
        `SELECT l.search_id AS search_id FROM drafts d JOIN leads l ON l.lead_id = d.lead_id WHERE d.draft_id = ?`,
      )
      .get(draftId) as { search_id: string } | undefined;
    return row?.search_id ?? null;
  },

  /**
   * The agent rewrote a draft at the user's request (DEC-007): its text is replaced, the user's edit dropped and the
   * draft waits for a decision again.
   */
  rewrite(draftId: string, text: string): void {
    db.prepare(
      `UPDATE drafts SET text = ?, edited_text = NULL, decision = 'pending', decided_at = NULL WHERE draft_id = ?`,
    ).run(text, draftId);
  },

  saveEditedText(draftId: string, text: string): void {
    db.prepare(`UPDATE drafts SET edited_text = ? WHERE draft_id = ?`).run(text, draftId);
  },

  setDecision(draftId: string, decision: DraftDecision, decidedAt: string | null): void {
    db.prepare(`UPDATE drafts SET decision = ?, decided_at = ? WHERE draft_id = ?`).run(
      decision,
      decidedAt,
      draftId,
    );
  },
});
