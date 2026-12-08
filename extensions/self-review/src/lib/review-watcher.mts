import { existsSync, watch } from "node:fs";
import type { FSWatcher } from "node:fs";
import { lstat } from "node:fs/promises";
import path from "node:path";
import { runGit } from "./git-process.mjs";
import type { Log } from "../../types/contracts.js";
import type { ReviewService } from "./review-service.mjs";

const DEBOUNCE_MS = 350;
const gitInput = (name: string) => !name.endsWith(".lock")
    && (/^(HEAD|index|packed-refs|config|shallow|info\/exclude)$/.test(name) || name.startsWith("refs/")
        || (name.startsWith("modules/") && (/\/(HEAD|index|packed-refs|config|shallow|info\/exclude)$/.test(name) || name.includes("/refs/"))));
const message = (error: unknown) => error instanceof Error ? error.message : String(error);
// Only shortcut plain repo-relative pathspecs. Let Git handle globs and magic.
const plainPath = (spec: string) => /^(?:[\w .@+-]+\/)*[\w .@+-]+\/?$/.test(spec)
    && !spec.split("/").some((part) => part === "." || part === "..");
const within = (file: string, root: string) => file === root || file.startsWith(`${root}/`);
// Nearest first. dirname stops changing at a root, so the walk must end there too.
function* parentDirectories(file: string): Generator<string> {
    let parent = path.posix.dirname(file);
    while (parent !== ".") {
        yield parent;
        const next = path.posix.dirname(parent);
        if (next === parent) return;
        parent = next;
    }
}
type WatchDirectory = (root: string, changed: (file: string | null, event?: "rename" | "change") => void, failed: (error: Error) => void) => Pick<FSWatcher, "close">;
type FileInventory = { files: Set<string>; directories: Set<string> };
type GitInventory = FileInventory & { submodules: Set<string>; submoduleFiles: Map<string, FileInventory> };
function fileInventory(files: Iterable<string>): FileInventory {
    const inventory: FileInventory = { files: new Set(files), directories: new Set() };
    for (const file of inventory.files) {
        for (const parent of parentDirectories(file)) inventory.directories.add(parent);
    }
    return inventory;
}
function matchesPaths(inventories: FileInventory[], paths: string[]): boolean {
    return paths.some((file) => inventories.some((inventory) => inventory.files.has(file) || inventory.directories.has(file)));
}
// Unlike Promise.all, fail only after every Git read has finished. A Git process that outlives the call keeps
// its working directory busy, and on Windows that stops the checkout from being deleted.
async function allFinished<T extends readonly unknown[] | []>(reads: T): Promise<{ -readonly [P in keyof T]: Awaited<T[P]> }> {
    const results = await Promise.allSettled<unknown>(reads);
    const values: unknown[] = [];
    for (const result of results) {
        if (result.status === "rejected") throw result.reason;
        values.push(result.value);
    }
    return values as { -readonly [P in keyof T]: Awaited<T[P]> };
}
const createDirectoryWatcher: WatchDirectory = (root, changed, failed) => {
    const watcher = watch(root, { recursive: true, persistent: false }, (event, file) => changed(file?.toString() ?? null, event));
    watcher.on("error", failed);
    return watcher;
};

// Each open panel owns one watcher; switching reviews or closing the panel releases it.
export class ReviewWatcher {
    private watchers: Array<Pick<FSWatcher, "close">> = [];
    private timer: ReturnType<typeof setTimeout> | undefined;
    private generation = 0;
    private reviewId: string | null = null;
    private candidates = new Map<string, { file: string; git: boolean }>();
    private closed = false;
    private running: Promise<void> = Promise.resolve();
    // Work outside the serialized refresh chain that close must still wait for, so no Git process outlives it.
    private readonly tasks = new Set<Promise<void>>();

    constructor(
        private readonly service: Pick<ReviewService, "getReview"> & {
            refresh(reviewId: string, isCurrent: () => boolean): Promise<unknown>;
        },
        private readonly log: Log,
        private readonly debounceMs = DEBOUNCE_MS,
        private readonly watchDirectory: WatchDirectory = createDirectoryWatcher,
        private readonly git: typeof runGit = runGit,
    ) {}

    setReview(reviewId: string): Promise<void> {
        return this.track(this.watch(reviewId));
    }

    private track(work: Promise<void>): Promise<void> {
        this.tasks.add(work);
        const done = () => { this.tasks.delete(work); };
        work.then(done, done);
        return work;
    }

    private async watch(reviewId: string): Promise<void> {
        if (this.closed || this.reviewId === reviewId) return;
        this.release();
        this.reviewId = reviewId;
        const generation = this.generation;
        const signatures = new Map<string, string>();
        try {
            const review = await this.service.getReview(reviewId);
            const excluded = (review.exclude ?? []).filter(plainPath).map((spec) => spec.replace(/\/$/, ""));
            const paths = review.paths ?? [];
            const included = paths.length && paths.every(plainPath)
                ? paths.map((spec) => spec.replace(/\/$/, "").toLowerCase())
                : [];
            const outsideReview = (file: string) => {
                if ([".gitignore", ".gitattributes"].includes(path.posix.basename(file).toLowerCase())) return false;
                const lower = file.toLowerCase();
                return excluded.some((root) => within(file, root))
                    || (included.length > 0 && !included.some((root) => within(lower, root) || within(root, lower)));
            };
            const submoduleInventory = async (submodule: string) => {
                const result = await this.git(path.join(review.repoRoot, submodule), ["ls-files", "--cached", "--others", "--exclude-standard", "-z"]);
                return fileInventory(result.stdout.split("\0").filter(Boolean));
            };
            const inventory = async (): Promise<GitInventory> => {
                const result = await this.git(review.repoRoot, ["ls-files", "--stage", "--cached", "--others", "--exclude-standard", "-z"]);
                const submodules = new Set<string>();
                const files: string[] = [];
                for (const entry of result.stdout.split("\0").filter(Boolean)) {
                    const staged = /^(\d{6}) [0-9a-f]+ [0-3]\t([\s\S]*)$/.exec(entry);
                    const file = staged ? staged[2] : entry;
                    files.push(file);
                    if (staged?.[1] === "160000") submodules.add(file);
                }
                return { ...fileInventory(files), submodules, submoduleFiles: new Map() };
            };
            const [dirs, initialFiles] = await allFinished([
                this.git(review.repoRoot, ["rev-parse", "--absolute-git-dir", "--path-format=absolute", "--git-common-dir"]),
                inventory(),
            ]);
            for (const [submodule, files] of await allFinished([...initialFiles.submodules].map(async (submodule) =>
                [submodule, await submoduleInventory(submodule)] as const))) {
                initialFiles.submoduleFiles.set(submodule, files);
            }
            let known = initialFiles;
            if (generation !== this.generation || this.closed) return;
            let eventVersion = 0;
            let needsRefresh = true;
            let ignoreEpoch = 0;
            const ignoredPaths = new Set<string>();
            const unchecked = new Map<string, number>();
            let pathVersion = 0;
            let classifying = false;
            const refresh = async (version: number) => {
                const isCurrent = () => generation === this.generation && !this.closed && eventVersion === version
                    && !classifying && !unchecked.size;
                if (!needsRefresh || !isCurrent()) return;
                const result = await this.service.refresh(reviewId, isCurrent);
                if (result !== null && isCurrent()) needsRefresh = false;
            };
            const submoduleFor = (file: string, submodules = known.submodules) => {
                for (const parent of parentDirectories(file)) if (submodules.has(parent)) return parent;
                return ".";
            };
            const ignoreLocation = (file: string, parent: string) => {
                if (matchesPaths([known], [file])) return null;
                const relative = parent === "." ? file : path.posix.relative(parent, file);
                const nested = known.submoduleFiles.get(parent);
                return nested && matchesPaths([nested], [relative]) ? null : { parent, relative };
            };
            const add = (root: string, metadata: boolean) => {
                const flush = () => {
                    this.timer = undefined;
                    const version = eventVersion;
                    const candidates = this.candidates;
                    this.candidates = new Map();
                    // Serialize checks as well as refreshes: read notifications must not race signature updates.
                    this.running = this.running.then(async () => {
                        if (generation !== this.generation || this.closed) return;
                        let relevant = false;
                        let rescan = false;
                        const changedPaths: string[] = [];
                        const missingPaths: string[] = [];
                        for (const [absolute, candidate] of candidates) {
                            if (!candidate.file) {
                                relevant = true;
                                rescan = true;
                                continue;
                            }
                            const submoduleRoot = !candidate.git && known.submodules.has(candidate.file);
                            const file = await lstat(absolute).then(
                                (s) => ({
                                    directory: s.isDirectory(),
                                    signature: candidate.git && s.isDirectory() ? null : `${s.mtimeMs}:${s.ctimeMs}:${s.size}:${s.mode}:${s.ino}`,
                                }),
                                (error: NodeJS.ErrnoException) => {
                                    if (error.code === "ENOENT" || error.code === "ENOTDIR") return { directory: false, signature: "missing" };
                                    throw error;
                                },
                            );
                            const { signature } = file;
                            if (signature === null || signatures.get(absolute) === signature) continue;
                            signatures.set(absolute, signature);
                            // Recursive watchers can report child creation at the submodule directory itself.
                            // Its tracked/ignored content is checked through the nested Git inventory instead.
                            if (submoduleRoot && file.directory) continue;
                            if (candidate.git) {
                                relevant = true;
                                continue;
                            }
                            changedPaths.push(candidate.file);
                            if (signature === "missing") missingPaths.push(candidate.file);
                        }
                        if (changedPaths.length || rescan) {
                            // Keep the old inventory too, so deleting an untracked reviewed file still refreshes.
                            const nextRoot = await inventory();
                            const next: GitInventory = { ...nextRoot, submoduleFiles: new Map(known.submoduleFiles) };
                            for (const submodule of next.submodules) {
                                if (!next.submoduleFiles.has(submodule)) {
                                    next.submoduleFiles.set(submodule, await submoduleInventory(submodule));
                                }
                            }
                            if (matchesPaths([known, next], changedPaths)) relevant = true;

                            const submodulePaths = new Map<string, string[]>();
                            for (const changed of changedPaths) {
                                for (const parent of parentDirectories(changed)) {
                                    if (known.submodules.has(parent) || next.submodules.has(parent)) {
                                        const entries = submodulePaths.get(parent) ?? [];
                                        entries.push(path.posix.relative(parent, changed));
                                        submodulePaths.set(parent, entries);
                                        break;
                                    }
                                }
                            }
                            for (const [submodule, paths] of submodulePaths) {
                                const previous = known.submoduleFiles.get(submodule) ?? fileInventory([]);
                                const current = next.submodules.has(submodule)
                                    ? await submoduleInventory(submodule)
                                    : undefined;
                                if (current) next.submoduleFiles.set(submodule, current);
                                if (previous && current && matchesPaths([previous, current], paths)) relevant = true;
                                if (!next.submodules.has(submodule)) next.submoduleFiles.delete(submodule);
                            }
                            if (!relevant) {
                                // A concurrent refresh may capture an untracked file before either inventory sees its deletion.
                                const missingByRoot = new Map<string, Set<string>>();
                                for (const missing of missingPaths) {
                                    const submodule = submoduleFor(missing, next.submodules);
                                    const root = submodule === "." ? review.repoRoot : path.join(review.repoRoot, submodule);
                                    const relative = submodule === "." ? missing : path.posix.relative(submodule, missing);
                                    const paths = missingByRoot.get(root) ?? new Set<string>();
                                    paths.add(relative);
                                    missingByRoot.set(root, paths);
                                }
                                for (const [root, paths] of missingByRoot) {
                                    const ignored = await runGit(root, ["check-ignore", "--no-index", "-z", "--stdin"], {
                                        allowFail: true,
                                        input: [...paths].join("\0") + "\0",
                                    });
                                    if (ignored.exitCode !== 0 && ignored.exitCode !== 1) throw new Error(`git check-ignore failed: ${ignored.stderr.trim() || `exit code ${ignored.exitCode}`}`);
                                    if (ignored.stdout.split("\0").filter(Boolean).length < paths.size) {
                                        relevant = true;
                                        break;
                                    }
                                }
                            }
                            known = next;
                        }
                        needsRefresh ||= relevant;
                        await refresh(version);
                    }).catch((error: unknown) => this.warn(error));
                };
                const schedule = () => {
                    clearTimeout(this.timer);
                    this.timer = setTimeout(flush, this.debounceMs);
                    this.timer.unref();
                };
                const admit = (file: string) => {
                    eventVersion++;
                    this.candidates.set(path.join(root, file), { file, git: metadata });
                    schedule();
                };
                const classify = async () => {
                    classifying = true;
                    try {
                        while (unchecked.size && generation === this.generation && !this.closed) {
                            const epoch = ignoreEpoch;
                            const groups = new Map<string, Map<string, { file: string; version: number }>>();
                            for (const [file, version] of unchecked) {
                                const location = ignoreLocation(file, submoduleFor(file));
                                if (!location) {
                                    unchecked.delete(file);
                                    admit(file);
                                    continue;
                                }
                                const group = groups.get(location.parent) ?? new Map();
                                group.set(location.relative, { file, version });
                                groups.set(location.parent, group);
                            }
                            const results = await Promise.all([...groups].map(async ([parent, files]) => {
                                try {
                                    const result = await this.git(path.join(root, parent), ["check-ignore", "-z", "--stdin"], {
                                        allowFail: true, input: [...files.keys()].join("\0") + "\0",
                                    });
                                    if (result.exitCode !== 0 && result.exitCode !== 1) {
                                        throw new Error(`git check-ignore failed: ${result.stderr.trim() || `exit code ${result.exitCode}`}`);
                                    }
                                    return [files, new Set(result.stdout.split("\0"))] as const;
                                } catch (error) {
                                    this.warn(error);
                                    return [files, new Set<string>()] as const;
                                }
                            }));
                            if (generation !== this.generation || this.closed) return;
                            if (epoch !== ignoreEpoch) continue;
                            for (const [files, ignored] of results) {
                                for (const [relative, { file, version }] of files) {
                                    if (unchecked.get(file) !== version) continue;
                                    unchecked.delete(file);
                                    if (ignored.has(relative)) {
                                        if (ignoredPaths.size >= 4096) ignoredPaths.delete(ignoredPaths.values().next().value!);
                                        ignoredPaths.add(file);
                                    } else admit(file);
                                }
                            }
                        }
                    } finally {
                        classifying = false;
                        // If the quiet timer already elapsed, classification was the only
                        // remaining publication barrier. Resume without another quiet period.
                        if (generation === this.generation && !this.closed && needsRefresh && !this.timer) flush();
                    }
                };
                const watcher = this.watchDirectory(root, (filename, event) => {
                    if (generation !== this.generation || this.closed) return;
                    // Windows reports a deleted watch root by its absolute name, e.g. \\?\C:\...\root.
                    // Use host path rules: outside Windows, C:/x is an ordinary relative path.
                    const rooted = filename !== null && path.isAbsolute(filename);
                    if (rooted && !existsSync(root)) {
                        // Windows repeats this event without pause once the root is deleted.
                        this.release();
                        this.warn(new Error(`${root} no longer exists`));
                        return;
                    }
                    // A rooted name is the watch root itself, so rescan as for an unnamed event.
                    const file = rooted ? "" : filename?.replace(/\\/g, "/") ?? "";
                    if (metadata ? file && !gitInput(file) : file.split("/").includes(".git")) return;
                    const submodule = !metadata && file ? submoduleFor(file) : ".";
                    if (!metadata && file && outsideReview(submodule === "." ? file : submodule)) return;
                    if (metadata || !file || path.posix.basename(file) === ".gitignore") {
                        ignoreEpoch++;
                        ignoredPaths.clear();
                    } else if (event === "rename") {
                        const affected = (candidate: string) => candidate === file || candidate.startsWith(`${file}/`);
                        for (const candidate of ignoredPaths) if (affected(candidate)) ignoredPaths.delete(candidate);
                        for (const candidate of unchecked.keys()) if (affected(candidate)) unchecked.set(candidate, ++pathVersion);
                    }
                    if (metadata || !file || !ignoreLocation(file, submodule)) {
                        admit(file);
                    } else if (!ignoredPaths.has(file)) {
                        if (!unchecked.has(file)) unchecked.set(file, ++pathVersion);
                        if (!classifying) {
                            classifying = true;
                            queueMicrotask(() => { void this.track(classify()); });
                        }
                    }
                }, (error) => {
                    this.warn(error);
                    watcher.close();
                });
                this.watchers.push(watcher);
            };
            add(review.repoRoot, false);
            for (const dir of new Set(dirs.stdout.trim().split(/\r?\n/))) add(dir, true);
            // Close the capture-to-watch gap, using the existing coalesced refresh.
            await refresh(eventVersion);
        } catch (error) {
            if (generation === this.generation) {
                this.release();
                this.warn(error);
            }
        }
    }

    private warn(error: unknown): void {
        this.log(`self-review: automatic refresh unavailable: ${message(error)}. Manual Refresh remains available.`, "warning");
    }

    private release(): void {
        this.generation++;
        clearTimeout(this.timer);
        this.timer = undefined;
        for (const watcher of this.watchers) watcher.close();
        this.watchers = [];
        this.candidates.clear();
        this.reviewId = null;
    }

    async close(): Promise<void> {
        this.closed = true;
        this.release();
        await Promise.allSettled([...this.tasks]);
        await this.running;
    }
}
