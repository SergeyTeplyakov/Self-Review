export type FileStats = {
    status: "modified" | "added" | "deleted" | "renamed";
    additions: number;
    deletions: number;
    binary: boolean;
    note?: string | null;
};

export function fileStatView(file: FileStats) {
    const hasLines = file.additions !== 0 || file.deletions !== 0;
    if (file.binary) return { label: file.note ?? "binary", hasLines };
    if (hasLines) return { label: "", hasLines };
    return { label: file.status === "added" || file.status === "deleted" ? "empty file" : "no text changes", hasLines };
}
