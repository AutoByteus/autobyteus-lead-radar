import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  ApplicationConfigurationError,
  type ApplicationAgentBinding,
  type ApplicationAgentEventStreamObserver,
  type ApplicationAgentEvent,
  type ApplicationConfigurationSnapshot,
} from "@autobyteus/application-backend-sdk";
import type { LeadRadarContext } from "../../src/backend/domain/lead-radar-context.js";

const MIGRATIONS = join(import.meta.dirname, "../../src/backend/migrations");

/** Applies Lead Radar's migrations in order, as the host does. `upTo` stops after that file (an older version's database). */
export const applyMigrations = (databasePath: string, upTo?: string): void => {
  const db = new DatabaseSync(databasePath);
  try {
    for (const file of readdirSync(MIGRATIONS).filter((name) => name.endsWith(".sql")).sort()) {
      db.exec(readFileSync(join(MIGRATIONS, file), "utf8"));
      if (file === upTo) break;
    }
  } finally {
    db.close();
  }
};

/** The declared defaults with the required Tavily key set, as the host gives them once Studio let the user in. */
export const DEFAULT_SNAPSHOT: ApplicationConfigurationSnapshot = {
  values: {
    disclosureName: null,
    draftTone: "friendly",
    platforms: ["reddit", "hackernews", "indiehackers", "stackoverflow", "quora", "x", "linkedin", "devto", "medium"],
    maxLeads: 20,
  },
  secrets: { tavilyApiKey: "SET" },
};

export type FakeBindingStatus = ApplicationAgentBinding["status"];

const makeBinding = (launchRequestId: string, bindingId: string, status: FakeBindingStatus = "ATTACHED"): ApplicationAgentBinding => ({
  bindingId,
  applicationId: "lead-radar-test",
  launchRequestId,
  status,
  executionResourceRef: { source: "bundle", kind: "AGENT", localId: "lead-radar" },
  createdAt: "2026-11-30T10:00:00.000Z",
  updatedAt: "2026-11-30T10:00:00.000Z",
  terminatedAt: null,
  lastErrorMessage: null,
  runtime: { subject: "AGENT_RUN", agentRunId: `run-${bindingId}`, definitionId: "lead-radar", members: [] },
});

/** A framework double: real SQLite file with the real migration; scripted agent execution and notifications. */
export const createFakeAppContext = () => {
  const dir = mkdtempSync(join(tmpdir(), "lead-radar-test-"));
  const appDatabasePath = join(dir, "app.sqlite");
  applyMigrations(appDatabasePath);

  const bindings = new Map<string, ApplicationAgentBinding>();
  const observers = new Map<string, ApplicationAgentEventStreamObserver>();
  const calls = {
    startAgent: [] as Array<{ launchRequestId: string; text: string | undefined }>,
    terminate: [] as string[],
    delete: [] as string[],
    subscribe: [] as string[],
    unsubscribe: [] as string[],
    notifications: [] as Array<{ topic: string; payload: unknown }>,
    reopen: [] as string[],
    shutDownIfIdle: [] as string[],
    sendInput: [] as Array<{ bindingId: string; text: string | undefined }>,
    resolvedSecrets: [] as string[],
    /** The order of the run calls: `startAgent`, `subscribe`, `sendInput`, `terminate`. */
    sequence: [] as string[],
  };
  const behavior = {
    requireRunnableError: null as Error | null,
    startAgentError: null as Error | null,
    /** When startAgent throws, the framework may already have made the binding. */
    bindingBeforeStartAgentThrows: false,
    subscribeError: null as Error | null,
    /** What `agentExecution.delete` rejects with (AutoByteus refused or failed the run's delete); the binding then stays. */
    deleteError: null as Error | null,
    /** What `configuration.read()` returns; tests replace it to change the user's settings. */
    snapshot: DEFAULT_SNAPSHOT as ApplicationConfigurationSnapshot,
    /** What `configuration.resolveSecret("tavilyApiKey")` gives, or the error code it fails with. */
    tavilyKey: "tvly-synthetic-key-000" as string | "NOT_SET" | "VAULT_UNAVAILABLE",
    /** Whether the run is quiet at a turn end: `shutDownIfIdle` then ends the binding (TERMINATED) and answers true. */
    idleAtTurnEnd: true,
    /** What `agentExecution.reopen` rejects with (the node could not restore the run). */
    reopenError: null as Error | null,
    /** What `agentExecution.sendInput` rejects with (e.g. a runtime that is not signed in). */
    sendInputError: null as Error | null,
    /** A turn that ends at once: the run's stream sends this event while `sendInput` is still answering. */
    turnEndOnSend: null as ApplicationAgentEvent["event"] | null,
  };
  let bindingCounter = 0;

  const context: LeadRadarContext = {
    storage: { appDatabasePath } as LeadRadarContext["storage"],
    configuration: {
      read: async () => behavior.snapshot,
      resolveSecret: async (key) => {
        calls.resolvedSecrets.push(key);
        if (behavior.tavilyKey === "NOT_SET" || behavior.tavilyKey === "VAULT_UNAVAILABLE") {
          throw new ApplicationConfigurationError(behavior.tavilyKey, "The secret cannot be read.");
        }
        const value = behavior.tavilyKey;
        return { reveal: () => value, toString: () => "<redacted-secret>", toJSON: () => "<redacted-secret>" };
      },
    },
    publishNotification: async (topic, payload) => {
      calls.notifications.push({ topic, payload });
    },
    agentResources: {
      listAvailable: async () => [],
      requireRunnable: async () => {
        if (behavior.requireRunnableError) throw behavior.requireRunnableError;
        return {
          slotKey: "leadFinder",
          executionResourceRef: { source: "bundle", kind: "AGENT", localId: "lead-radar" },
          resourceKind: "AGENT",
          leaves: [{
            memberAddress: null,
            displayName: "Lead Radar",
            agentDefinitionId: "lead-radar",
            runtimeKind: "codex_app_server",
            llmModelIdentifier: "gpt-5.6-luna",
            llmConfig: null,
            workspaceRootPath: "/tmp/lead-radar-workspace",
          }],
          teamScopes: [],
        } as unknown as Awaited<ReturnType<LeadRadarContext["agentResources"]["requireRunnable"]>>;
      },
    },
    agentExecution: {
      startAgent: async (input) => {
        calls.startAgent.push({ launchRequestId: input.launchRequestId, text: input.initialInput?.text });
        calls.sequence.push("startAgent");
        const binding = makeBinding(input.launchRequestId, `binding-${++bindingCounter}`);
        if (behavior.startAgentError) {
          if (behavior.bindingBeforeStartAgentThrows) bindings.set(binding.bindingId, binding);
          throw behavior.startAgentError;
        }
        bindings.set(binding.bindingId, binding);
        return binding;
      },
      subscribeEventStream: async (address, observer) => {
        if (behavior.subscribeError) throw behavior.subscribeError;
        calls.subscribe.push(address.bindingId);
        calls.sequence.push("subscribe");
        observers.set(address.bindingId, observer);
        return { subscriptionId: `sub-${address.bindingId}`, unsubscribe: async () => { calls.unsubscribe.push(address.bindingId); } };
      },
      terminate: async (bindingId) => {
        calls.terminate.push(bindingId);
        calls.sequence.push("terminate");
        const binding = bindings.get(bindingId);
        if (!binding) return null;
        const ended = { ...binding, status: "TERMINATED" as const };
        bindings.set(bindingId, ended);
        return ended;
      },
      delete: async (bindingId) => {
        calls.delete.push(bindingId);
        if (behavior.deleteError) throw behavior.deleteError;
        bindings.delete(bindingId);
      },
      get: async (bindingId) => bindings.get(bindingId) ?? null,
      list: async (filter) => [...bindings.values()].filter((binding) => !filter?.status || binding.status === filter.status),
      findByLaunchRequestId: async (launchRequestId) =>
        [...bindings.values()].find((binding) => binding.launchRequestId === launchRequestId) ?? null,
      startAgentTeam: async () => { throw new Error("not used"); },
      sendInput: async ({ address, input }) => {
        calls.sendInput.push({ bindingId: address.bindingId, text: input.text });
        calls.sequence.push("sendInput");
        if (behavior.sendInputError) throw behavior.sendInputError;
        const binding = bindings.get(address.bindingId);
        if (!binding) throw new Error("No such binding.");
        const ended = behavior.turnEndOnSend;
        if (ended) void observers.get(address.bindingId)?.onEvent({ event: ended } as never);
        return binding;
      },
      reopen: async (bindingId) => {
        calls.reopen.push(bindingId);
        if (behavior.reopenError) throw behavior.reopenError;
        const binding = bindings.get(bindingId);
        if (!binding) throw new Error("No such binding.");
        if (binding.status !== "TERMINATED") return binding;
        const reopened = { ...binding, status: "ATTACHED" as const, terminatedAt: null };
        bindings.set(bindingId, reopened);
        return reopened;
      },
      shutDownIfIdle: async (bindingId) => {
        calls.shutDownIfIdle.push(bindingId);
        const binding = bindings.get(bindingId) ?? null;
        if (!binding || !behavior.idleAtTurnEnd || (binding.status !== "ATTACHED" && binding.status !== "FAILED")) {
          return { shutDown: false, binding };
        }
        const ended = { ...binding, status: "TERMINATED" as const };
        bindings.set(bindingId, ended);
        return { shutDown: true, binding: ended };
      },
    },
  };

  return {
    context,
    calls,
    behavior,
    bindings,
    observers,
    addBinding: (launchRequestId: string, status: FakeBindingStatus = "ATTACHED") => {
      const binding = makeBinding(launchRequestId, `binding-${++bindingCounter}`, status);
      bindings.set(binding.bindingId, binding);
      return binding;
    },
    /** Open the database the way the services do, for assertions on stored rows. */
    query: <T>(sql: string, ...params: Array<string | number>): T[] => {
      const reader = new DatabaseSync(appDatabasePath);
      try {
        return reader.prepare(sql).all(...params) as T[];
      } finally {
        reader.close();
      }
    },
    dispose: () => rmSync(dir, { recursive: true, force: true }),
  };
};

export type FakeAppContext = ReturnType<typeof createFakeAppContext>;
