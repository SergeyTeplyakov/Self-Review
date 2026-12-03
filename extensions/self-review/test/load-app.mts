import { readFile } from "node:fs/promises";
import vm from "node:vm";
import * as ts from "typescript";
import { rendererModuleExports } from "./modules.mjs";

export function prepareRendererSource(source: string): { source: string; bindings: Record<string, unknown> } {
    const file = ts.createSourceFile("app.js", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
    const bindings: Record<string, unknown> = {};
    const imports: Array<{ start: number; end: number }> = [];
    for (const statement of file.statements) {
        if (!ts.isImportDeclaration(statement)) continue;
        const namedBindings = statement.importClause?.namedBindings;
        if (!namedBindings || !ts.isNamedImports(namedBindings)) {
            throw new Error("The renderer test harness supports named imports only.");
        }
        const specifier = ts.isStringLiteral(statement.moduleSpecifier) ? statement.moduleSpecifier.text : statement.moduleSpecifier.getText(file);
        if (!Object.hasOwn(rendererModuleExports, specifier)) {
            throw new Error(`Register renderer module ${specifier} in test/modules.mts before loading the renderer.`);
        }
        const moduleExports = rendererModuleExports[specifier]!;
        for (const element of namedBindings.elements) {
            const exported = element.propertyName?.text ?? element.name.text;
            if (!Object.hasOwn(moduleExports, exported)) {
                throw new Error(`Module ${specifier} does not export ${exported}.`);
            }
            bindings[element.name.text] = moduleExports[exported];
        }
        imports.push({ start: statement.getStart(file), end: statement.end });
    }
    let appSource = source;
    for (const range of imports.reverse()) {
        appSource = appSource.slice(0, range.start) + appSource.slice(range.end);
    }
    return { source: appSource, bindings };
}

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

// Run the emitted browser module in a VM while resolving its named imports from the test module registry.
export async function loadApp(context: vm.Context) {
    const source = await readFile(new URL("../dist/web/app.js", import.meta.url), "utf8");
    const prepared = prepareRendererSource(source);
    Object.assign(context, {
        ...prepared.bindings,
        URL,
        Element: MockElement,
        HTMLElement: MockElement,
        HTMLInputElement: MockInputElement,
        HTMLTextAreaElement: MockTextAreaElement,
        HTMLSelectElement: MockSelectElement,
        HTMLButtonElement: MockButtonElement,
    });
    vm.runInContext(prepared.source, context);
}
