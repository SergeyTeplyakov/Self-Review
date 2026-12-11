import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { distributionBuildId, normalizeDistributionLineEndings } from "./distribution-fingerprint.mjs";
import { publishDirectory } from "./publish-distribution.mjs";
import { watcherDistribution } from "./watcher-fixture.mjs";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../");
const fixtureIndex = process.argv.indexOf("--watcher-fixture");
const fixture = fixtureIndex < 0 ? undefined : process.argv[fixtureIndex + 1];
if (fixtureIndex >= 0 && (!fixture || fixture.startsWith("--"))) throw new Error("--watcher-fixture requires a fixture.");
const distributionRoot = fixture ? watcherDistribution(repositoryRoot, fixture) : path.join(repositoryRoot, "extensions", "self-review", "dist");
const sourceRoot = fixture ? path.join(path.dirname(distributionRoot), "source") : repositoryRoot;
const extensionRoot = path.join(sourceRoot, "extensions", "self-review");
const toolsDistributionRoot = path.join(repositoryRoot, ".build", "extensions", "self-review");
const compiler = path.join(repositoryRoot, "node_modules", "typescript", "bin", "tsc");

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function distributionFiles(directory: string): string[] {
    return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
        const file = path.join(directory, entry.name);
        return entry.isDirectory() ? distributionFiles(file) : [file];
    });
}

function compile(project: string, output: string): Promise<void> {
    return new Promise((resolve, reject) => {
        const child = spawn(process.execPath, [
            compiler, "-p", path.join(extensionRoot, project), "--outDir", output,
        ], { cwd: repositoryRoot, stdio: "inherit" });
        child.once("error", reject);
        child.once("exit", (code, signal) => {
            if (code === 0) resolve();
            else reject(new Error(`Compiling ${project} failed (${signal ?? code}).`));
        });
    });
}

async function build(staged: string) {
    const webOutput = path.join(staged, "web");
    const webStaged = `${staged}-web`;
    // Both projects compile at once. The node project also emits the shared web modules
    // it imports; the web project emits all of them, so its output replaces that directory.
    const compiled = await Promise.allSettled([
        compile("tsconfig.node.build.json", staged),
        compile("tsconfig.web.build.json", webStaged),
    ]);
    const failure = compiled.find((result) => result.status === "rejected");
    if (failure) throw failure.reason;
    const providerFiles = distributionFiles(staged);
    rmSync(webOutput, { recursive: true, force: true });
    renameSync(webStaged, webOutput);

    for (const asset of ["index.html", "styles.css"]) {
        copyFileSync(path.join(extensionRoot, "web", asset), path.join(webOutput, asset));
    }
    for (const directory of ["bundled-skills", "review-commands"]) {
        cpSync(path.join(extensionRoot, directory), path.join(staged, directory), { recursive: true });
    }

    const marketplace: unknown = JSON.parse(readFileSync(path.join(sourceRoot, ".github", "plugin", "marketplace.json"), "utf8"));
    const selfReviewPlugin = isRecord(marketplace) && Array.isArray(marketplace.plugins)
        ? marketplace.plugins.find((plugin) => isRecord(plugin) && plugin.name === "self-review-canvas")
        : undefined;
    if (!isRecord(selfReviewPlugin) || typeof selfReviewPlugin.version !== "string" || !selfReviewPlugin.version.trim()) {
        throw new Error("The Self-Review plugin metadata has no valid version.");
    }
    normalizeDistributionLineEndings(distributionFiles(staged));
    const hashes = (root: string, files: string[]) => Object.fromEntries(files.sort().map((file) => [
        path.relative(root, file).split(path.sep).join("/"),
        createHash("sha256").update(readFileSync(file)).digest("hex"),
    ]));
    const providerBuildId = createHash("sha256").update(JSON.stringify(hashes(staged, providerFiles))).digest("hex");
    const guard = path.join(webOutput, "provider-build.mjs");
    const marker = "__SELF_REVIEW_PROVIDER_BUILD__";
    const guardSource = readFileSync(guard, "utf8");
    if (!guardSource.includes(marker)) throw new Error("Provider build identity marker is missing.");
    writeFileSync(guard, guardSource.replace(marker, providerBuildId));
    for (const file of providerFiles) {
        if (file === guard) continue;
        const relative = path.relative(path.dirname(file), guard).split(path.sep).join("/");
        const specifier = relative.startsWith(".") ? relative : `./${relative}`;
        writeFileSync(file, `import { assertProviderBuild as __selfReviewAssertBuild } from ${JSON.stringify(specifier)};\n`
            + `__selfReviewAssertBuild(${JSON.stringify(providerBuildId)});\n` + readFileSync(file, "utf8"));
    }
    // The Node compiler's outputs include shared browser modules imported by the provider.
    writeFileSync(path.join(staged, "browser-assets.json"), `${JSON.stringify({
        providerBuildId,
        provider: hashes(staged, providerFiles),
        web: hashes(webOutput, distributionFiles(webOutput)),
    }, null, 2)}\n`);
    const files = distributionFiles(staged);
    const buildId = distributionBuildId(staged, files);
    writeFileSync(path.join(staged, "version.json"), `${JSON.stringify({
        version: selfReviewPlugin.version,
        buildId,
    }, null, 2)}\n`);
}

const stagingRoot = mkdtempSync(path.join(repositoryRoot, ".build", "self-review-dist-"));
try {
    const staged = path.join(stagingRoot, "dist");
    const stagedTools = path.join(stagingRoot, "tools");
    await build(staged);
    if (process.argv.includes("--check")) {
        const relativeFiles = (root: string) => distributionFiles(root)
            .map((file) => path.relative(root, file)).sort();
        const expected = relativeFiles(staged);
        const actual = existsSync(distributionRoot) ? relativeFiles(distributionRoot) : [];
        if (JSON.stringify(expected) !== JSON.stringify(actual) ||
            expected.some((file) => !readFileSync(path.join(staged, file)).equals(readFileSync(path.join(distributionRoot, file))))) {
            throw new Error("Checkout distribution is missing or stale; run npm run build.");
        }
    } else {
        if (!fixture) {
            cpSync(staged, stagedTools, { recursive: true });
            const entry = path.join(stagingRoot, "extension.mjs");
            copyFileSync(path.join(extensionRoot, "extension.mjs"), entry);
            const toolsEntry = path.join(toolsDistributionRoot, "extension.mjs");
            if (!existsSync(toolsEntry) || !readFileSync(entry).equals(readFileSync(toolsEntry))) renameSync(entry, toolsEntry);
            publishDirectory(stagedTools, path.join(toolsDistributionRoot, "dist"));
        }
        publishDirectory(staged, distributionRoot);
    }
} finally {
    rmSync(stagingRoot, { recursive: true, force: true });
}
