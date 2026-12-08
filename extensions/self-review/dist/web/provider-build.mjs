// The build replaces this marker and stamps every Node compiler output with the same identity.
export const PROVIDER_BUILD_ID = "ce3895ea7aa8674c177b8ddcf9a0dd8abd04b22ece4cf2db11a5b50c86bb693a";
export function assertProviderBuild(buildId) {
    if (buildId !== PROVIDER_BUILD_ID) {
        throw new Error("Self-Review provider files changed while loading. Reload extensions in this session.");
    }
}
