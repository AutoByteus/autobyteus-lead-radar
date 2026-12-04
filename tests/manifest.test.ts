import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { PLATFORMS } from "../src/backend/domain/platforms.js";
import backend from "../src/backend/index.js";

const root = join(import.meta.dirname, "..");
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

  it("declares no tool name the platform keeps for its own tools (the node refuses such an application at start)", () => {
    // The static Agent Tools of the AutoByteus platform (autobyteus-server-ts/src/agent-tools), as of 2026-12-04.
    // The node checks this only when it starts, so a collision is invisible to pack and validate (FW-023).
    const reserved = new Set([
      "close_tab", "create_sandbox", "delegate_task", "destroy_sandbox", "dom_snapshot", "edit_image", "generate_image",
      "generate_speech", "generate_video", "get_project_task", "list_available_agent_runtimes", "list_available_agents",
      "list_peer_nodes", "list_running_agents", "list_tabs", "navigate_to", "open_tab", "read_page", "run_in_sandbox",
      "run_script", "screenshot", "search_memory", "set_device_emulation", "submit_launch_choices", "submit_runtime_switch",
      "search_web", "read_url",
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
    expect(Object.keys(backend.commands ?? {}).sort()).toEqual(["saveDraftEdit", "setDraftDecision", "startSearch", "stopSearch"]);
  });
});
