import { readFile } from "node:fs/promises";
import vm from "node:vm";
import { agentReviewsView, createSettingsApi, FINDING_SEVERITIES, isActiveAgentRun, isCriticality, isPonytailLineEstimate, isReviewDesign, REVIEW_DESIGNS, reviewDesignView, reviewDesignHtml, REVIEW_COMMANDS, reviewCommandSuggestions } from "./modules.mjs";

export class MockElement {
    readonly tagName: string;
    dataset: Record<string, string> = {};
    name = "";
    value = "";
    checked = false;
    type = "";
    innerHTML = "";
    textContent = "";
    className = "";
    hidden = false;
    inert = false;
    scrollTop = 0;
    open?: boolean;
    classList = { toggle: (_name: string, _force?: boolean) => false };
    closest(_selector: string): MockElement | null {
        return this;
    }
    querySelector(_selector: string): MockElement | null {
        return null;
    }
    querySelectorAll(_selector: string): MockElement[] {
        return [];
    }
    contains(_node: unknown): boolean {
        return false;
    }

    constructor(tagName = "DIV") {
        this.tagName = tagName;
    }

    focus(): void {}

    static [Symbol.hasInstance](value: unknown): boolean {
        return typeof value === "object" && value !== null &&
            ("tagName" in value || "dataset" in value || "name" in value || "closest" in value);
    }
}

class MockInputElement extends MockElement {
    static [Symbol.hasInstance](value: unknown): boolean {
        return value instanceof MockElement && "checked" in value && "name" in value;
    }
}

class MockTextAreaElement extends MockElement {
    static [Symbol.hasInstance](value: unknown): boolean {
        return value instanceof MockElement && "value" in value && !("checked" in value);
    }
}

class MockSelectElement extends MockElement {
    static [Symbol.hasInstance](value: unknown): boolean {
        return value instanceof MockElement && "value" in value && !("checked" in value);
    }
}

class MockButtonElement extends MockElement {
    static [Symbol.hasInstance](value: unknown): boolean {
        return value instanceof MockElement && value.tagName === "BUTTON";
    }
}

// Keep the renderer's existing classic-script VM harness, using its real imported API.
export async function loadApp(context: vm.Context) {
    const source = await readFile(new URL("../dist/web/app.js", import.meta.url), "utf8");
    const declarations = [
        'import { createSettingsApi } from "./settings-api.mjs";',
        'import { isCriticality, isPonytailLineEstimate } from "./contracts.mjs";',
        'import { REVIEW_COMMANDS, reviewCommandSuggestions } from "./review-commands.mjs";',
        'import { agentReviewsView, FINDING_SEVERITIES, isActiveAgentRun } from "./agent-reviews-view.mjs";',
        'import { isReviewDesign, REVIEW_DESIGNS, reviewDesignView } from "./review-design-prototype-view.mjs";',
        'import { reviewDesignHtml } from "./review-design-prototype.mjs";',
    ];
    if (!declarations.every((declaration) => source.includes(declaration))) throw new Error("Update the renderer test harness for its module imports.");
    Object.assign(context, {
        createSettingsApi,
        REVIEW_COMMANDS,
        reviewCommandSuggestions,
        agentReviewsView,
        FINDING_SEVERITIES,
        isCriticality, isPonytailLineEstimate,
        isReviewDesign, REVIEW_DESIGNS, reviewDesignView, reviewDesignHtml,
        isActiveAgentRun,
        URL,
        Element: MockElement,
        HTMLElement: MockElement,
        HTMLInputElement: MockInputElement,
        HTMLTextAreaElement: MockTextAreaElement,
        HTMLSelectElement: MockSelectElement,
        HTMLButtonElement: MockButtonElement,
    });
    vm.runInContext(declarations.reduce((script, declaration) => script.replace(declaration, ""), source), context);
}
