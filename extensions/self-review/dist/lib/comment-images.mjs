import { assertProviderBuild as __selfReviewAssertBuild } from "../web/provider-build.mjs";
__selfReviewAssertBuild("a3e433f261bdd9a9ec678406a9892478770b3b6f83b8d53298e8b33c7d8fe4ca");
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { ReviewError } from "../web/contracts.mjs";
import { IMAGE_TYPES, imageType, MAX_IMAGE_BYTES } from "./image-format.mjs";
export { MAX_IMAGE_BYTES };
const MAX_BATCH_IMAGE_BYTES = 16 * 1024 * 1024;
const MAX_IMAGES = 4;
function imageLocation(store, reviewId, id) {
    const extension = /^([a-f0-9]{64})\.(png|jpg|gif|webp)$/.exec(id)?.[2];
    if (!extension)
        throw new ReviewError("invalid_input", "Invalid comment image reference.");
    return { file: path.join(store.reviewDir(reviewId), "comment-images", id), mimeType: IMAGE_TYPES[extension] };
}
export async function saveCommentImage(store, reviewId, bytes) {
    const type = imageType(bytes);
    if (!type || bytes.length > MAX_IMAGE_BYTES)
        throw new ReviewError("invalid_input", "Paste a PNG, JPEG, GIF, or WebP image up to 2 MB.");
    const id = `${createHash("sha256").update(bytes).digest("hex")}.${type}`;
    const { file } = imageLocation(store, reviewId, id);
    await mkdir(path.dirname(file), { recursive: true });
    const temporary = `${file}.${randomUUID()}.tmp`;
    try {
        await writeFile(temporary, bytes, { flag: "wx" });
        await rename(temporary, file);
    }
    finally {
        await rm(temporary, { force: true });
    }
    return id;
}
export async function readCommentImage(store, reviewId, id) {
    const { file, mimeType } = imageLocation(store, reviewId, id);
    try {
        return { bytes: await readFile(file), mimeType };
    }
    catch (error) {
        if (error instanceof Error && "code" in error && error.code === "ENOENT") {
            throw new ReviewError("not_found", "A comment image is missing. Remove it and paste it again.");
        }
        throw error;
    }
}
export const commentImagePath = (store, reviewId, id) => imageLocation(store, reviewId, id).file;
export async function commentImageIds(store, reviewId, input) {
    if (input === undefined)
        return [];
    if (!Array.isArray(input) || input.length > MAX_IMAGES || !input.every((id) => typeof id === "string")) {
        throw new ReviewError("invalid_input", `A comment can attach up to ${MAX_IMAGES} images.`);
    }
    const ids = [...new Set(input)];
    await Promise.all(ids.map((id) => readCommentImage(store, reviewId, id)));
    return ids;
}
export async function checkBatchImageBudget(store, reviewId, images) {
    let total = 0;
    const sizes = new Map();
    for (const id of images) {
        let size = sizes.get(id);
        if (size === undefined) {
            size = (await stat(imageLocation(store, reviewId, id).file)).size;
            sizes.set(id, size);
        }
        total += size;
        if (total > MAX_BATCH_IMAGE_BYTES) {
            throw new ReviewError("invalid_input", "This review exceeds the 16 MB total image limit. Send some comments individually, then submit the remaining drafts.");
        }
    }
}
