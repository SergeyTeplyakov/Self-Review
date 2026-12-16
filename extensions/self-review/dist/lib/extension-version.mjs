import { assertProviderBuild as __selfReviewAssertBuild } from "../web/provider-build.mjs";
__selfReviewAssertBuild("7e9e9b787dddc88010a7a057a5715e0781fecc426485a53347e8dd36adecb6f1");
import { isRecord } from "../web/contracts.mjs";
export function parseExtensionVersion(value) {
    if (!isRecord(value)
        || typeof value.version !== "string" || !value.version.trim()
        || typeof value.buildId !== "string" || !/^[a-f0-9]{12}$/.test(value.buildId)) {
        throw new Error("Invalid Self-Review extension version metadata.");
    }
    return { version: value.version, buildId: value.buildId };
}
