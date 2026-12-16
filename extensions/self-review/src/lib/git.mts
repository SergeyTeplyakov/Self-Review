// Read-only git access for capturing review snapshots. Never mutates the repository:
// GIT_OPTIONAL_LOCKS=0 keeps diff/status from rewriting the index.
import { allFinished, readGitBlobPrefixes, runGit } from "./git-process.mjs";
export { runGit } from "./git-process.mjs";
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, readlink, realpath } from "node:fs/promises";
import path from "node:path";
import { mergeTypeChanges, parseDiffPatches, synthesizeAddedFile } from "./diff.mjs";
import type { DiffFile } from "./diff.mjs";
import type { DeliveredSeparation, ReviewScope } from "../../types/contracts.js";
import type { GitUpstream, ReviewGit } from "../../types/review.js";
import { DIFF_IMAGE_SNIFF_BYTES, diffImageType, imagePath, MAX_IMAGE_BYTES } from "./image-format.mjs";

export interface CaptureOptions {
    repoRoot: string;
    base: string | null;
    paths?: string[];
    exclude?: string[];
    includeUntracked?: boolean;
    contextLines?: number;
    scope?: ReviewScope;
    // A merged pull request's commits; scope "all" leaves out what it delivered when the branch still contains its head.
    delivered?: DeliveredCommits | null;
}

export interface DeliveredCommits {
    headRefOid: string | null;
    mergeCommitOid: string | null;
}

export interface Snapshot {
    revisionId?: string;
    base: string | null;
    baseCommit: string;
    headCommit: string;
    branch: string;
    upstream: GitUpstream | null;
    uncommittedFiles: string[];
    headPaths?: ReviewGit["headPaths"];
    fingerprint: string;
    files: DiffFile[];
    delivered?: DeliveredSeparation;
}

type RepoFile = { tooLarge?: false; buffer: Buffer; contentHash?: string } | { tooLarge: true; contentHash?: string };
type ImageSides = NonNullable<DiffFile["imageSides"]>;
const errorCode = (error: unknown) => error && typeof error === "object" && "code" in error ? error.code : undefined;

const MAX_UNTRACKED_BYTES = 2 * 1024 * 1024;

export async function findRepoRoot(repoPath: string) {
    const result = await runGit(repoPath, ["rev-parse", "--show-toplevel"], {
        env: { LC_ALL: "C" },
        // Git uses exit 128 for both ordinary discovery misses and broken or inaccessible repositories.
        allowFail: (code, stderr) => code === 128 && /^fatal: not a git repository \(or (?:any of the parent directories\): \.git|any parent up to mount point )/.test(stderr),
    });
    return result.ok ? path.resolve(result.stdout.trim()) : null;
}

export async function defaultBase(repoRoot: string) {
    const head = await runGit(repoRoot, ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"], { allowFail: true });
    if (head.ok && head.stdout.trim()) return head.stdout.trim();
    for (const candidate of ["origin/main", "origin/master", "main", "master"]) {
        const r = await runGit(repoRoot, ["rev-parse", "--verify", "--quiet", candidate], { allowFail: true });
        if (r.ok) return candidate;
    }
    throw new Error("Could not determine a base ref; pass input.base explicitly.");
}

export function buildPathspec(paths?: string[], exclude?: string[]) {
    const spec = [];
    if (paths && paths.length) spec.push(...paths);
    else spec.push(".");
    for (const e of exclude ?? []) spec.push(`:(exclude)${e}`);
    return spec;
}

// Resolves a repo-relative path and refuses anything that escapes the repository.
export function safeJoin(repoRoot: string, relPath: string) {
    const full = path.resolve(repoRoot, relPath);
    const rel = path.relative(repoRoot, full);
    // Only a whole ".." component escapes; names such as "..notes" stay inside the repository.
    if (rel.split(/[\\/]/)[0] === ".." || path.isAbsolute(rel)) throw new Error(`Path escapes repository: ${relPath}`);
    return full;
}

function isBinary(buffer: Buffer) {
    const len = Math.min(buffer.length, 8000);
    for (let i = 0; i < len; i++) if (buffer[i] === 0) return true;
    return false;
}

async function readUntracked(repoRoot: string, relPath: string): Promise<DiffFile | null> {
    const result = await readRepoFile(repoRoot, relPath, MAX_UNTRACKED_BYTES);
    if (!result) return null;
    if (result.tooLarge) {
        return { path: relPath, oldPath: null, status: "added", binary: true, untracked: true, additions: 0, deletions: 0, hunks: [], contentHash: result.contentHash, note: "File too large to display" };
    }
    const { buffer } = result;
    const image = imagePath(relPath) ? diffImageType(buffer) : undefined;
    const imageSides = image && { imageSides: { new: result.contentHash } };
    if ((image && image !== "svg") || isBinary(buffer)) {
        return { path: relPath, oldPath: null, status: "added", binary: true, untracked: true, additions: 0, deletions: 0, hunks: [], contentHash: result.contentHash,
            ...imageSides };
    }
    // SVG is text: it keeps its diff beside the preview.
    return { ...synthesizeAddedFile(relPath, buffer.toString("utf8")), contentHash: result.contentHash, ...imageSides };
}

// Read symlinks as Git does (their target text), never as the target's contents.
// Resolve and check the parent too, so junctions/directory symlinks cannot escape.
async function readRepoFile(repoRoot: string, relPath: string, maxBytes = Infinity, hashOversized = true): Promise<RepoFile | null> {
    const full = safeJoin(repoRoot, relPath);
    const root = await realpath(repoRoot);
    const parent = await realpath(path.dirname(full));
    const checked = safeJoin(root, path.relative(root, path.join(parent, path.basename(full))));
    const info = await lstat(checked);
    if (info.isSymbolicLink()) {
        const buffer = Buffer.from(await readlink(checked));
        return { buffer, contentHash: createHash("sha256").update(buffer).digest("hex") };
    }
    if (!info.isFile()) return null;
    const resolved = await realpath(checked);
    safeJoin(root, path.relative(root, resolved));
    const handle = await open(resolved, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
        if (!hashOversized && (await handle.stat()).size > maxBytes) return { tooLarge: true };
        if (!Number.isFinite(maxBytes)) return { buffer: await handle.readFile() };
        const hash = createHash("sha256");
        const chunks: Buffer[] = [];
        let size = 0;
        // Hash every byte from the same safe handle; retain only display-sized files in memory.
        for await (const chunk of handle.createReadStream({ autoClose: false })) {
            hash.update(chunk);
            size += chunk.length;
            if (!hashOversized && size > maxBytes) return { tooLarge: true };
            if (size <= maxBytes) chunks.push(chunk);
            else chunks.length = 0;
        }
        const contentHash = hash.digest("hex");
        return size > maxBytes ? { tooLarge: true, contentHash } : { buffer: Buffer.concat(chunks), contentHash };
    } finally {
        await handle.close();
    }
}

// A symlink's blob holds its target path and a submodule's ID names a commit; only regular files hold their content.
function regularFile(mode: string | undefined) {
    return mode === undefined || mode.startsWith("100");
}

// Git reports image sides only for files it diffs as binary. Find the rest, keeping only sides whose exact bytes have
// an image signature or an <svg> root, so text with an image name, such as a Git LFS pointer, keeps its text diff:
// - Git diffs a file as text when its first 8000 bytes contain no NUL, which some valid JPEGs and every SVG satisfy.
// - Git omits the index line only when content is unchanged (a pure rename or mode change), so both sides are the base blob.
// Pass patches before mergeTypeChanges, so that a symlink replaced by an image checks the image alone.
async function addImageSides(repoRoot: string, baseCommit: string, patches: DiffFile[], textImageIds: Map<DiffFile, [string, string]>) {
    const candidates: { file: DiffFile; sides: ImageSides }[] = [];
    const unchanged: DiffFile[] = [];
    for (const file of patches) {
        if (file.imageSides || file.binary || !(imagePath(file.path) || imagePath(file.oldPath))) continue;
        const ids = textImageIds.get(file);
        if (ids) {
            const sides: ImageSides = {};
            if (file.status !== "added" && regularFile(file.oldMode)) sides.old = ids[0];
            if (file.status !== "deleted" && regularFile(file.newMode)) sides.new = ids[1];
            candidates.push({ file, sides });
        } else if (!file.hunks.length && (file.status === "modified" || file.status === "renamed")
            && regularFile(file.oldMode) && regularFile(file.newMode)) {
            unchanged.push(file);
        }
    }
    if (unchanged.length) {
        // cat-file reads one object name per line, so resolve a path containing a line break on its own.
        const names = await Promise.all(unchanged.map(async (file) => {
            const name = `${baseCommit}:${file.oldPath ?? file.path}`;
            if (!/[\r\n]/.test(name)) return name;
            const resolved = await runGit(repoRoot, ["rev-parse", "--verify", "--quiet", name], { allowFail: true, env: { GIT_NO_LAZY_FETCH: "1" } });
            return resolved.ok ? resolved.stdout.trim() : null;
        }));
        const lookups = unchanged.flatMap((file, i) => names[i] ? [{ file, name: names[i] }] : []);
        const lookup = await runGit(repoRoot, ["cat-file", "--batch-check=%(objectname) %(objecttype)"], {
            allowFail: true, env: { GIT_NO_LAZY_FETCH: "1" },
            input: lookups.map(({ name }) => `${name}\n`).join(""),
        });
        const lines = lookup.ok ? lookup.stdout.split("\n") : [];
        lookups.forEach(({ file }, i) => {
            const blob = /^([0-9a-f]{40}|[0-9a-f]{64}) blob$/.exec(lines[i] ?? "");
            if (blob) candidates.push({ file, sides: { old: blob[1], new: blob[1] } });
        });
    }
    if (!candidates.length) return;
    // One stream for every candidate, since where images live in Git LFS every changed image is a text candidate.
    // Only signatures are kept, so memory does not grow with the candidates' total size.
    const signatures = await readGitBlobPrefixes(repoRoot, candidates.flatMap(({ sides }) => [sides.old, sides.new].filter((oid) => oid !== undefined)),
        MAX_IMAGE_BYTES, DIFF_IMAGE_SNIFF_BYTES);
    for (const { file, sides } of candidates) {
        const images: ImageSides = {};
        let raster = false;
        for (const side of ["old", "new"] as const) {
            const oid = sides[side];
            if (!oid) continue;
            // Git's diff names an unstaged file's blob without storing it; use the file only if its bytes still match.
            const bytes = signatures.get(oid) ?? (side === "new" ? await readMatchingWorkingImage(repoRoot, file, oid) : null);
            const type = Buffer.isBuffer(bytes) && diffImageType(bytes);
            if (!type) continue;
            images[side] = oid;
            raster ||= type !== "svg";
        }
        if (!images.old && !images.new) continue;
        file.imageSides = images;
        // As Git does, show the whole change as binary when either side is. SVG is text and keeps its diff.
        if (raster && textImageIds.has(file)) Object.assign(file, { binary: true, hunks: [], additions: 0, deletions: 0 });
    }
}

// Refresh stores a new revision only when the fingerprint changes. Bump this when capture records data that Git's diff
// output does not show, so the next refresh of an existing review stores that data rather than keeping the revision
// captured without it. Version 2 added image sides, which a pure rename or mode change gains with an unchanged diff.
// Version 3 added SVG image sides.
const CAPTURE_VERSION = 3;

// scope "all" diffs the working tree against the merge-base with `base` (the whole branch or PR);
// scope "pending" diffs it against HEAD, so committed work is left out.
export async function captureSnapshot({ repoRoot, base, paths, exclude, includeUntracked = true, contextLines = 5, scope = "all", delivered }: CaptureOptions,
    readGit: typeof runGit = runGit): Promise<Snapshot> {
    // Reads that do not depend on each other run together. Each Git process is slow on a loaded machine,
    // and a refresh that waited for every read in turn took several of those delays.
    const [head, branch, mergeBase, upstream] = await allFinished([
        runGit(repoRoot, ["rev-parse", "HEAD"]).then((result) => result.stdout.trim()),
        runGit(repoRoot, ["rev-parse", "--abbrev-ref", "HEAD"]).then((result) => result.stdout.trim()),
        scope === "pending" ? null : runGit(repoRoot, ["merge-base", base!, "HEAD"], { allowFail: true }),
        readUpstream(repoRoot),
    ]);
    let baseCommit = head;
    let separation: DeliveredSeparation | undefined;
    if (mergeBase) {
        baseCommit = mergeBase.ok && mergeBase.stdout.trim()
            ? mergeBase.stdout.trim()
            : (await runGit(repoRoot, ["rev-parse", "--verify", base!])).stdout.trim();
        if (delivered) ({ baseCommit, separation } = await separateDelivered(repoRoot, baseCommit, delivered));
    }
    const pathspec = buildPathspec(paths, exclude);

    // Explicit prefixes keep the a/ and b/ headers the parser expects, whatever diff.noprefix or diff.mnemonicPrefix say.
    // --no-textconv keeps hunks in the file's real content, which anchors and agent edits use.
    const [diff, list] = await allFinished([
        readGit(repoRoot, [
            "diff", "--no-color", "--no-ext-diff", "--no-textconv", "--full-index", "--find-renames", "--src-prefix=a/", "--dst-prefix=b/", `-U${contextLines}`, baseCommit, "--", ...pathspec,
        ]),
        includeUntracked ? readGit(repoRoot, ["ls-files", "--others", "--exclude-standard", "-z", "--", ...pathspec]) : null,
    ]);
    const status = await readGit(repoRoot, ["status", "--porcelain=v1", "-z", `--untracked-files=${includeUntracked ? "all" : "no"}`, "--", ...pathspec]);
    const textImageIds = new Map<DiffFile, [string, string]>();
    const patches = parseDiffPatches(diff.stdout, textImageIds);
    await addImageSides(repoRoot, baseCommit, patches, textImageIds);
    const files = mergeTypeChanges(patches);
    const hash = createHash("sha256").update(`capture v${CAPTURE_VERSION}\0`).update(baseCommit).update("\0").update(diff.stdout);

    if (list) {
        const untracked = list.stdout.split("\0").filter(Boolean).sort();
        const represented = new Set(files.filter((file) => file.status !== "deleted").map((file) => file.path));
        for (const rel of untracked) {
            if (represented.has(rel)) continue;
            const entry = await readUntracked(repoRoot, rel).catch((err) => {
                if (errorCode(err) === "ENOENT") return null;
                throw err;
            });
            if (!entry) continue;
            files.push(entry);
            // The whole entry, not only its hunks: an empty, binary, or oversized file all have no hunks.
            hash.update("\0untracked\0").update(rel).update("\0").update(JSON.stringify(entry));
        }
    }
    files.sort((a, b) => a.path.localeCompare(b.path));

    const pending = status.stdout.split("\0");
    // Status can report an unstaged modification for a stale index stat entry
    // even when Git's content-aware diff is empty. Do not refresh the user's index.
    const uncommittedFiles: string[] = [];
    const checkContent: string[] = [];
    let pathChange = false;
    let modified = 0;
    for (let i = 0; i < pending.length; i++) {
        const entry = pending[i];
        if (!entry) continue;
        const [index, worktree] = entry;
        const file = entry.slice(3);
        // Intent-to-add reports an addition or rename in the worktree column.
        if (/[ADRC]/.test(entry.slice(0, 2))) pathChange = true;
        if (index === "M" || worktree === "M") modified++;
        if (index === " " && worktree === "M") checkContent.push(file);
        else uncommittedFiles.push(file);
        if (/[RC]/.test(entry.slice(0, 2))) i++; // NUL porcelain includes the original path as an extra field.
    }
    if (checkContent.length) {
        const diffPaths = baseCommit === head
            ? new Set(files.map((file) => file.path))
            : new Set((await runGit(repoRoot, [
                "diff", "--no-ext-diff", "--no-textconv", "--no-renames", "--name-only", "-z", head, "--", ...pathspec,
            ])).stdout.split("\0"));
        const gitlinks = new Set<string>();
        if (checkContent.some((file) => !diffPaths.has(file))) {
            // Porcelain can report a dirty submodule even when diff has no patch
            // for it. Preserve Git's status decision for gitlinks.
            const index = await runGit(repoRoot, ["ls-files", "--stage", "-z", "--", ...pathspec]);
            for (const entry of index.stdout.split("\0")) {
                if (entry.startsWith("160000 ")) gitlinks.add(entry.slice(entry.indexOf("\t") + 1));
            }
        }
        uncommittedFiles.push(...checkContent.filter((file) => diffPaths.has(file) || gitlinks.has(file)));
    }

    // A swap appears as two modifications, but a scoped status can hide one side.
    const possibleSwap = modified > 1 || (modified === 1 && (paths?.length || exclude?.length));
    const headPaths = baseCommit !== head && files.length && (pathChange || possibleSwap)
        ? await captureHeadPaths(repoRoot, head, files) : [];
    return {
        base,
        baseCommit,
        headCommit: head,
        ...(headPaths.length ? { headPaths } : {}),
        branch,
        upstream,
        uncommittedFiles,
        fingerprint: hash.digest("hex"),
        files,
        ...(separation ? { delivered: separation } : {}),
    };
}

const OBJECT_ONLY = { GIT_NO_LAZY_FETCH: "1" };
const FULL_OID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

type FileDestinations = Map<string, ReadonlySet<string>>;
const HISTORY_FLAGS = ["--no-color", "--no-ext-diff", "--no-textconv", "--break-rewrites", "--find-renames", "--name-status", "-z"];

async function captureHeadPaths(repoRoot: string, head: string, files: DiffFile[]) {
    const { stdout } = await runGit(repoRoot, ["diff", ...HISTORY_FLAGS, head, "--"], { env: OBJECT_ONLY });
    const fields = stdout.split("\0");
    const visible = new Set(files.map(file => file.path));
    const untracked = new Set(files.filter(file => file.untracked).map(file => file.path));
    const paths: NonNullable<ReviewGit["headPaths"]> = [];
    for (let i = 0; fields[i];) {
        const status = fields[i++];
        const source = fields[i++];
        if (status.startsWith("R")) {
            const target = fields[i++];
            if (visible.has(target)) paths.push([target, source]);
        } else if (status === "A" && visible.has(source)) paths.push([source, null]);
        // git rm --cached leaves a visible untracked file and a deletion relative to HEAD.
        else if (status === "D" && untracked.has(source)) paths.push([source, source]);
    }
    return paths;
}

// Read every name before moving any: two renames in the same commit can swap paths.
function traceFileChanges(fields: string[], start: number, current: FileDestinations, direction: "forward" | "backward") {
    const paths = new Set<string>();
    const removed: string[] = [];
    const moved: FileDestinations = new Map();
    let next = start;
    while (fields[next]) {
        const status = fields[next++].trim();
        const source = fields[next++];
        const renamed = status.startsWith("R");
        const target = renamed ? fields[next++] : source;
        if (!source || !target) throw new Error("Missing path in Git file history.");
        const name = direction === "forward" ? source : target;
        const destinations = current.get(name);
        if (!destinations) continue;
        for (const path of destinations) paths.add(path);
        if (renamed || status === (direction === "forward" ? "D" : "A")) removed.push(name);
        if (renamed) moved.set(direction === "forward" ? target : source, destinations);
    }
    for (const name of removed) current.delete(name);
    for (const [source, destinations] of moved) current.set(source, destinations);
    return { next, paths };
}

function remember(pending: Map<string, FileDestinations>, oid: string, paths: FileDestinations) {
    const existing = pending.get(oid);
    if (!existing) {
        pending.set(oid, paths);
        return;
    }
    for (const [name, destinations] of paths) {
        const previous = existing.get(name);
        if (previous !== destinations) existing.set(name, previous ? new Set([...previous, ...destinations]) : destinations);
    }
}

type Child = { oid: string; fields: string[]; start: number; paths?: Set<string> };

async function traceHistory(head: string, tracked: FileDestinations, fields: string[],
    diff: (parent: string, oid: string) => Promise<string[]>, children?: Map<string, Child[]>) {
    const pending = new Map([[head, tracked]]);
    // Reuse the same diffs for the forward walk. Only the first-parent diff describes the merge's own changes.
    const link = (parent: string, child: Child) => {
        if (!children) return;
        const edges = children.get(parent) ?? [];
        edges.push(child);
        children.set(parent, edges);
    };
    const commits = [];
    // An extra NUL starts a commit. Git prefixes the first status, not the path, with a newline.
    for (let i = 0; i < fields.length - 1;) {
        if (fields[i++] !== "" || !FULL_OID.test(fields[i])) throw new Error("Invalid Git file history.");
        const oid = fields[i++];
        const parents = fields[i++].split(" ").filter(Boolean);
        if (!parents.every(parent => FULL_OID.test(parent))) throw new Error("Invalid Git file history parents.");
        const subject = fields[i++];
        const current = pending.get(oid);
        if (!current) throw new Error("Missing child mapping in Git file history.");
        pending.delete(oid);
        // A merge may add a file relative to one parent that already exists on
        // the other. Keep ancestry separate until the two walks meet again.
        for (const parent of parents.slice(1)) {
            const other = new Map(current);
            const delta = await diff(parent, oid);
            traceFileChanges(delta, 0, other, "backward");
            link(parent, { oid, fields: delta, start: 0 });
            remember(pending, parent, other);
        }
        const { next, paths } = traceFileChanges(fields, i, current, "backward");
        if (parents.length) {
            link(parents[0], { oid, fields, start: i, paths });
            remember(pending, parents[0], current);
        }
        i = next;
        commits.push({ oid, subject, paths });
    }
    return { commits, boundaries: pending };
}

// Surviving files have a working-tree name. Deletions only have a base name, so follow them in the other direction.
export async function branchFileHistory(repoRoot: string, base: string, head: string, files: DiffFile[], headPaths: ReviewGit["headPaths"]) {
    if (base === head || !files.length) return [];
    if (!FULL_OID.test(base) || !FULL_OID.test(head)) throw new Error("Expected full Git object IDs for file history.");
    const diff = async (parent: string, oid: string) => (await runGit(repoRoot, ["diff", ...HISTORY_FLAGS, parent, oid, "--"], { env: OBJECT_ONLY })).stdout.split("\0");
    const log = async (...range: string[]) => (await runGit(repoRoot, [
        "log", ...HISTORY_FLAGS, "--no-show-signature", "--no-notes", "--date-order", "--diff-merges=first-parent",
        "--format=%x00%H%x00%P%x00%s", ...range, "--",
    ], { env: OBJECT_ONLY })).stdout.split("\0");
    const fields = await log(`${base}..${head}`);
    const tracked: FileDestinations = new Map();
    const deleted: FileDestinations = new Map();
    const capturedNames = new Map(headPaths);
    for (const file of files) {
        if (file.status === "deleted") {
            deleted.set(file.path, new Set([file.path]));
        } else {
            const name = capturedNames.get(file.path);
            if (name === null || (file.untracked && name === undefined)) continue;
            tracked.set(name ?? file.path, new Set([file.path]));
        }
    }
    const children = deleted.size ? new Map<string, Child[]>() : undefined;
    const { commits, boundaries } = await traceHistory(head, tracked, fields, diff, children);
    if (children) {
        const pending = new Map([[base, deleted]]);
        // Parents outside base..head are entry points for older side branches. Walk the intervening
        // commits, not a net diff: a path may have been deleted and independently re-added on base.
        for (const fork of boundaries.keys()) {
            if (fork === base) continue;
            const ancestry = await log("--ancestry-path", `${fork}..${base}`);
            const older = await traceHistory(base, new Map(deleted), ancestry, diff);
            const names = older.boundaries.get(fork);
            if (names?.size) pending.set(fork, names);
        }
        for (const oid of [...pending.keys(), ...commits.map(commit => commit.oid).reverse()]) {
            const current = pending.get(oid);
            if (!current) continue;
            pending.delete(oid);
            const edges = children.get(oid) ?? [];
            for (const [index, child] of edges.entries()) {
                const names = index === edges.length - 1 ? current : new Map(current);
                const { paths } = traceFileChanges(child.fields, child.start, names, "forward");
                for (const path of paths) child.paths?.add(path);
                if (names.size) remember(pending, child.oid, names);
            }
        }
    }
    return commits.filter(commit => commit.paths.size).map(commit => ({ ...commit, paths: [...commit.paths] }));
}

async function readUpstream(repoRoot: string): Promise<Snapshot["upstream"]> {
    const up = await runGit(repoRoot, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"], { allowFail: true });
    if (!up.ok || !up.stdout.trim()) return null;
    const counts = await runGit(repoRoot, ["rev-list", "--left-right", "--count", "@{u}...HEAD"], { allowFail: true });
    const [behind = null, ahead = null] = counts.ok ? counts.stdout.trim().split(/\s+/).map(Number) : [null, null];
    return { name: up.stdout.trim(), ahead, behind };
}

async function hasCommit(repoRoot: string, oid: string): Promise<boolean> {
    return FULL_OID.test(oid)
        && (await runGit(repoRoot, ["cat-file", "-e", `${oid}^{commit}`], { allowFail: true, env: OBJECT_ONLY })).ok;
}

const isAncestor = async (repoRoot: string, ancestor: string, descendant: string) =>
    (await runGit(repoRoot, ["merge-base", "--is-ancestor", ancestor, descendant], { allowFail: true, env: OBJECT_ONLY })).ok;

// Squash and rebase merges leave the PR head outside the base, so the diff starts at the PR head when HEAD still
// contains it. Anything else keeps the normal base rather than hide work.
async function separateDelivered(repoRoot: string, baseCommit: string, { headRefOid, mergeCommitOid }: DeliveredCommits) {
    const keep = (separation: DeliveredSeparation) => ({ baseCommit, separation });
    if (mergeCommitOid && await hasCommit(repoRoot, mergeCommitOid) && await isAncestor(repoRoot, mergeCommitOid, baseCommit)) return keep("in-base");
    if (!headRefOid || !await hasCommit(repoRoot, headRefOid)) return keep("unavailable");
    if (await isAncestor(repoRoot, headRefOid, baseCommit)) return keep("in-base");
    if (!await isAncestor(repoRoot, headRefOid, "HEAD")) return keep("not-in-branch");
    return { baseCommit: headRefOid, separation: "separated" as const };
}

// Commits on HEAD after a pull request's head, or null when HEAD does not contain that commit.
export async function commitsAfter(repoRoot: string, oid: string): Promise<number | null> {
    if (!await hasCommit(repoRoot, oid) || !await isAncestor(repoRoot, oid, "HEAD")) return null;
    const count = await runGit(repoRoot, ["rev-list", "--count", `${oid}..HEAD`], { allowFail: true });
    return count.ok ? Number(count.stdout.trim()) : null;
}

export async function readWorkingFile(repoRoot: string, relPath: string) {
    try {
        const result = await readRepoFile(repoRoot, relPath);
        return result && !result.tooLarge ? result.buffer.toString("utf8").split("\n").map((l) => (l.endsWith("\r") ? l.slice(0, -1) : l)) : null;
    } catch (err) {
        if (errorCode(err) === "ENOENT" || errorCode(err) === "ENOTDIR") return null;
        throw err;
    }
}

export async function readCommitFile(repoRoot: string, commit: string, relPath: string) {
    const r = await runGit(repoRoot, ["show", `${commit}:${relPath}`], { allowFail: true });
    if (!r.ok) return null;
    return r.stdout.split("\n").map((l) => (l.endsWith("\r") ? l.slice(0, -1) : l));
}

export async function readMatchingWorkingImage(repoRoot: string, file: DiffFile, expected: string): Promise<Buffer | "too-large" | "changed" | null> {
    try {
        const result = await readRepoFile(repoRoot, file.path, MAX_IMAGE_BYTES, false);
        if (!result) return null;
        if (result.tooLarge) return "too-large";
        const bytes = result.buffer;
        if (file.untracked) return result.contentHash === expected ? bytes : "changed";
        const blobId = (content: Buffer) => createHash(expected.length === 64 ? "sha256" : "sha1")
            .update(`blob ${content.length}\0`).update(content).digest("hex");
        if (blobId(bytes) === expected) return bytes;
        // Git hashes text after converting CRLF to LF on check-in (core.autocrlf, text, eol). XML parsers read CRLF as
        // LF, so an SVG that matches once converted renders exactly as its blob does.
        const normalized = diffImageType(bytes) === "svg" && Buffer.from(bytes.toString("latin1").replaceAll("\r\n", "\n"), "latin1");
        return normalized && blobId(normalized) === expected ? bytes : "changed";
    } catch (err) {
        if (errorCode(err) === "ENOENT" || errorCode(err) === "ENOTDIR") return null;
        throw err;
    }
}
