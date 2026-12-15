import { assertProviderBuild as __selfReviewAssertBuild } from "./provider-build.mjs";
__selfReviewAssertBuild("8f6c9d17743c48770bd110261b12e9e3dd299f9dc045a8e169a9219090fa5551");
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
