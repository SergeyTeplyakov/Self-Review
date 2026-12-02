import { test } from "node:test";
import assert from "node:assert/strict";
import { prepareRendererSource } from "./load-app.mjs";
import { agentRunModelsHtml, createSettingsApi } from "./modules.mjs";

test("renderer test imports resolve regardless of named-import order", () => {
    const imports = [
        'import { createSettingsApi } from "./settings-api.mjs";',
        'import { agentRunModelsHtml as renderModels } from "./agent-run-models.mjs";',
    ];
    const first = prepareRendererSource(`${imports.join("\n")}\nconst ready = true;`);
    const reversed = prepareRendererSource(`${imports.reverse().join("\n")}\nconst ready = true;`);

    assert.equal(first.source.trim(), "const ready = true;");
    assert.equal(reversed.source.trim(), "const ready = true;");
    assert.equal(first.bindings.createSettingsApi, createSettingsApi);
    assert.equal(first.bindings.renderModels, agentRunModelsHtml);
    assert.deepEqual(reversed.bindings, first.bindings);
});

test("renderer test imports resolve by module specifier, not only export name", () => {
    assert.throws(() => prepareRendererSource('import { agentRunModelsHtml } from "./settings-api.mjs";'),
        /Module \.\/settings-api\.mjs does not export agentRunModelsHtml\./);
    assert.throws(() => prepareRendererSource('import { agentRunModelsHtml } from "./missing.mjs";'),
        /Register renderer module \.\/missing\.mjs in test\/modules\.mts/);
});
