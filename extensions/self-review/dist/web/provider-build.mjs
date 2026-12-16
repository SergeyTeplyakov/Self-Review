// The build replaces this marker and stamps every Node compiler output with the same identity.
export const PROVIDER_BUILD_ID = "8ee057ef3af99f45a4435a1c6268141d6c9a03edc097128731ab1199ff422252";
export function assertProviderBuild(buildId) {
    if (buildId !== PROVIDER_BUILD_ID) {
        throw new Error("Self-Review provider files changed while loading. Reload extensions in this session.");
    }
}
