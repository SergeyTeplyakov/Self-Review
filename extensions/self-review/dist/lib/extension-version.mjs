import { assertProviderBuild as __selfReviewAssertBuild } from "../web/provider-build.mjs";
__selfReviewAssertBuild("57925a0ccb1d96c1fd03418e9dfc723f04bca3d5790dbdb8fa41e9311e8c481b");
import { isRecord } from "../web/contracts.mjs";
export function parseExtensionVersion(value) {
    if (!isRecord(value)
        || typeof value.version !== "string" || !value.version.trim()
        || typeof value.buildId !== "string" || !/^[a-f0-9]{12}$/.test(value.buildId)) {
        throw new Error("Invalid Self-Review extension version metadata.");
    }
    return { version: value.version, buildId: value.buildId };
}
