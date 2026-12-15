import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { PLATFORMS } from "../../src/backend/domain/platforms.js";
import backend from "../../src/backend/index.js";

const root = join(import.meta.dirname, "../..");
const manifest = JSON.parse(readFileSync(join(root, "application.json"), "utf8")) as {
  agentTools: Array<{ name: string }>;
  configurationFields: Array<{ key: string; kind: string; options?: Array<{ value: string; label: string }> }>;
};

describe("the manifest agrees with the code", () => {
  it("offers exactly the platforms of the platform list, with their labels", () => {
    const field = manifest.configurationFields.find((candidate) => candidate.key === "platforms")!;
    expect(field.options).toEqual(PLATFORMS.map(({ value, label }) => ({ value, label })));
  });

  it("declares exactly the tools the backend handles", () => {
    expect(manifest.agentTools.map((tool) => tool.name).sort()).toEqual(Object.keys(backend.agentToolHandlers ?? {}).sort());
  });

  it("gives its agent every tool it declares (autobyteus-789 CR-001: a declaration is not a grant; the agent selects them)", () => {
    // The node exposes to a run only the tools its agent definition selects; validate checks only the selected names.
    const config = JSON.parse(readFileSync(join(root, "src/agents/lead-radar/agent-config.json"), "utf8")) as { toolNames: string[] };
    expect([...config.toolNames].sort()).toEqual(manifest.agentTools.map((tool) => tool.name).sort());
  });

  it("declares no tool name the platform keeps for its own tools (the node refuses such an application at start)", () => {
    // The static Agent Tools of the AutoByteus platform (autobyteus-server-ts/src/agent-tools), as of 2026-12-04.
    // The node checks this only when it starts, so a collision is invisible to pack and validate (FW-023).
    const reserved = new Set([
      "close_tab", "create_sandbox", "delegate_task", "destroy_sandbox", "dom_snapshot", "edit_image", "generate_image",
      "generate_speech", "generate_video", "get_project_task", "list_available_agent_runtimes", "list_available_agents",
      "list_peer_nodes", "list_running_agents", "list_tabs", "navigate_to", "open_tab", "read_page", "run_in_sandbox",
      "run_script", "screenshot", "search_memory", "set_device_emulation", "submit_launch_choices", "submit_runtime_switch",
    ]);
    expect(manifest.agentTools.map((tool) => tool.name).filter((name) => reserved.has(name))).toEqual([]);
  });

  it("declares the five settings the settings service reads", () => {
    expect(manifest.configurationFields.map((field) => `${field.key}:${field.kind}`)).toEqual([
      "disclosureName:text",
      "draftTone:choice",
      "platforms:multiChoice",
      "maxLeads:number",
      "tavilyApiKey:secret",
    ]);
  });

  it("answers the queries and commands the page calls", () => {
    expect(Object.keys(backend.queries ?? {}).sort()).toEqual(["getSearch", "getSettings", "listSearches"]);
    expect(Object.keys(backend.commands ?? {}).sort()).toEqual([
      "continueChat", "deleteSearch", "saveDraftEdit", "sendChatMessage", "setDraftDecision", "startSearch", "stopSearch",
    ]);
  });

  it("declares the chat tools and the frontend contract the chat panel needs (autobyteus-789)", () => {
    const raw = JSON.parse(readFileSync(join(root, "application.json"), "utf8")) as Record<string, unknown> & {
      agentTools: Array<{ name: string; inputSchema?: { properties?: Record<string, { enum?: string[]; pattern?: string }> } }>;
    };
    expect(JSON.stringify(raw)).toContain('"frontendSdkContractVersion":"7"');
    const names = raw.agentTools.map((tool) => tool.name);
    expect(names).toEqual(expect.arrayContaining(["rank_leads", "rewrite_drafts"]));
    const tavily = raw.agentTools.find((tool) => tool.name === "search_tavily")!;
    expect(JSON.stringify(tavily)).toContain('"timeRange"');
    expect(JSON.stringify(tavily)).toMatch(/"day","week","month","year"/);
  });
});
