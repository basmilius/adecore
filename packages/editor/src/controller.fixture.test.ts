// The fallback face is 7.8px wide, with 20px lines and a 64px gutter.
const GUTTER = 64;

function column(n: number): number {
    return GUTTER + Math.round(n * 7.8);
}

function row(n: number): number {
    return n * 20 + 5;
}

export { GUTTER, column, row };
