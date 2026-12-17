import { createHash, randomUUID } from "node:crypto";
import { appendFile, lstat, mkdir, readFile, realpath, readdir, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type { InstructionMapping } from "../../types/contracts.js";
import { ReviewError } from "../web/contracts.mjs";
import { pathKey } from "./settings.mjs";

import type { RuleDestination } from "../../types/review.js";
export type { RuleDestination };

const LANGUAGE_BY_EXTENSION: Record<string, string> = {
    cs: "csharp", js: "javascript", jsx: "javascript", mjs: "javascript", cjs: "javascript",
    ts: "typescript", tsx: "typescript", mts: "typescript", cts: "typescript", py: "python", ps1: "powershell", go: "go",
    rs: "rust", java: "java", rb: "ruby", php: "php", sh: "shell", sql: "sql",
};

export function inferRuleDestination(filePath: string): RuleDestination {
    const extension = path.posix.extname(filePath.replace(/\\/g, "/")).slice(1).toLowerCase();
    const language = LANGUAGE_BY_EXTENSION[extension];
    return language
        ? { kind: "language", language, applyTo: `**/*.${extension}` }
        : { kind: "general" };
}

function isMissing(error: unknown): boolean {
    return error !== null && typeof error === "object" && "code" in error && error.code === "ENOENT";
}

function closingBracket(pattern: string, start: number): number {
    const negated = pattern[start + 1] === "!" || pattern[start + 1] === "^";
    const firstMember = start + (negated ? 2 : 1);
    return pattern.indexOf("]", firstMember + (pattern[firstMember] === "]" ? 1 : 0));
}

function globRegex(glob: string): RegExp {
    let regex = "";
    for (let i = 0; i < glob.length; i++) {
        const char = glob[i];
        if (char === "*") {
            if (glob[i + 1] === "*") {
                i++;
                if (glob[i + 1] === "/") {
                    regex += "(?:.*/)?";
                    i++;
                } else regex += ".*";
            } else regex += "[^/]*";
        } else if (char === "?") {
            regex += "[^/]";
        } else if (char === "[") {
            const negated = glob[i + 1] === "!" || glob[i + 1] === "^";
            const end = closingBracket(glob, i);
            const contents = end < 0 ? "" : glob.slice(i + 1, end);
            if (contents && contents !== "!" && contents !== "^" && !contents.includes("/")) {
                const members = (negated ? contents.slice(1) : contents).replace(/[\\[\]^]/g, "\\$&");
                const characterClass = `[${negated ? "^" : ""}${members}]`;
                try {
                    new RegExp(characterClass);
                    regex += `(?!/)${characterClass}`;
                    i = end;
                    continue;
                } catch (error) {
                    if (!(error instanceof SyntaxError)) throw error;
                }
            }
            regex += "\\[";
        } else {
            regex += char.replace(/[.+^${}()|[\]\\]/g, "\\$&");
        }
    }
    return new RegExp(`^${regex}$`, "i");
}

const MAX_BRACE_EXPANSIONS = 64;

function braceOutsideBrackets(pattern: string, brace: string, from = 0): number {
    for (let i = from; i < pattern.length; i++) {
        if (pattern[i] === "[") {
            const end = closingBracket(pattern, i);
            if (end < 0) return -1;
            i = end;
        } else if (pattern[i] === brace) return i;
    }
    return -1;
}

function braceChoices(value: string): string[] {
    const choices: string[] = [];
    let start = 0;
    for (let i = 0; i < value.length; i++) {
        if (value[i] === "[") {
            const end = closingBracket(value, i);
            if (end < 0) break;
            i = end;
        } else if (value[i] === ",") {
            choices.push(value.slice(start, i));
            start = i + 1;
        }
    }
    choices.push(value.slice(start));
    return choices;
}

// Expands non-nested {a,b} groups into brace-free alternatives; an expansion that grows too large stays literal and matches nothing.
function expandBraces(pattern: string): string[] {
    const open = braceOutsideBrackets(pattern, "{");
    const close = open < 0 ? -1 : braceOutsideBrackets(pattern, "}", open + 1);
    if (close < 0) return [pattern];
    const choices = braceChoices(pattern.slice(open + 1, close));
    const rests = expandBraces(pattern.slice(close + 1));
    if (choices.length * rests.length > MAX_BRACE_EXPANSIONS) return [pattern];
    return choices.flatMap((choice) => rests.map((rest) => pattern.slice(0, open) + choice + rest));
}

// Mirrors VS Code's applyTo handling: commas inside {} or [] do not separate patterns.
function applyToPatterns(value: string): string[] {
    const patterns: string[] = [];
    let current = "";
    let inBraces = false;
    for (let i = 0; i < value.length; i++) {
        const char = value[i];
        if (char === "[") {
            const end = closingBracket(value, i);
            if (end < 0) {
                current += value.slice(i);
                break;
            }
            current += value.slice(i, end + 1);
            i = end;
            continue;
        }
        if (char === "," && !inBraces) {
            patterns.push(current);
            current = "";
            continue;
        }
        if (char === "{") inBraces = true;
        else if (char === "}") inBraces = false;
        current += char;
    }
    patterns.push(current);
    return patterns.map((pattern) => pattern.trim()).filter(Boolean).flatMap(expandBraces);
}

function appliesTo(pattern: string | string[], filePath: string): boolean {
    const file = filePath.replace(/\\/g, "/").replace(/^\.\/+/, "");
    const patterns = typeof pattern === "string" ? applyToPatterns(pattern) : pattern;
    return patterns.some((item) => globRegex(item.replace(/\\/g, "/")).test(file));
}

// Conservative glob subsumption: true only when every path the requested pattern matches is also matched by the file pattern.
// Matching ignores case, as in VS Code, so the comparison does too.
function patternCovers(filePattern: string, requested: string): boolean {
    const file = filePattern.replace(/\\/g, "/").toLowerCase();
    const wanted = requested.replace(/\\/g, "/").toLowerCase();
    if (file === wanted || file === "**" || file === "**/*") return true;
    if (!file.startsWith("**/")) return false;
    const tail = file.slice(3);
    if (wanted === tail) return true;
    if (!wanted.endsWith(`/${tail}`)) return false;
    // "x**/" compiles to an optional directory prefix that need not end at a separator, so only "**" or ".../**" heads are safe.
    const head = wanted.slice(0, -tail.length - 1);
    return !head.endsWith("**") || head === "**" || head.endsWith("/**");
}

function coversApplyTo(filePatterns: string[], applyTo: string): boolean {
    return applyToPatterns(applyTo).every((wanted) => filePatterns.some((pattern) => patternCovers(pattern, wanted)));
}

function scopedFileApplies(patterns: string[] | null, reviewedPath: string, applyTo: string): boolean {
    return Boolean(patterns) && (!reviewedPath || appliesTo(patterns!, reviewedPath)) && coversApplyTo(patterns!, applyTo);
}

function scopedFileMismatch(savedTo: string, reviewedPath: string, applyTo: string): ReviewError {
    return new ReviewError("conflict", `The existing ${savedTo} does not apply to ${reviewedPath || "the reviewed file"} with applyTo "${applyTo}".`);
}

function applyToFrom(contents: string): string[] | null {
    const frontMatter = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(contents)?.[1];
    const entry = frontMatter?.split(/\r?\n/).find((line) => /^\s*applyTo\s*:\s*/.test(line));
    let value = entry?.replace(/^\s*applyTo\s*:\s*/, "").trim();
    if (!value) return null;
    if (value.startsWith('"') || value.startsWith("'")) {
        const quote = value.charAt(0);
        const closingQuote = value.indexOf(quote, 1);
        if (closingQuote <= 0 || (value.slice(closingQuote + 1).trim() && !/^\s+#/.test(value.slice(closingQuote + 1)))) return null;
        value = value.slice(1, closingQuote);
    } else {
        value = value.replace(/\s+#.*$/, "").trim();
    }
    const patterns = applyToPatterns(value);
    return patterns.length ? patterns : null;
}

function safeRelativePath(value: string): string[] {
    if (value.includes("\\") || value.startsWith("/") || /^[a-zA-Z]:/.test(value)
        || value.split("/").some((part) => part === "." || part === "..")) {
        throw new ReviewError("invalid_input", "The instruction mapping must stay inside the repository.");
    }
    return value ? value.split("/") : [];
}

async function ensureSafeDirectory(repoRoot: string, relative: string, create = true): Promise<string | null> {
    const root = await realpath(repoRoot);
    const parts = safeRelativePath(relative);
    let current = root;
    for (const part of parts) {
        current = path.join(current, part);
        try {
            const stat = await lstat(current);
            if (stat.isSymbolicLink() || !stat.isDirectory()) {
                throw new ReviewError("invalid_input", "The instruction destination must not redirect through a symlink.");
            }
        } catch (error) {
            if (!isMissing(error)) throw error;
            if (!create) return null;
            try {
                await mkdir(current);
            } catch (createError) {
                if (!createError || typeof createError !== "object" || !("code" in createError) || createError.code !== "EEXIST") throw createError;
            }
            const stat = await lstat(current);
            if (stat.isSymbolicLink() || !stat.isDirectory()) {
                throw new ReviewError("invalid_input", "The instruction destination must not redirect through a symlink.");
            }
        }
        const real = await realpath(current);
        const relative = path.relative(root, real);
        if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
            throw new ReviewError("invalid_input", "The instruction destination must stay inside the repository.");
        }
    }
    return current;
}

async function readInstructionFile(file: string): Promise<string | null> {
    try {
        const stat = await lstat(file);
        if (stat.isSymbolicLink() || !stat.isFile()) {
            throw new ReviewError("invalid_input", "The instruction destination must be a regular file, not a symlink.");
        }
        return await readFile(file, "utf8");
    } catch (error) {
        if (isMissing(error)) return null;
        throw error;
    }
}

export async function inferInstructionMapping(repoRoot: string, reviewedPath: string, suggestion: RuleDestination): Promise<InstructionMapping> {
    validateDestination(suggestion, reviewedPath);
    const parts = safeRelativePath(reviewedPath);
    parts.pop();
    const parent = parts.join("/");
    let suggestedRoot: string | undefined;
    for (;;) {
        const root = parts.join("/");
        const directory = await ensureSafeDirectory(repoRoot, root ? `${root}/.github` : ".github", false);
        if (directory && await readInstructionFile(path.join(directory, "copilot-instructions.md")) !== null) {
            return { pathPrefix: root || parent, instructionRoot: root, splitLanguageSpecific: false };
        }
        if (!root) break;
        // Agent hints can identify an existing scoped root, never authorize a new directory.
        if (directory && pathKey(suggestion.instructionRoot ?? "") === pathKey(root)
            && await ensureSafeDirectory(repoRoot, `${root}/.github/instructions`, false)) suggestedRoot = root;
        parts.pop();
    }
    if (suggestedRoot) return { pathPrefix: suggestedRoot, instructionRoot: suggestedRoot, splitLanguageSpecific: false };
    return { pathPrefix: parent, instructionRoot: "", splitLanguageSpecific: false };
}

async function matchingScopedFile(directory: string, filePath: string, applyTo: string): Promise<{ file: string; contents: string } | null> {
    let entries;
    try {
        entries = await readdir(directory, { withFileTypes: true });
    } catch (error) {
        if (isMissing(error)) return null;
        throw error;
    }
    for (const entry of entries.filter((item) => item.isFile() && item.name.endsWith(".instructions.md")).sort((a, b) => a.name.localeCompare(b.name))) {
        const file = path.join(directory, entry.name);
        const contents = await readInstructionFile(file);
        const pattern = contents === null ? null : applyToFrom(contents);
        if (contents !== null && scopedFileApplies(pattern, filePath, applyTo)) return { file, contents };
    }
    return null;
}

function validateDestination(destination: RuleDestination, reviewedPath: string): RuleDestination {
    if (destination.kind === "general") return destination;
    if (destination.kind !== "language" || !destination.language || !/^[a-z0-9][a-z0-9-]{0,39}$/i.test(destination.language)
        || !destination.applyTo || destination.applyTo.length > 240
        || /[\u0000-\u001f"\\]/.test(destination.applyTo) || destination.applyTo.startsWith("/")) {
        throw new ReviewError("invalid_input", "A language-specific guideline needs a language and a repository-relative applyTo pattern without quotes or backslashes.");
    }
    if (reviewedPath && !appliesTo(destination.applyTo, reviewedPath)) {
        throw new ReviewError("invalid_input", `The applyTo pattern does not cover ${reviewedPath}.`);
    }
    return destination;
}

interface ResolvedRuleDestination {
    file: string;
    savedTo: string;
    createScopedFile: boolean;
    validateScopedFile: boolean;
}

async function resolveRepositoryRuleDestination(
    repoRoot: string,
    mapping: InstructionMapping,
    reviewedPath: string,
    destinationInput: RuleDestination,
    createDirectories: boolean,
): Promise<ResolvedRuleDestination> {
    const destination = validateDestination(destinationInput, reviewedPath);
    const instructionRoot = safeRelativePath(mapping.instructionRoot).join("/");
    const rootLabel = instructionRoot ? `${instructionRoot}/` : "";
    const scopedDirectoryRelative = `${rootLabel}.github/instructions`;
    const scopedDirectory = destination.kind === "language"
        ? await ensureSafeDirectory(repoRoot, scopedDirectoryRelative, createDirectories)
        : null;
    const scoped = destination.kind === "language" && !mapping.splitLanguageSpecific && scopedDirectory
        ? await matchingScopedFile(scopedDirectory, reviewedPath, destination.applyTo!)
        : null;
    let createScopedFile = false;

    if (destination.kind === "language" && mapping.splitLanguageSpecific) {
        let relativeFile = `${scopedDirectoryRelative}/${destination.language}.instructions.md`;
        let file = path.join(repoRoot, ...safeRelativePath(relativeFile));
        let contents = scopedDirectory ? await readInstructionFile(file) : null;
        if (contents === null) {
            createScopedFile = true;
        } else if (!scopedFileApplies(applyToFrom(contents), reviewedPath, destination.applyTo!)) {
            const extension = path.posix.extname(reviewedPath.replace(/\\/g, "/")).slice(1).toLowerCase();
            const suffix = /^[a-z0-9][a-z0-9-]{0,39}$/.test(extension) ? extension : "scoped";
            relativeFile = `${scopedDirectoryRelative}/${destination.language}-${suffix}.instructions.md`;
            file = path.join(repoRoot, ...safeRelativePath(relativeFile));
            contents = scopedDirectory ? await readInstructionFile(file) : null;
            if (contents === null) {
                createScopedFile = true;
            } else if (!scopedFileApplies(applyToFrom(contents), reviewedPath, destination.applyTo!)) {
                throw scopedFileMismatch(relativeFile, reviewedPath, destination.applyTo!);
            }
        }
        return { file, savedTo: relativeFile, createScopedFile, validateScopedFile: true };
    } else if (destination.kind === "language" && scoped) {
        return {
            file: scoped.file,
            savedTo: `${scopedDirectoryRelative}/${path.basename(scoped.file)}`,
            createScopedFile: false,
            validateScopedFile: true,
        };
    }

    const generalRelative = `${rootLabel}.github/copilot-instructions.md`;
    const generalDirectory = await ensureSafeDirectory(repoRoot, `${rootLabel}.github`, createDirectories);
    const file = path.join(repoRoot, ...safeRelativePath(generalRelative));
    if (generalDirectory) await readInstructionFile(file);
    return { file, savedTo: generalRelative, createScopedFile: false, validateScopedFile: false };
}

export async function previewRepositoryRuleDestination(
    repoRoot: string,
    mapping: InstructionMapping,
    reviewedPath: string,
    destination: RuleDestination,
): Promise<{ savedTo: string; needsConfirmation: boolean }> {
    const resolved = await resolveRepositoryRuleDestination(repoRoot, mapping, reviewedPath, destination, false);
    return { savedTo: resolved.savedTo, needsConfirmation: resolved.createScopedFile };
}

export async function saveRepositoryRule(
    repoRoot: string,
    mapping: InstructionMapping,
    reviewedPath: string,
    destination: RuleDestination,
    rule: string,
    confirmedNewFile: boolean,
    lock: <T>(key: string, action: () => Promise<T>) => Promise<T>,
    expectedSavedTo?: string,
    move?: { from: string; record(digest: string): Promise<boolean>; matches(digest: string): Promise<boolean> },
): Promise<{ savedTo: string; needsConfirmation: boolean; alreadyPresent?: boolean }> {
    const root = path.join(await realpath(repoRoot), ...safeRelativePath(mapping.instructionRoot));
    return await lock(`guideline-root:${pathKey(root)}`, async () => {
        const resolved = await resolveRepositoryRuleDestination(repoRoot, mapping, reviewedPath, destination, false);
        if (resolved.createScopedFile && !confirmedNewFile) return { savedTo: resolved.savedTo, needsConfirmation: true };
        if (expectedSavedTo !== undefined && expectedSavedTo !== resolved.savedTo) {
            throw new ReviewError("conflict", `The instruction destination changed to ${resolved.savedTo}. Review and confirm the updated destination.`);
        }
        const file = resolved.file;
        const lockFile = path.join(await realpath(repoRoot), ...safeRelativePath(resolved.savedTo));
        const writeDestination = async () => {
            await ensureSafeDirectory(repoRoot, path.posix.dirname(resolved.savedTo));
            const current = await readInstructionFile(file);
            if (resolved.validateScopedFile) {
                if (current === null && !resolved.createScopedFile) {
                    throw new ReviewError("conflict", `The instruction destination changed to ${resolved.savedTo}. Review and confirm the updated destination.`);
                }
                if (current !== null && !scopedFileApplies(applyToFrom(current), reviewedPath, destination.applyTo!)) {
                    throw scopedFileMismatch(resolved.savedTo, reviewedPath, destination.applyTo!);
                }
            }
            const currentDestination = await resolveRepositoryRuleDestination(repoRoot, mapping, reviewedPath, destination, false);
            if (currentDestination.savedTo !== resolved.savedTo) {
                throw new ReviewError("conflict", `The instruction destination changed to ${currentDestination.savedTo}. Review and confirm the updated destination.`);
            }
            const text = current ?? "";
            const containsRule = text.split(/\r?\n/).some((line) => line.trim().replace(/^(?:[-*+]|\d+\.)\s+/, "") === rule);
            if (!containsRule) {
                const newline = text.includes("\r\n") ? "\r\n" : "\n";
                if (resolved.createScopedFile && current === null) {
                    await appendFile(file, `---${newline}applyTo: "${destination.applyTo}"${newline}---${newline}${newline}- ${rule}${newline}`, "utf8");
                } else {
                    await appendFile(file, `${text ? (text.endsWith("\n") ? newline : newline + newline) : ""}- ${rule}${newline}`, "utf8");
                }
            }
            const saved = await readInstructionFile(file);
            if (!saved?.split(/\r?\n/).some((line) => line.trim().replace(/^(?:[-*+]|\d+\.)\s+/, "") === rule)) {
                throw new ReviewError("conflict", "Could not verify the saved guideline.");
            }
            return { inserted: !containsRule, saved };
        };
        const destinationLock = `guideline-file:${pathKey(lockFile)}`;
        if (!move) {
            const { inserted } = await lock(destinationLock, writeDestination);
            return { savedTo: resolved.savedTo, needsConfirmation: false, ...(!inserted ? { alreadyPresent: true } : {}) };
        }
        const moveFrom = move.from;
        const source = path.join(await realpath(repoRoot), ...safeRelativePath(moveFrom));
        const digest = (remaining: string, saved: string) => createHash("sha256")
            .update(JSON.stringify([moveFrom, resolved.savedTo, rule, remaining, saved])).digest("hex");
        // Settings serialize moves. Keep the source intact until the new copy is verified.
        return lock(`guideline-file:${pathKey(source)}`, async () => {
            await ensureSafeDirectory(repoRoot, path.posix.dirname(moveFrom), false);
            const before = await readInstructionFile(source);
            const lines = before?.split(/(?<=\n)/) ?? [];
            const matches = lines.filter(line => line.replace(/\r?\n$/, "") === `- ${rule}`);
            const sameFile = pathKey(source) === pathKey(lockFile);
            if (!sameFile && before !== null && !matches.length && await lock(destinationLock, async () => {
                const saved = await readInstructionFile(file);
                return saved !== null && move.matches(digest(before, saved));
            })) {
                return { savedTo: resolved.savedTo, needsConfirmation: false };
            }
            if (before === null || matches.length !== 1) {
                throw new ReviewError("conflict", `The saved rule in ${moveFrom} changed or is ambiguous. Check it before moving.`);
            }
            if (sameFile) return { savedTo: resolved.savedTo, needsConfirmation: false };
            const index = lines.indexOf(matches[0]);
            lines.splice(index, 1);
            if (index > 0 && /^\r?\n$/.test(lines[index - 1])) lines.splice(index - 1, 1);
            const after = lines.join("");
            const tmp = `${source}.${randomUUID()}.tmp`;
            try {
                await writeFile(tmp, after, { flag: "wx", mode: (await lstat(source)).mode });
                await lock(destinationLock, async () => {
                    const { saved } = await writeDestination();
                    await move.record(digest(after, saved));
                    if (await readInstructionFile(source) !== before) {
                        throw new ReviewError("conflict", `Saved to ${resolved.savedTo}, but ${moveFrom} changed. Both copies were kept.`);
                    }
                    await rename(tmp, source);
                });
                if (await readInstructionFile(source) !== after) throw new ReviewError("conflict", `Could not verify removal from ${moveFrom}.`);
            } finally {
                await rm(tmp, { force: true });
            }
            return { savedTo: resolved.savedTo, needsConfirmation: false };
        });
    });
}
