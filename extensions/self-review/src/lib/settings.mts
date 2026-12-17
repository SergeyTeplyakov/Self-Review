// @ts-check
// Per-repository user settings, kept in the extension's user-local data and never written into the repository.
import path from "node:path";
import { lstat, readdir, readFile, realpath } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import * as gitDefault from "./git-process.mjs";
import { agentReviewDefaults, settingsPatch, isCommentConcurrency, isDeliveryMode, isRecord, ReviewError } from "../web/contracts.mjs";
import type { AgentReviewDefaults, DeliveryChoice, DeliveryMode, GitRunner, InstructionMapping, Log, RepoSettings, SettingsDocument, SettingsStore, StoredRepoSettings } from "../../types/contracts.js";
export { DELIVERY_MODES } from "../web/contracts.mjs";

function storedAutoSave(entry: StoredRepoSettings | null): boolean | undefined {
    if (typeof entry?.autoSaveLearnedRules === "boolean") return entry.autoSaveLearnedRules;
    if (entry?.learning === "auto") return true;
    if (entry?.learning === "off" || entry?.learning === "suggest") return false;
    return undefined;
}

function autoSaveEnabled(entry: StoredRepoSettings | null): boolean {
    return storedAutoSave(entry) ?? (entry?.autoSaveLearnedRules === undefined && entry?.learning === undefined);
}

function storedInstructionMappings(entry: StoredRepoSettings | null): InstructionMapping[] {
    const value = entry?.instructionMappings;
    if (value === undefined) return [];
    if (!Array.isArray(value) || !value.every((mapping: unknown) => isRecord(mapping)
        && typeof mapping.pathPrefix === "string" && typeof mapping.instructionRoot === "string"
        && typeof mapping.splitLanguageSpecific === "boolean")) {
        throw new ReviewError("invalid_input", "Stored instruction mappings are invalid.");
    }
    return value;
}

// When the agent receives the reviewer's comments:
//   immediate - each comment is sent as soon as it is posted
//   batch     - comments wait as drafts until the reviewer submits them together
//   ask       - each review asks the reviewer to choose immediate or batch
/** @type {import("../../types/contracts.js").DeliveryMode} */
export const DEFAULT_DELIVERY: DeliveryMode = "immediate";

// The delivery mode in effect for one review, or null while an ask-mode review is undecided.
/** @param {unknown} repoMode @param {{deliveryMode?: unknown} | null} [review]
 * @returns {import("../../types/contracts.js").DeliveryChoice} */
export function resolveDelivery(repoMode: unknown, review?: { deliveryMode?: unknown } | null): DeliveryChoice {
    const mode = isDeliveryMode(repoMode) ? repoMode : DEFAULT_DELIVERY;
    if (mode !== "ask") return mode;
    return review?.deliveryMode === "immediate" || review?.deliveryMode === "batch" ? review.deliveryMode : null;
}

/** @type {Record<string, string>} */
const DEFAULT_PORTS: Record<string, string> = { http: "80", https: "443", ssh: "22", "git+ssh": "22", "ssh+git": "22", git: "9418" };

// Hosts that match owner and repository names case-insensitively. Other servers may be case-sensitive,
// so their paths keep their case and a differently cased remote is asked about separately.
const CASE_INSENSITIVE_HOST = /^(?:(?:ssh\.)?github\.com|[^.]+\.ghe\.com|gitlab\.com|bitbucket\.org|(?:ssh\.)?dev\.azure\.com|(?:[^.]+\.)?visualstudio\.com)$/;

// Reduces equivalent remote spellings (https, ssh, scp-style, credentials, default port, .git) to host/owner/repo.
// A non-default port is kept, since it can name a different server.
/** @param {unknown} url */
export function normalizeRemoteUrl(url: unknown): string {
    let value = String(url ?? "").trim().replace(/\\/g, "/");
    const scp = /^(?:([^@/\s]+)@)?([^:/\s]{2,}):(?!\/\/)(.+)$/.exec(value);
    if (scp && !value.includes("://")) {
        const [, user, host, remotePath] = scp;
        if (!CASE_INSENSITIVE_HOST.test(host.toLowerCase()) && !remotePath.startsWith("/")) {
            // On generic SSH servers this path is relative to this particular user's home.
            return `ssh-home:${user ?? ""}@${host.toLowerCase()}/${remotePath.replace(/\.git\/*$/i, "").replace(/\/+$/, "")}`;
        }
        value = `${host}/${remotePath.replace(/^\/+/, "")}`;
    } else {
        const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(value)?.[1].toLowerCase();
        value = value.replace(/^[a-z][a-z0-9+.-]*:\/\//i, "").replace(/^[^@/]*@/, "");
        value = value.replace(/^([^/:]+):(\d+)(?=\/|$)/, (all, host, port) => (scheme && DEFAULT_PORTS[scheme] === port ? host : all));
    }
    value = value.replace(/\.git\/*$/i, "").replace(/\/+$/, "");
    const slash = value.indexOf("/");
    const host = (slash < 0 ? value : value.slice(0, slash)).toLowerCase();
    const rest = slash < 0 ? "" : value.slice(slash);
    return host + (CASE_INSENSITIVE_HOST.test(host.replace(/:\d+$/, "")) ? rest.toLowerCase() : rest);
}

// Case-insensitive file systems (the Windows and macOS defaults) fold a path's case; others keep it.
/** @param {string} [platform] */
export function pathCaseSensitive(platform = process.platform): boolean {
    return platform !== "win32" && platform !== "darwin";
}

/** @param {string} p @param {string} [platform] */
export function pathKey(p: string, platform = process.platform): string {
    return pathCaseSensitive(platform) ? p : p.toLowerCase();
}

export function validateMappingPrefixes(mappings: InstructionMapping[]): void {
    if (new Set(mappings.map((mapping) => pathKey(mapping.pathPrefix))).size !== mappings.length) {
        throw new ReviewError("invalid_input", "Instruction mapping path prefixes must be unique.");
    }
}

export function selectInstructionMapping(mappings: InstructionMapping[], reviewedPath: string): InstructionMapping | null {
    const file = pathKey(reviewedPath.replace(/\\/g, "/").replace(/^\.\/+/, ""));
    return [...mappings]
        .filter((mapping) => {
            const prefix = pathKey(mapping.pathPrefix);
            return !prefix || file === prefix || file.startsWith(`${prefix}/`);
        })
        .sort((a, b) => b.pathPrefix.length - a.pathPrefix.length)[0] ?? null;
}

// Git treats a URL without a scheme or an scp-style host as a local path, relative to the repository.
/** @param {string} url @param {string} repoRoot */
function localRemotePath(url: string, repoRoot: string): string | null {
    const value = url.trim();
    if (/^file:\/\//i.test(value)) {
        try {
            return fileURLToPath(value);
        } catch {
            return path.resolve(repoRoot, decodeURIComponent(value.replace(/^file:\/\//i, "")));
        }
    }
    if (value.includes("://")) return null;
    if (/^(?:[^@/\\\s]+@)?[^:/\\\s]{2,}:/.test(value)) return null;
    return path.resolve(repoRoot, value);
}

/** @param {string} url */
function remoteName(url: string): string {
    const cleaned = String(url).trim().replace(/\\/g, "/").replace(/\/+$/, "").replace(/\.git$/i, "");
    return cleaned.split(/[/:]/).pop() || cleaned;
}

type RepoIdentity = { key: string; name: string; localPath?: string };
type LocalIdentities = Map<string, { fingerprint: string; identity: RepoIdentity }>;

// A .git directory always names itself; a .git file names a linked or separate Git directory.
async function checkoutFingerprint(repoRoot: string): Promise<string | null> {
    try {
        const dotGit = path.join(repoRoot, ".git");
        const entry = await lstat(dotGit);
        if (entry.isDirectory()) return "directory";
        return entry.isFile() ? `file:${await readFile(dotGit, "utf8")}` : null;
    } catch {
        return null;
    }
}

// Section names are case-insensitive; `[include]` and `[includeIf "..."]` read settings from other files.
const configInclude = /^\s*\[\s*include(?:if)?\b/im;

// The identity reads core.worktree and core.bare from the shared config files, so their contents
// fingerprint it. An included file can change while they stay the same, so a config with an include is never cached.
// Global and system config are not fingerprinted: core.worktree or core.bare there would apply to every repository.
async function localFingerprint(checkout: string, commonDir: string): Promise<string | null> {
    const parts: (string | null)[] = [checkout];
    for (const name of ["config", "config.worktree"]) {
        try {
            const text = await readFile(path.join(commonDir, name), "utf8");
            if (configInclude.test(text)) return null;
            parts.push(text);
        } catch (error) {
            if (!missingPath(error)) return null;
            parts.push(null);
        }
    }
    return JSON.stringify(parts);
}

// The origin remote identifies a repository so a setting follows it across branches and worktrees;
// without a remote the shared git directory stands in.
// The remote is read every time. A remote-less identity costs three more Git processes, so
// `localIdentities` keeps it while the .git entry and the shared config it came from are unchanged
// and that config includes no other file.
/** @param {string} repoRoot @param {import("../../types/contracts.js").GitRunner} [git] */
async function resolveRepoIdentity(repoRoot: string, git: GitRunner, localIdentities?: LocalIdentities): Promise<RepoIdentity> {
    const remote = await git.runGit(repoRoot, ["config", "--get", "remote.origin.url"], { allowFail: true });
    const url = remote.ok ? remote.stdout.trim() : "";
    if (url) {
        const local = localRemotePath(url, repoRoot);
        if (local) return { key: `remote:file:${pathKey(local)}`, name: remoteName(url) };
        return { key: `remote:${normalizeRemoteUrl(url)}`, name: remoteName(url) };
    }
    // Fingerprints are taken before the Git reads they guard, so a change during a read is seen next time.
    const checkout = localIdentities ? await checkoutFingerprint(repoRoot) : null;
    const cached = checkout ? localIdentities?.get(repoRoot) : undefined;
    if (checkout && cached?.identity.localPath && cached.fingerprint === await localFingerprint(checkout, cached.identity.localPath)) {
        return cached.identity;
    }
    const common = await git.runGit(repoRoot, ["rev-parse", "--git-common-dir"], { allowFail: true });
    const dir = common.ok ? common.stdout.trim() : "";
    const root = dir ? path.resolve(repoRoot, dir) : path.resolve(repoRoot);
    let fingerprint = checkout && dir ? await localFingerprint(checkout, root) : null;
    let nameRoot = repoRoot;
    if (dir) {
        const worktree = await git.runGit(repoRoot, ["--git-dir", root, "config", "--path", "--default", "", "--get", "core.worktree"], { allowFail: true });
        if (!worktree.ok) fingerprint = null;
        const configured = worktree.ok ? worktree.stdout.trim() : "";
        if (configured) nameRoot = path.resolve(root, configured);
        else {
            const bare = await git.runGit(repoRoot, ["--git-dir", root, "rev-parse", "--is-bare-repository"], { allowFail: true });
            if (!bare.ok) fingerprint = null;
            if (bare.ok && bare.stdout.trim() === "true") nameRoot = root;
            else if (path.basename(root) === ".git" && root === path.resolve(repoRoot, ".git")) nameRoot = path.dirname(root);
        }
    }
    const name = path.basename(nameRoot);
    const identity = { key: `local:${pathKey(root)}`, name, localPath: root };
    if (fingerprint) localIdentities?.set(repoRoot, { fingerprint, identity });
    else localIdentities?.delete(repoRoot);
    return identity;
}

export async function repoIdentity(repoRoot: string, git: GitRunner = gitDefault): Promise<{ key: string; name: string }> {
    const { key, name } = await resolveRepoIdentity(repoRoot, git);
    return { key, name };
}

function missingPath(error: unknown): boolean {
    return error instanceof Error && "code" in error && (error.code === "ENOENT" || error.code === "ENOTDIR");
}

async function legacyLocalPaths(key: string): Promise<{ paths: string[]; error?: unknown }> {
    const stored = key.slice("local:".length);
    if (stored.includes("\0")) throw new Error("Stored repository settings path contains a null character.");
    if (process.platform !== "darwin") return { paths: [await realpath(stored)] };
    const absolute = path.resolve(stored);
    const root = path.parse(absolute).root;
    let candidates = [root];
    let recoveryError: unknown;
    for (const part of absolute.slice(root.length).split(path.sep).filter(Boolean)) {
        const next: string[] = [];
        for (const parent of candidates) {
            try {
                for (const name of await readdir(parent)) {
                    if (pathKey(name) === pathKey(part)) next.push(path.join(parent, name));
                }
            } catch (error) {
                if (!missingPath(error)) recoveryError ??= error;
            }
        }
        if (next.length > 128) throw new ReviewError("conflict", "A legacy repository settings path has too many case-equivalent matches.");
        candidates = next;
        if (!candidates.length) return { paths: [], error: recoveryError };
    }
    const resolved: string[] = [];
    for (const candidate of candidates) {
        try {
            resolved.push(await realpath(candidate));
        } catch (error) {
            if (!missingPath(error)) recoveryError ??= error;
        }
    }
    return { paths: [...new Set(resolved)], error: recoveryError };
}

async function settingsKey(settings: SettingsDocument, identity: { key: string; localPath?: string }, log: Log): Promise<{ key: string; existingKey: string }> {
    if (!identity.localPath) return { key: identity.key, existingKey: identity.key };
    const physical = await realpath(identity.localPath);
    const target = process.platform === "darwin" ? physical : pathKey(physical);
    const canonical = `${process.platform === "darwin" ? "local-real:" : "local:"}${target}`;
    const matches: string[] = [];
    for (const candidate of Object.keys(settings.repos)) {
        const isPhysical = candidate.startsWith("local-real:");
        if (!isPhysical && !candidate.startsWith("local:")) continue;
        if (candidate === canonical || (process.platform !== "darwin" && candidate === identity.key)) {
            matches.push(candidate);
            continue;
        }
        try {
            const recovery = isPhysical ? { paths: [await realpath(candidate.slice("local-real:".length))] } : await legacyLocalPaths(candidate);
            const { paths, error } = recovery;
            const resolved = paths.map((value) => process.platform === "darwin" ? value : pathKey(value));
            if (resolved.includes(target)) {
                if (error) throw new ReviewError("conflict", "A legacy repository settings path could not be fully resolved; resolve the settings entry before changing it.");
                if (new Set(resolved).size > 1) throw new ReviewError("conflict", "A legacy repository settings path is ambiguous; resolve the settings entries before changing them.");
                matches.push(candidate);
            }
            if (error) log(`Could not resolve a stored repository settings path: ${error instanceof Error ? error.message : String(error)}`, "warning");
        } catch (error) {
            if (error instanceof ReviewError && error.code === "conflict") throw error;
            if (missingPath(error)) continue;
            log(`Could not resolve a stored repository settings path: ${error instanceof Error ? error.message : String(error)}`, "warning");
        }
    }
    if (matches.length > 1) throw new ReviewError("conflict", "Multiple settings entries refer to the same repository; resolve them before changing settings.");
    return { key: canonical, existingKey: matches[0] ?? canonical };
}

export class SettingsService {
    private readonly store: SettingsStore;
    private readonly git: GitRunner;
    private readonly log: Log;
    private readonly localIdentities: LocalIdentities = new Map();

    constructor({ store, git = gitDefault, log = () => {} }: { store: SettingsStore; git?: GitRunner; log?: Log }) {
        this.store = store;
        this.git = git;
        this.log = log;
    }

    // Agent review defaults belong to the user, not a repository or canvas panel.
    async getAgentReview(): Promise<AgentReviewDefaults | null> {
        const defaults = (await this.store.readSettings()).agentReview;
        return defaults == null ? null : this.validateAgentReview(defaults);
    }

    /** @param {unknown} defaults */
    validateAgentReview(defaults: unknown): AgentReviewDefaults {
        return agentReviewDefaults(defaults);
    }

    /** @param {unknown} defaults */
    async updateAgentReview(defaults: unknown): Promise<AgentReviewDefaults | null> {
        const value = defaults === null ? null : this.validateAgentReview(defaults);
        if (value && value.models.length < 2) throw new ReviewError("invalid_input", "Choose at least two reviewers for unanimous agent review.");
        await this.store.updateSettings((settings) => {
            if (value === null) delete settings.agentReview;
            else settings.agentReview = value;
        });
        return value;
    }

    // An unreadable settings file never enables automatic writes.
    /** @param {string} repoRoot @returns {Promise<import("../../types/contracts.js").RepoSettings>} */
    async get(repoRoot: string): Promise<RepoSettings> {
        return this.read(await this.identity(repoRoot));
    }

    async autoSaveForWrite(repoRoot: string): Promise<boolean> {
        return (await this.read(await this.identity(repoRoot), "write")).autoSaveLearnedRules;
    }

    private identity(repoRoot: string): Promise<RepoIdentity> {
        return resolveRepoIdentity(repoRoot, this.git, this.localIdentities);
    }

    private async read(identity: RepoIdentity, purpose: "display" | "write" = "display"): Promise<RepoSettings> {
        let entry: StoredRepoSettings | null = null;
        let settings: SettingsDocument | null = null;
        try {
            settings = await this.store.readSettings();
        } catch (err) {
            if (purpose === "write") {
                if (err instanceof SyntaxError) throw new Error("settings.json contains invalid JSON.");
                throw err;
            }
            this.log(`settings unreadable: ${err instanceof Error ? err.message : String(err)}`);
        }
        if (settings) entry = settings.repos[(await settingsKey(settings, identity, this.log)).existingKey] ?? null;
        const autoSave = storedAutoSave(entry);
        const instructionMappings = storedInstructionMappings(entry);
        return {
            repoName: identity.name,
            autoSaveLearnedRules: settings !== null && autoSaveEnabled(entry),
            delivery: isDeliveryMode(entry?.delivery) ? entry.delivery : DEFAULT_DELIVERY,
            instructionMappings,
            ...(instructionMappings.length ? { pathCaseSensitive: pathCaseSensitive() } : {}),
            ...(isCommentConcurrency(entry?.commentConcurrency) ? { commentConcurrency: entry.commentConcurrency } : {}),
            configured: autoSave !== undefined,
            dismissed: entry?.promptDismissed === true,
        };
    }

    /** @param {string} repoRoot @param {unknown} [input] */
    async update(repoRoot: string, input: unknown = {}): Promise<RepoSettings> {
        const patch = settingsPatch(input);
        const identity = await this.identity(repoRoot);
        await this.store.updateSettings(async (settings) => {
            const { key, existingKey } = await settingsKey(settings, identity, this.log);
            const entry = { ...settings.repos[existingKey] };
            const autoSave = patch.autoSaveLearnedRules ?? storedAutoSave(entry);
            if (autoSave !== undefined) {
                entry.autoSaveLearnedRules = autoSave;
                delete entry.learning;
            }
            if (patch.delivery !== undefined) entry.delivery = patch.delivery;
            // Store every explicit choice, including serial (1), so it survives the parallel default.
            if (patch.commentConcurrency !== undefined) entry.commentConcurrency = patch.commentConcurrency;
            if (patch.dismissed !== undefined) entry.promptDismissed = patch.dismissed;
            if (patch.instructionMappings !== undefined) {
                validateMappingPrefixes(patch.instructionMappings);
                if (patch.expectedInstructionMappings !== undefined
                    && JSON.stringify(storedInstructionMappings(entry)) !== JSON.stringify(patch.expectedInstructionMappings)) {
                    throw new ReviewError("conflict", "Repository instruction mappings changed while Settings was open. Reopen Settings and reapply the changes.");
                }
                entry.instructionMappings = patch.instructionMappings;
            }
            settings.repos[key] = { ...entry, name: identity.name, updatedAt: new Date().toISOString() };
            if (existingKey !== key) delete settings.repos[existingKey];
        });
        return this.read(identity);
    }

    async updateInstructionMappings(
        repoRoot: string,
        update: (mappings: InstructionMapping[]) => InstructionMapping[] | Promise<InstructionMapping[]>,
    ): Promise<void> {
        const identity = await this.identity(repoRoot);
        await this.store.updateSettings(async (settings) => {
            const { key, existingKey } = await settingsKey(settings, identity, this.log);
            const entry = { ...settings.repos[existingKey] };
            const mappings = await update(storedInstructionMappings(entry));
            validateMappingPrefixes(mappings);
            entry.instructionMappings = settingsPatch({ instructionMappings: mappings }).instructionMappings!;
            settings.repos[key] = { ...entry, name: identity.name, updatedAt: new Date().toISOString() };
            if (existingKey !== key) delete settings.repos[existingKey];
        });
    }

    async withInstructionMappings<T>(
        repoRoot: string,
        action: (mappings: InstructionMapping[]) => Promise<T>,
    ): Promise<T> {
        return this.store.lock("settings", async () => action((await this.get(repoRoot)).instructionMappings));
    }

    async autoSaveRepositoryRule(
        repoRoot: string,
        action: (mappings: InstructionMapping[], offered: Set<string>) => Promise<boolean>,
    ): Promise<boolean> {
        const identity = await this.identity(repoRoot);
        return this.store.updateSettings(async settings => {
            const { key, existingKey } = await settingsKey(settings, identity, this.log);
            const entry = { ...settings.repos[existingKey] };
            if (!autoSaveEnabled(entry)) return false;
            const offered = new Set<string>(Array.isArray(entry.offeredInstructionPrefixes)
                ? entry.offeredInstructionPrefixes.filter((p): p is string => typeof p === "string") : []);
            const count = offered.size;
            const saved = await action(storedInstructionMappings(entry), offered);
            if (saved && offered.size !== count) {
                settings.repos[key] = { ...entry, name: identity.name, offeredInstructionPrefixes: [...offered], updatedAt: new Date().toISOString() };
                if (existingKey !== key) delete settings.repos[existingKey];
            }
            return saved;
        });
    }
}
