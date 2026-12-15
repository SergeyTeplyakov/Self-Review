import { assertProviderBuild as __selfReviewAssertBuild } from "./provider-build.mjs";
__selfReviewAssertBuild("ca570a8ddb15f85664a2b40c22f4509c730792f0f9d01f172789d3fb28c50529");
export const REVIEW_COMMANDS = [
    { name: "explain", description: "Explain the selected review context without editing it." },
    { name: "learn", description: "Turn settled feedback into a reusable guideline." },
];
export function parseReviewCommand(body) {
    const text = body.trim();
    const command = REVIEW_COMMANDS.find(({ name }) => text === `/${name}` || new RegExp(`^/${name}\\s`).test(text));
    return command ? { name: command.name, argument: text.slice(command.name.length + 1).trim() } : null;
}
export function reviewCommandSuggestions(draft) {
    const prefix = draft.trimStart();
    return /^\/[a-z]*$/.test(prefix) ? REVIEW_COMMANDS.filter(({ name }) => name.startsWith(prefix.slice(1))) : [];
}
