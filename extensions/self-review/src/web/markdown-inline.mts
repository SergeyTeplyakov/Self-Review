// Inline Markdown syntax, shared so the renderer and the view models read a code span, label or link the same way.

/** Tokens the renderer acts on: an escape, a code-span backtick run, a bold delimiter, or the start of a link or image. */
export const MD_RENDER_TOKENS = /\\[!-\/:-@[-`{-~]|`+|\*\*|!?\[/g;
/** A link destination with optional title, matched right after a label's closing bracket. */
export const MD_RENDER_DESTINATION = /\((?:<((?:\\[!-\/:-@[-`{-~]|[^\\<>\r\n])*)>|((?:\\[!-\/:-@[-`{-~]|[^\\<>()\s]|\((?:\\[!-\/:-@[-`{-~]|[^\\<>()\s])*\))*))(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)/y;

export function closingCodeRun(text: string, from: number, length: number): RegExpExecArray | null {
    const runs = /`+|\n/g;
    runs.lastIndex = from;
    for (let run = runs.exec(text); run && run[0] !== "\n"; run = runs.exec(text)) {
        if (run[0].length === length) return run;
    }
    return null;
}

export function closingInlineDelimiter(text: string, from: number, kind: "bold" | "label"): number {
    const delimiters = /\\[!-\/:-@[-`{-~]|`+|\*\*|[\[\]\n]/g;
    delimiters.lastIndex = from;
    let depth = 1;
    for (let match = delimiters.exec(text); match && match[0] !== "\n"; match = delimiters.exec(text)) {
        const [token] = match;
        if (token.startsWith("`")) {
            const close = closingCodeRun(text, delimiters.lastIndex, token.length);
            if (close) delimiters.lastIndex = close.index + close[0].length;
        } else if (kind === "bold" && token === "**") {
            return match.index;
        } else if (kind === "label") {
            if (token === "[") depth++;
            if (token === "]" && --depth === 0) return match.index;
        }
    }
    return -1;
}

export interface MarkdownLead {
    /** The first sentence or line, with each link reduced to its label so it fits a control that cannot hold a link. */
    title: string;
    /** The text after that sentence or line, trimmed. */
    rest: string;
    /**
     * Whether only the full text shows everything: the title reduced a link, or `rest` cannot render on its own because
     * the text opens with a code fence or its first line is too long to scan.
     */
    needsFullText: boolean;
}

/** Splits Markdown after its first sentence or line, never inside a code span, bold span, link or image. */
export function markdownLead(text: string): MarkdownLead {
    const [firstLine] = text.split("\n", 1);
    // Bound repeated delimiter scans as the renderer does: an over-long first line splits as plain text.
    if (firstLine.length > 4000) {
        const [plain] = text.split(/\r?\n|(?<=[.!?])\s+/, 1);
        return { title: plain, rest: text.slice(plain.length).trim(), needsFullText: true };
    }
    // A fence's code and closing fence render only together with its opening line.
    const fenced = /^\s*```/.test(firstLine);
    const tokens = /\\[!-\/:-@[-`{-~]|`+|\*\*|!?\[|[.!?](?=\s)|\n/g;
    let title = "";
    let offset = 0;
    let droppedLink = false;
    let boldEnd = -1;
    const lead = (end: number): MarkdownLead =>
        ({ title: (title + text.slice(offset, end)).trimEnd(), rest: text.slice(end).trim(), needsFullText: droppedLink || fenced });
    for (let match = tokens.exec(text); match; match = tokens.exec(text)) {
        const [token] = match;
        if (token.startsWith("\\")) continue;
        if (token.startsWith("`")) {
            const close = closingCodeRun(text, tokens.lastIndex, token.length);
            if (close) tokens.lastIndex = close.index + close[0].length;
        } else if (token === "**") {
            if (match.index >= boldEnd) {
                // Pair bold as the renderer does, so a sentence inside it stays with its delimiters.
                const close = closingInlineDelimiter(text, tokens.lastIndex, "bold");
                if (close > tokens.lastIndex) boldEnd = close + token.length;
            } else if (/[.!?]/.test(text.charAt(match.index - 1)) && /\s/.test(text.charAt(boldEnd))) {
                return lead(boldEnd);
            }
        } else if (token.endsWith("[")) {
            const close = closingInlineDelimiter(text, tokens.lastIndex, "label");
            MD_RENDER_DESTINATION.lastIndex = close + 1;
            if (close < 0 || !MD_RENDER_DESTINATION.exec(text)) continue;
            if (token === "[") {
                title += text.slice(offset, match.index) + text.slice(tokens.lastIndex, close);
                offset = MD_RENDER_DESTINATION.lastIndex;
                droppedLink = true;
            }
            tokens.lastIndex = MD_RENDER_DESTINATION.lastIndex;
        } else if (token === "\n") {
            return lead(match.index);
        } else if (match.index >= boldEnd) {
            return lead(tokens.lastIndex);
        }
    }
    return lead(text.length);
}
