import { assertProviderBuild as __selfReviewAssertBuild } from "../web/provider-build.mjs";
__selfReviewAssertBuild("ce3895ea7aa8674c177b8ddcf9a0dd8abd04b22ece4cf2db11a5b50c86bb693a");
import { readSessionActivity, readSessionStopped, readSessionUsage, sessionEventsFile } from "./session-usage.mjs";
export function createHostSession({ session, isBusy, log }) {
    const requireSession = () => {
        const current = session();
        if (!current)
            throw new Error("Self Review session is not ready.");
        return current;
    };
    return {
        id: () => session()?.sessionId,
        send: options => requireSession().send(options),
        log,
        isBusy,
        tasks: () => requireSession().rpc.tasks,
        subscribeUsage: handler => requireSession().on("assistant.usage", handler),
        messageTools: () => {
            const tools = requireSession().rpc.tools;
            if (!tools?.execute)
                throw new Error("This host does not support stop-aware reviewer message dispatch.");
            return tools;
        },
        withdrawQueued: async (messageId) => {
            const current = requireSession();
            const queue = current.rpc.queue;
            const item = (await queue.pendingItems()).items.find(entry => entry.messageId === messageId);
            return item ? (await queue.removeAt({ id: item.id })).removed : false;
        },
        wasKickoffConsumed: async (messageId) => (await requireSession().getEvents())
            .some(event => event.type === "user.message" && event.data.messageId === messageId),
        sessionUsage: id => readSessionUsage(sessionEventsFile(id)),
        sessionActivity: id => readSessionActivity(sessionEventsFile(id)),
        sessionStopped: id => readSessionStopped(sessionEventsFile(id)),
    };
}
