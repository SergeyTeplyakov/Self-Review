import { assertProviderBuild as __selfReviewAssertBuild } from "../web/provider-build.mjs";
__selfReviewAssertBuild("068171cab93a6b0b53456150cc3ad9c7e6daef50c3fc7b504150c1d58ef847fe");
import { isRecord } from "../web/contracts.mjs";
export function parseExtensionVersion(value) {
    if (!isRecord(value)
        || typeof value.version !== "string" || !value.version.trim()
        || typeof value.buildId !== "string" || !/^[a-f0-9]{12}$/.test(value.buildId)) {
        throw new Error("Invalid Self-Review extension version metadata.");
    }
    return { version: value.version, buildId: value.buildId };
}
