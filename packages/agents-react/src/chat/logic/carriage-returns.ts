/*
 * What a terminal would leave of each line after its carriage returns: the text after the last one, so a progress bar
 * that redraws itself reads as one line. A carriage return just before a line break belongs to that break.
 */
export function settleCarriageReturns(text: string): string {
    if (!text.includes('\r')) {
        return text;
    }

    return text
        .split('\n')
        .map((line) => {
            const bare = line.endsWith('\r') ? line.slice(0, -1) : line;

            return bare.slice(bare.lastIndexOf('\r') + 1);
        })
        .join('\n');
}
