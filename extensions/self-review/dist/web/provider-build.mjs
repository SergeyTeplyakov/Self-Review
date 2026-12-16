// The build replaces this marker and stamps every Node compiler output with the same identity.
export const PROVIDER_BUILD_ID = "dcfa6b1428ece3ba2c60a054b67859e521caa6dfbff40896e6eb685de522e1f8";
export function assertProviderBuild(buildId) {
    if (buildId !== PROVIDER_BUILD_ID) {
        throw new Error("Self-Review provider files changed while loading. Reload extensions in this session.");
    }
}
