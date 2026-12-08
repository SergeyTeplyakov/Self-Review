export type FileStats = {
    status: "modified" | "added" | "deleted" | "renamed";
    additions: number;
    deletions: number;
    binary: boolean;
    note?: string | null;
};

export function fileStatLabel(file: FileStats): string | null {
    if (file.additions || file.deletions) return null;
    if (file.binary) return file.note ?? "binary";
    if (file.status === "added" || file.status === "deleted") return "empty file";
    return "no text changes";
}
