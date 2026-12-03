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
