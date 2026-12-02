import { isRecord, REVIEW_FOCUSES, SUGGESTED_REVIEWERS, TRIAGE_MODES } from "../web/contracts.mjs";
import type { CanvasAction, CanvasJsonSchema } from "@github/copilot-sdk/extension";
import type { SettingsService } from "./settings.mjs";

export const agentReviewSettingsSchema: CanvasJsonSchema = {
    type: "object",
    properties: {
        models: { type: "array", minItems: 2, maxItems: 4, uniqueItems: true, items: { type: "string", minLength: 1, maxLength: 120 } },
        focus: { type: "string", enum: REVIEW_FOCUSES },
        intent: { type: "string", maxLength: 4000 },
        triageMode: { type: "string", enum: [...TRIAGE_MODES], description: "auto: approve all eligible recommended fixes; required: only final Critical or Required merge priorities; ask: discuss but approve none automatically; off: no triage or fixes." },
        transport: { type: "string", enum: ["sessions", "background"], description: "sessions (default): a root sub-session runs one reviewer sub-session per model and a consensus sub-session. background: this conversation's background agents." },
        keepSessions: { type: "boolean", description: "Keep finished review sub-sessions for inspection (default true)." },
        skipDialog: { type: "boolean", description: "An explicit Run click uses these defaults without reopening configuration. Does not auto-start reviews." },
    },
    required: ["models", "focus", "skipDialog"],
    additionalProperties: false,
};

export function settingsActions({
    settings,
    changed,
    guard,
}: {
    settings: SettingsService;
    changed: () => void;
    guard: (handler: CanvasAction["handler"]) => CanvasAction["handler"];
}): CanvasAction[] {
    return [
        {
            name: "get_agent_review_settings",
            description: `Read this user's agent review defaults across repositories. Null means not configured; the canvas then prefills the built-in suggestions ${SUGGESTED_REVIEWERS.join(", ")}, which are not saved choices or consent. Reading settings does not start a review.`,
            handler: guard(() => settings.getAgentReview()),
        },
        {
            name: "set_agent_review_settings",
            description: "Save user-selected review defaults across repositories, or clear them with defaults:null. Only on the user's explicit configuration request. Save only models the user chose.",
            inputSchema: {
                type: "object",
                properties: { defaults: { anyOf: [agentReviewSettingsSchema, { type: "null" }] } },
                required: ["defaults"],
                additionalProperties: false,
            },
            handler: guard(async (ctx) => {
                const defaults = isRecord(ctx.input) ? ctx.input.defaults : undefined;
                const saved = await settings.updateAgentReview(defaults);
                changed();
                return saved;
            }),
        },
    ];
}
