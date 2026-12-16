export const IMAGE_SIDE_LABELS = { old: "Before", new: "After" };
export function imageFailureView(sides, entryOf) {
    const failures = sides.flatMap(side => {
        const entry = entryOf(side);
        return entry?.status === "failed" ? [{ side, reason: entry.reason }] : [];
    });
    if (!failures.length)
        return null;
    const reason = failures.every(f => f.reason === failures[0].reason)
        ? failures[0].reason
        : failures.map(f => `${IMAGE_SIDE_LABELS[f.side]}: ${f.reason}`).join(" ");
    return `Preview unavailable: ${reason}`;
}
