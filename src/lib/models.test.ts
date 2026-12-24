import { test } from "node:test";
import assert from "node:assert/strict";
import { toolModel } from "./models.ts";
import type { ModelInfo } from "./types.ts";

const models = [
  { id: "cursor:auto", provider: "cursor" },
  { id: "sonnet", provider: "claude" },
  { id: "openai:gpt", provider: "openai" },
] as ModelInfo[];
const on = { claude: true, openai: true, cursor: true };

test("a bot's chat never takes a model of a provider without the app's tools", () => {
  assert.equal(toolModel(null, "cursor:auto", models, {}, on), "sonnet");
  assert.equal(toolModel("cursor:auto", "openai:gpt", models, {}, on), "openai:gpt");
  assert.equal(toolModel("openai:gpt", "sonnet", models, {}, on), "openai:gpt");
});

test("with no such provider connected there is no model, and none is known before the list", () => {
  assert.equal(toolModel("sonnet", "sonnet", models, {}, { claude: false, openai: false, cursor: true }), null);
  assert.equal(toolModel(null, "sonnet", [], {}, on), undefined);
});
