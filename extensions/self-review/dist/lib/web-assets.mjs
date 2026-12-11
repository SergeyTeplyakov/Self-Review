import { assertProviderBuild as __selfReviewAssertBuild } from "../web/provider-build.mjs";
__selfReviewAssertBuild("f78035d54be23908122eb0588ba254ad8cc590402a83a64e3e4ee5912ddd4fd4");
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { isRecord } from "../web/contracts.mjs";
import { assertProviderBuild } from "../web/provider-build.mjs";
function hashes(value) {
    return isRecord(value) && Object.keys(value).length > 0
        && Object.entries(value).every(([file, hash]) => !path.isAbsolute(file) && !file.includes("\\") && !file.includes(":")
            && file.split("/").every((part) => part !== "" && part !== "." && part !== "..")
            && typeof hash === "string" && /^[a-f0-9]{64}$/.test(hash));
}
function sameHashes(left, right) {
    return Object.keys(left).length === Object.keys(right).length
        && Object.entries(left).every(([file, hash]) => right[file] === hash);
}
// Capture once at provider startup, not when each canvas opens. HTTP requests never read mutable assets.
export async function loadWebAssets(webRoot) {
    const root = path.dirname(webRoot);
    async function manifest() {
        const value = JSON.parse(await readFile(path.join(root, "browser-assets.json"), "utf8"));
        if (!isRecord(value) || typeof value.providerBuildId !== "string"
            || !/^[a-f0-9]{64}$/.test(value.providerBuildId) || !hashes(value.provider) || !hashes(value.web)) {
            throw new Error("Invalid Self-Review browser asset manifest. Rebuild and reload extensions in this session.");
        }
        assertProviderBuild(value.providerBuildId);
        return { providerBuildId: value.providerBuildId, provider: value.provider, web: value.web };
    }
    async function verifiedFiles(files, directory) {
        return new Map(await Promise.all(Object.entries(files).map(async ([file, hash]) => {
            const bytes = await readFile(path.join(directory, file));
            if (createHash("sha256").update(bytes.toString("utf8").replace(/\r\n?/g, "\n")).digest("hex") !== hash) {
                throw new Error(`Self-Review build is incomplete (${file}). Rebuild and reload extensions in this session.`);
            }
            return [file, bytes];
        })));
    }
    async function capture(value) {
        const [web] = await Promise.all([
            verifiedFiles(value.web, webRoot),
            verifiedFiles(value.provider, root),
        ]);
        return web;
    }
    const initial = await manifest();
    let current = initial;
    let files = await capture(initial);
    let refreshing;
    const listeners = new Set();
    return {
        subscribe(listener) {
            listeners.add(listener);
            return () => { listeners.delete(listener); };
        },
        get(file) {
            const bytes = files.get(file);
            if (!bytes)
                throw new Error(`Self-Review browser asset is missing: ${file}`);
            return bytes;
        },
        refresh() {
            const run = async () => {
                const next = await manifest();
                if (!sameHashes(initial.provider, next.provider)) {
                    throw new Error("Self-Review was updated. Reload extensions in this session to use the new build.");
                }
                if (sameHashes(current.web, next.web))
                    return false;
                const candidate = await capture(next);
                files = candidate;
                current = next;
                for (const listener of listeners)
                    listener();
                return true;
            };
            // A request during capture may be the last event for a newer build, even if capture fails.
            const next = refreshing ? refreshing.then(run, run) : run();
            const result = next.finally(() => {
                if (refreshing === result)
                    refreshing = undefined;
            });
            refreshing = result;
            return result;
        },
    };
}
