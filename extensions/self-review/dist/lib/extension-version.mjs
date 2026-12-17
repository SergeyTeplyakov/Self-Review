import { assertProviderBuild as __selfReviewAssertBuild } from "../web/provider-build.mjs";
__selfReviewAssertBuild("f12d269aa3d65838a09861f94039237c5fa184f2a488a12052b253f89deaca94");
import { isRecord } from "../web/contracts.mjs";
export function parseExtensionVersion(value) {
    if (!isRecord(value)
        || typeof value.version !== "string" || !value.version.trim()
        || typeof value.buildId !== "string" || !/^[a-f0-9]{12}$/.test(value.buildId)) {
        throw new Error("Invalid Self-Review extension version metadata.");
    }
    return { version: value.version, buildId: value.buildId };
}
