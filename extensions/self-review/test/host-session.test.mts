import assert from "node:assert/strict";
import { test } from "node:test";
import { CopilotSession } from "@github/copilot-sdk";
import { createHostSession } from "./modules.mjs";

test("withdrawQueued removes the matching queue record by its record ID", async () => {
    const session = new CopilotSession();
    const queue = session.rpc.queue;
    queue.pendingItems = async () => ({
        items: [
            { id: "record-1", messageId: "message-1", kind: "message", displayText: "Other", agentMode: "interactive" },
            { id: "record-2", messageId: "message-2", kind: "message", displayText: "Kickoff", agentMode: "interactive" },
        ],
        steeringMessages: [],
    });
    const removals: string[] = [];
    queue.removeAt = async ({ id }) => { removals.push(id); return { removed: true }; };
    const host = createHostSession({ session: () => session, isBusy: () => false, log: () => {} });
    assert.ok(host.withdrawQueued);
    assert.equal(await host.withdrawQueued("message-2"), true);
    assert.equal(await host.withdrawQueued("missing-message"), false);
    assert.deepEqual(removals, ["record-2"]);
});
