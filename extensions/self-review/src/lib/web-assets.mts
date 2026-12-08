import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { isRecord } from "../web/contracts.mjs";

interface AssetManifest {
    provider: Record<string, string>;
    web: Record<string, string>;
}

export interface WebAssets {
    get(file: string): Buffer;
    refresh(): Promise<boolean>;
}

function hashes(value: unknown): value is Record<string, string> {
    return isRecord(value) && Object.keys(value).length > 0
        && Object.entries(value).every(([file, hash]) =>
            !path.isAbsolute(file) && !file.includes("\\") && !file.includes(":")
            && file.split("/").every((part) => part !== "" && part !== "." && part !== "..")
            && typeof hash === "string" && /^[a-f0-9]{64}$/.test(hash));
}

function sameHashes(left: Record<string, string>, right: Record<string, string>): boolean {
    return Object.keys(left).length === Object.keys(right).length
        && Object.entries(left).every(([file, hash]) => right[file] === hash);
}

// Capture once at provider startup, not when each canvas opens. HTTP requests never read mutable assets.
export async function loadWebAssets(webRoot: string): Promise<WebAssets> {
    const root = path.dirname(webRoot);
    async function manifest(): Promise<AssetManifest> {
        const value: unknown = JSON.parse(await readFile(path.join(root, "browser-assets.json"), "utf8"));
        if (!isRecord(value) || !hashes(value.provider) || !hashes(value.web)) {
            throw new Error("Invalid Self-Review browser asset manifest. Rebuild and reload extensions in this session.");
        }
        return { provider: value.provider, web: value.web };
    }
    async function verifiedFiles(files: Record<string, string>, directory: string): Promise<Map<string, Buffer>> {
        return new Map(await Promise.all(Object.entries(files).map(async ([file, hash]) => {
            const bytes = await readFile(path.join(directory, file));
            if (createHash("sha256").update(bytes.toString("utf8").replace(/\r\n?/g, "\n")).digest("hex") !== hash) {
                throw new Error(`Self-Review build is incomplete (${file}). Rebuild and reload extensions in this session.`);
            }
            return [file, bytes] as const;
        })));
    }
    async function capture(value: AssetManifest): Promise<Map<string, Buffer>> {
        const [web] = await Promise.all([
            verifiedFiles(value.web, webRoot),
            verifiedFiles(value.provider, root),
        ]);
        return web;
    }

    const initial = await manifest();
    let current = initial;
    let files = await capture(initial);
    let refreshing: Promise<boolean> | undefined;
    return {
        get(file) {
            const bytes = files.get(file);
            if (!bytes) throw new Error(`Self-Review browser asset is missing: ${file}`);
            return bytes;
        },
        refresh() {
            return refreshing ??= (async () => {
                const next = await manifest();
                if (!sameHashes(initial.provider, next.provider)) {
                    throw new Error("Self-Review was updated. Reload extensions in this session to use the new build.");
                }
                if (sameHashes(current.web, next.web)) return false;
                const candidate = await capture(next);
                files = candidate;
                current = next;
                return true;
            })().finally(() => { refreshing = undefined; });
        },
    };
}
