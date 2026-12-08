export function fileStatLabel(file) {
    if (file.additions || file.deletions)
        return null;
    if (file.binary)
        return file.note ?? "binary";
    if (file.status === "added" || file.status === "deleted")
        return "empty file";
    return "no text changes";
}
