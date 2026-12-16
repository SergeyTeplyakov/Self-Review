// Read-only Git process boundary shared by repository capture and settings identity.
import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { promisify } from "node:util";

const FULL_OID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const OBJECT_ENV = { GIT_NO_LAZY_FETCH: "1", GIT_TERMINAL_PROMPT: "0" };

// Unlike Promise.all, fail only after every Git read has finished. A Git process that outlives the call keeps
// its working directory busy, and on Windows that stops the checkout from being deleted.
export async function allFinished<T extends readonly unknown[] | []>(reads: T): Promise<{ -readonly [P in keyof T]: Awaited<T[P]> }> {
    const results = await Promise.allSettled<unknown>(reads);
    const values: unknown[] = [];
    for (const result of results) {
        if (result.status === "rejected") throw result.reason;
        values.push(result.value);
    }
    return values as { -readonly [P in keyof T]: Awaited<T[P]> };
}

export async function readGitBlob(cwd: string, oid: string, maxBytes: number): Promise<Buffer | "too-large" | null> {
    if (!FULL_OID.test(oid)) throw new Error("Expected a full Git object ID.");
    try {
        const { stdout } = await promisify(execFile)("git", ["cat-file", "blob", oid], {
            cwd, encoding: "buffer", maxBuffer: maxBytes, windowsHide: true, env: { ...process.env, ...OBJECT_ENV },
        });
        return stdout;
    } catch (error) {
        if (error instanceof Error && "code" in error) {
            if (error.code === 128) return null;
            if (error.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") return "too-large";
        }
        throw error;
    }
}

// Reads the first prefixBytes of every listed blob that exists locally and fits in maxBytes, with two Git processes
// however many are listed. The blobs stream through and only their prefixes are kept, so memory stays bounded by
// prefixBytes per blob however large the blobs are. Failures leave blobs out, as if missing.
export async function readGitBlobPrefixes(cwd: string, oids: string[], maxBytes: number, prefixBytes: number): Promise<Map<string, Buffer>> {
    return readBlobBatch(cwd, oids, maxBytes, prefixBytes, bytes => bytes);
}

export async function readGitBlobHashes(cwd: string, oids: string[], maxBytes: number): Promise<Map<string, string>> {
    // Keep only one full image at a time, not the sum of all the images in the review.
    return readBlobBatch(cwd, oids, maxBytes, maxBytes, bytes => createHash("sha256").update(bytes).digest("hex"));
}

async function readBlobBatch<T>(cwd: string, oids: string[], maxBytes: number, prefixBytes: number, project: (bytes: Buffer) => T) {
    const results = new Map<string, T>();
    const listed = [...new Set(oids)];
    if (listed.some((oid) => !FULL_OID.test(oid))) throw new Error("Expected full Git object IDs.");
    if (!listed.length) return results;
    // Sizes come first so that --batch never has to stream a blob too large to use.
    const check = await runGit(cwd, ["cat-file", "--batch-check=%(objectname) %(objecttype) %(objectsize)"],
        { allowFail: true, env: OBJECT_ENV, input: listed.map((oid) => `${oid}\n`).join("") });
    const wanted = check.stdout.split("\n").map((line) => line.split(" "))
        .filter(([, type, size]) => type === "blob" && Number(size) <= maxBytes).map(([oid]) => oid);
    if (!wanted.length) return results;
    await new Promise<void>((resolve) => {
        const child = spawn("git", ["cat-file", "--batch"], {
            cwd, windowsHide: true, env: { ...process.env, ...OBJECT_ENV }, stdio: ["pipe", "pipe", "ignore"],
        });
        // --batch prints "<oid> <type> <size>\n<content>\n" per object, or "<oid> missing\n".
        let header: Buffer[] = [];
        let object: { oid: string; blob: boolean; size: number; read: number; kept: Buffer[] } | null = null;
        child.stdout.on("data", (chunk: Buffer) => {
            for (let pos = 0; pos < chunk.length;) {
                if (object) {
                    const take = Math.min(object.size + 1 - object.read, chunk.length - pos);
                    const keep = Math.min(take, Math.min(prefixBytes, object.size) - object.read);
                    // Copy, so a kept prefix does not pin the whole chunk.
                    if (keep > 0) object.kept.push(Buffer.from(chunk.subarray(pos, pos + keep)));
                    object.read += take;
                    pos += take;
                    if (object.read === object.size + 1) {
                        if (object.blob) results.set(object.oid, project(Buffer.concat(object.kept)));
                        object = null;
                    }
                    continue;
                }
                const eol = chunk.indexOf(10, pos);
                if (eol < 0) {
                    header.push(Buffer.from(chunk.subarray(pos)));
                    break;
                }
                const [oid, type, size] = Buffer.concat([...header, chunk.subarray(pos, eol)]).toString("latin1").split(" ");
                header = [];
                pos = eol + 1;
                if (size !== undefined) object = { oid, blob: type === "blob", size: Number(size), read: 0, kept: [] };
            }
        });
        child.on("error", () => resolve());
        child.on("close", () => resolve());
        child.stdin.on("error", () => {});
        child.stdin.end(wanted.map((oid) => `${oid}\n`).join(""));
    });
    return results;
}

/**
 * @param {string} cwd
 * @param {string[]} args
 * @returns {Promise<{ok: boolean, stdout: string, stderr: string, exitCode: number | null}>}
 */
export function runGit(cwd: string, args: string[], { allowFail = false, input, env }: {
    allowFail?: boolean | ((exitCode: number, stderr: string) => boolean); input?: string; env?: NodeJS.ProcessEnv;
} = {}): Promise<{
    ok: boolean;
    stdout: string;
    stderr: string;
    exitCode: number | null;
}> {
    return new Promise<{ ok: boolean; stdout: string; stderr: string; exitCode: number | null }>((resolve, reject) => {
        const child = execFile(
            "git",
            ["--no-pager", "-c", "core.quotepath=false", ...args],
            {
                cwd,
                maxBuffer: 256 * 1024 * 1024,
                windowsHide: true,
                encoding: "utf8",
                env: { ...process.env, GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0", ...env },
            },
            (err, stdout, stderr) => {
                if (err) {
                    const allowed = typeof allowFail === "function" ? typeof err.code === "number" && allowFail(err.code, stderr) : allowFail;
                    if (!allowed) {
                        reject(new Error(`git ${args[0]} failed: ${(stderr || err.message).trim().split("\n").slice(0, 3).join(" ")}`));
                        return;
                    }
                }
                resolve({ ok: !err, stdout: stdout ?? "", stderr: stderr ?? "", exitCode: err ? typeof err.code === "number" ? err.code : null : 0 });
            },
        );
        if (input !== undefined && child.stdin) {
            child.stdin.on("error", reject);
            child.stdin.end(input);
        }
    });
}
