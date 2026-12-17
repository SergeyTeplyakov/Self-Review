// The build replaces this marker and stamps every Node compiler output with the same identity.
export const PROVIDER_BUILD_ID = "f12d269aa3d65838a09861f94039237c5fa184f2a488a12052b253f89deaca94";
export function assertProviderBuild(buildId) {
    if (buildId !== PROVIDER_BUILD_ID) {
        throw new Error("Self-Review provider files changed while loading. Reload extensions in this session.");
    }
}
