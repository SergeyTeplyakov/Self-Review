import type { DiffSide } from "../../types/review.js";

export type ImageEntry =
    | { status: "loading" }
    | { status: "failed"; reason: string; interrupted?: boolean }
    | { status: "ready"; url: string; width: number; height: number; size: number };

export const IMAGE_SIDE_LABELS = { old: "Before", new: "After" };

export function imageFailureView(sides: readonly DiffSide[], entryOf: (side: DiffSide) => ImageEntry | undefined) {
    const failures = sides.flatMap(side => {
        const entry = entryOf(side);
        return entry?.status === "failed" ? [{ side, reason: entry.reason }] : [];
    });
    if (!failures.length) return null;
    const reason = failures.every(f => f.reason === failures[0].reason)
        ? failures[0].reason
        : failures.map(f => `${IMAGE_SIDE_LABELS[f.side]}: ${f.reason}`).join(" ");
    return `Preview unavailable: ${reason}`;
}
