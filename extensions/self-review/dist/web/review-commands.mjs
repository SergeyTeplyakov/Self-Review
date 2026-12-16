import { assertProviderBuild as __selfReviewAssertBuild } from "./provider-build.mjs";
__selfReviewAssertBuild("068171cab93a6b0b53456150cc3ad9c7e6daef50c3fc7b504150c1d58ef847fe");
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
