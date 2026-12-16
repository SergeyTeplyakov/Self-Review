import type { Review } from "../../types/review.js";
import type { FileHistory } from "../../types/contracts.js";
import type { DiscussionCounts } from "./thread-view.mjs";
import { isRecord } from "./contracts.mjs";

export interface FileFilters {
    query: string;
    discussion: string;
    status: string;
    folder: string;
}

export const emptyFilters: FileFilters = { query: "", discussion: "", status: "", folder: "" };

export function isHeadPaths(value: unknown): value is FileHistory["headPaths"] {
    return value === undefined || (Array.isArray(value) && value.every(pair => Array.isArray(pair)
        && pair.length === 2 && typeof pair[0] === "string" && (pair[1] === null || typeof pair[1] === "string")));
}

export function isFileHistory(value: unknown): value is FileHistory {
    const paths = (v: unknown) => Array.isArray(v) && v.every(p => typeof p === "string");
    return isRecord(value) && typeof value.reviewId === "string" && typeof value.revisionId === "string"
        && typeof value.headCommit === "string" && isHeadPaths(value.headPaths) && (value.since === null || typeof value.since === "string")
        && paths(value.changed) && Array.isArray(value.commits) && value.commits.every(c =>
            isRecord(c) && typeof c.oid === "string" && typeof c.subject === "string" && paths(c.paths));
}

export function lastCompletedReview(review: Review) {
    return [...(review.agentReviews ?? [])].reverse().find(run => run.state === "completed");
}

export function comparisonView(review: Review, total: number | undefined, choice: string, history: FileHistory | null, ago: (date: string) => string) {
    const pending = review.scope === "pending";
    const selected = choice || (pending ? "pending" : "all");
    const revision = review.currentRevisionId ?? "";
    const last = lastCompletedReview(review);
    const option = (key: string, label: string, detail: string, count?: number, range = "") => ({
        key, label, detail, range, selected: selected === key,
        count: count === undefined ? "" : `${count} ${count === 1 ? "file" : "files"}`,
    });
    return {
        choices: [
            option("all", "All changes", "Branch commits and local edits", pending ? undefined : total, pending ? "" : revision),
            ...(last && history?.since ? [option("since", "Since last review", `Agent review · ${ago(last.finishedAt ?? last.createdAt)}`,
                history.changed.length, last.revisionId === revision ? revision : `${last.revisionId} → ${revision}`)] : []),
            option("pending", "Uncommitted changes", `Since the latest commit · ${review.git?.headCommit?.slice(0, 7) ?? "HEAD"}`,
                pending ? total : undefined, pending ? revision : ""),
        ],
        commits: history?.commits.map(c => option(c.oid, c.oid.slice(0, 7), c.subject || "(no subject)", c.paths.length)) ?? [],
    };
}

// Match ** across whole path components, and * and ? only within one component.
function wildcard(parts: string[], pattern: string[], star: string, equal: (part: string, token: string) => boolean) {
    const matched = Array.from({ length: parts.length + 1 }, (_, i) => i === 0);
    for (const token of pattern) {
        if (token === star) {
            for (let i = 1; i <= parts.length; i++) matched[i] ||= matched[i - 1];
        } else {
            for (let i = parts.length; i > 0; i--) matched[i] = matched[i - 1] && equal(parts[i - 1], token);
            matched[0] = false;
        }
    }
    return matched[parts.length];
}

function matchesPath(path: string, pattern: string): boolean {
    const lower = path.toLowerCase();
    if (/[?*]/.test(pattern)) {
        const parts = lower.split("/");
        return wildcard(pattern.includes("/") ? parts : parts.slice(-1), pattern.split("/"), "**",
            (part, token) => wildcard([...part], [...token], "*", (c, t) => t === "?" || c === t));
    }
    if (lower.includes(pattern)) return true;
    if (pattern.includes("/")) return false;
    // A gap must resume at a word boundary: CCT and CamelCT match CamelCasedThing.
    const name = path.slice(path.lastIndexOf("/") + 1);
    let next = 0, adjacent = 0;
    for (let i = 0; i < name.length; i++) {
        if (name[i].toLowerCase() !== pattern[next]) continue;
        if (i !== adjacent && /[a-z0-9]/i.test(name[i - 1]) && !/[A-Z]/.test(name[i])) continue;
        adjacent = i + 1;
        if (++next === pattern.length) return true;
    }
    return false;
}

export function fileTreeView<T extends { path: string; status: string }>(
    files: T[], counts: ReadonlyMap<string, DiscussionCounts>, filters: FileFilters, choice: string, history: FileHistory | null,
) {
    const patterns = filters.query.toLowerCase().replaceAll("\\", "/").split(",").map(p => p.trim()).filter(Boolean);
    const include = patterns.filter(p => !p.startsWith("!"));
    const exclude = patterns.filter(p => p.startsWith("!")).map(p => p.slice(1).trim()).filter(Boolean);
    const commit = history?.commits.find(c => c.oid === choice);
    const paths = choice ? new Set(choice === "since" ? history?.changed : commit?.paths) : null;
    const folders = new Set<string>();
    const visible = files.filter(file => {
        const { path, status } = file;
        for (let i = path.indexOf("/"); i !== -1; i = path.indexOf("/", i + 1)) folders.add(path.slice(0, i + 1));
        if (paths && !paths.has(path)) return false;
        if (filters.status && status !== filters.status) return false;
        if (!path.startsWith(filters.folder)) return false;
        const discussions = counts.get(path);
        if (filters.discussion === "open" && !discussions?.toAddress) return false;
        if (filters.discussion === "any" && !discussions?.total) return false;
        if (filters.discussion === "none" && discussions?.total) return false;
        return (!include.length || include.some(p => matchesPath(path, p))) && !exclude.some(p => matchesPath(path, p));
    });
    if (filters.folder) folders.add(filters.folder);
    const count = Object.values(filters).filter(v => v.trim()).length;
    return {
        visible, folders: [...folders].sort(), count,
        label: choice === "since" ? "Since last review" : choice.slice(0, 7),
        heading: count || choice ? `Files (${visible.length} of ${files.length})` : `Files (${files.length})`,
    };
}
