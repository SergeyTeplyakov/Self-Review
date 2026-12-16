// The build replaces this marker and stamps every Node compiler output with the same identity.
export const PROVIDER_BUILD_ID = "068171cab93a6b0b53456150cc3ad9c7e6daef50c3fc7b504150c1d58ef847fe";
export function assertProviderBuild(buildId) {
    if (buildId !== PROVIDER_BUILD_ID) {
        throw new Error("Self-Review provider files changed while loading. Reload extensions in this session.");
    }
}
