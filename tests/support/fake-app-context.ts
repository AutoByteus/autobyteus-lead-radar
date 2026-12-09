import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  ApplicationConfigurationError,
  type ApplicationAgentBinding,
  type ApplicationAgentEventStreamObserver,
  type ApplicationConfigurationSnapshot,
} from "@autobyteus/application-backend-sdk";
import type { LeadRadarContext } from "../../src/backend/domain/lead-radar-context.js";

const MIGRATION = join(import.meta.dirname, "../../src/backend/migrations/001_create_lead_radar_tables.sql");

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
  const db = new DatabaseSync(appDatabasePath);
  db.exec(readFileSync(MIGRATION, "utf8"));
  db.close();

  const bindings = new Map<string, ApplicationAgentBinding>();
  const observers = new Map<string, ApplicationAgentEventStreamObserver>();
  const calls = {
    startAgent: [] as Array<{ launchRequestId: string; text: string | undefined }>,
    terminate: [] as string[],
    delete: [] as string[],
    subscribe: [] as string[],
    unsubscribe: [] as string[],
    notifications: [] as Array<{ topic: string; payload: unknown }>,
    resolvedSecrets: [] as string[],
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
        observers.set(address.bindingId, observer);
        return { subscriptionId: `sub-${address.bindingId}`, unsubscribe: async () => { calls.unsubscribe.push(address.bindingId); } };
      },
      terminate: async (bindingId) => {
        calls.terminate.push(bindingId);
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
      sendInput: async () => { throw new Error("not used"); },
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
