import { DatabaseSync } from "node:sqlite";

/**
 * The server process opens this same file on every backend call (page queries, tool calls, event dispatch), so a
 * connection must wait for a busy database instead of failing at once with "database is locked" (CR-004).
 */
const BUSY_TIMEOUT_MS = 5000;

export const withAppDatabase = <T>(appDatabasePath: string, fn: (db: DatabaseSync) => T): T => {
  const db = new DatabaseSync(appDatabasePath, { timeout: BUSY_TIMEOUT_MS });
  try {
    return fn(db);
  } finally {
    db.close();
  }
};

/** Each transaction reads and then writes, so it takes the write lock first (a deferred one fails at once when it must upgrade). */
export const withTransaction = <T>(db: DatabaseSync, fn: () => T): T => {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = fn();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    try {
      db.exec("ROLLBACK");
    } catch {
      // no-op
    }
    throw error;
  }
};

export const parseJson = <T>(value: string | null): T | null => {
  if (!value) {
    return null;
  }
  return JSON.parse(value) as T;
};

export const stringifyJson = (value: unknown): string => JSON.stringify(value);
