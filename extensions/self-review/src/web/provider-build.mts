// The build replaces this marker and stamps every Node compiler output with the same identity.
export const PROVIDER_BUILD_ID: string = "__SELF_REVIEW_PROVIDER_BUILD__";

export function assertProviderBuild(buildId: string): void {
    if (buildId !== PROVIDER_BUILD_ID) {
        throw new Error("Self-Review provider files changed while loading. Reload extensions in this session.");
    }
}
