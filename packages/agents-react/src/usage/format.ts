import type { UsageProvider, UsageRate } from '@adecore/agent-contracts';
import { formatDay, formatHour, formatMoney, formatNumber, formatTokens, formatWeekdayDay } from '@adecore/ui/format';
import type { UsageCurrency, UsageMetric } from '../state/usage';

/* The currency amounts are written in, and what a dollar is in it. */
function shownMoney(currency: UsageCurrency, rate: UsageRate | null): { factor: number; code: string } {
    return currency !== 'USD' && rate !== null && rate.currency === currency ? { factor: rate.rate, code: currency } : { factor: 1, code: 'USD' };
}

/*
 * What a call cost, in the currency the page is set to. Prices are in dollars, so anything else is
 * that amount at the day's reference rate; without a rate the page stays in dollars rather than
 * showing a euro sign in front of a dollar amount.
 */
export function moneyFormat(currency: UsageCurrency, rate: UsageRate | null): (usd: number) => string {
    const { factor, code } = shownMoney(currency, rate);

    return (usd) => {
        const value = usd * factor;

        // Under a cent the two decimals of a currency read as zero, which is the one thing it is not.
        return formatMoney(value, code, value !== 0 && Math.abs(value) < 0.01 ? 4 : undefined);
    };
}

/* How the values of one metric are written, in a row and along an axis. */
export interface MetricFormat {
    full(value: number): string;
    /* What a value is multiplied by before it goes on an axis, so the ticks are round in the currency on screen. */
    scale: number;
    /* A value that is already on the scale of the axis, with decimals only where `step` needs them. */
    tick(scaled: number, step: number): string;
    /* Whether the metric counts whole things. */
    whole: boolean;
}

export function metricFormat(metric: UsageMetric, currency: UsageCurrency, rate: UsageRate | null): MetricFormat {
    if (metric === 'tokens' || metric === 'output') {
        return { full: formatTokens, scale: 1, tick: formatTokens, whole: true };
    }

    if (metric === 'sessions') {
        return { full: formatNumber, scale: 1, tick: formatNumber, whole: true };
    }

    const { factor, code } = shownMoney(currency, rate);

    return {
        full: moneyFormat(currency, rate),
        scale: factor,
        tick: (scaled, step) => formatMoney(scaled, code, step >= 1 ? 0 : Math.max(2, Math.ceil(-Math.log10(step)))),
        whole: false
    };
}

export const PROVIDER_LABELS: Record<UsageProvider, string> = {
    claude: 'Claude Code',
    codex: 'Codex',
    nanogpt: 'NanoGPT',
    grok: 'Grok',
    copilot: 'GitHub Copilot',
    'anthropic-claude-api': 'Claude API',
    antigravity: 'Antigravity'
};

export const PROVIDER_COLORS: Record<UsageProvider, string> = {
    claude: 'var(--chart-claude)',
    codex: 'var(--chart-codex)',
    nanogpt: 'var(--chart-nanogpt)',
    grok: 'var(--chart-grok)',
    copilot: 'var(--chart-copilot)',
    'anthropic-claude-api': 'var(--chart-claude-api)',
    antigravity: 'var(--chart-antigravity)'
};

/*
 * A slot is `2026-09-10` or `2026-09-10T14`, already in the viewer's own zone, so it is read as plain
 * wall clock and never handed to a parser that would shift it back.
 */
function dateOfSlot(slot: string): Date {
    return new Date(Number(slot.slice(0, 4)), Number(slot.slice(5, 7)) - 1, Number(slot.slice(8, 10)));
}

function hourOfSlot(slot: string): number | null {
    return slot.length > 10 ? Number(slot.slice(11, 13)) : null;
}

function atHour(slot: string, hour: number): Date {
    const day = dateOfSlot(slot);
    day.setHours(hour);

    return day;
}

export function slotLabel(slot: string): string {
    const hour = hourOfSlot(slot);

    return hour === null ? formatWeekdayDay(dateOfSlot(slot)) : formatHour(atHour(slot, hour));
}

export function slotAxisLabel(slot: string): string {
    const hour = hourOfSlot(slot);

    return hour === null ? formatDay(dateOfSlot(slot)) : formatHour(atHour(slot, hour));
}

/* The bank's day of a rate (`YYYY-MM-DD`), read in UTC so no zone moves it to the day before. */
export function formatRateDate(date: string): string {
    const at = Date.parse(`${date}T00:00:00Z`);

    return Number.isNaN(at) ? date : formatDay(at, 'UTC');
}

/* A path as a person writes it, with the home folder of macOS, Linux or Windows as `~`. The host may be another machine, so its own home is not known here. */
export function homePath(path: string): string {
    return path.replace(/^(?:\/Users\/[^/]+|\/home\/[^/]+|[A-Za-z]:\\Users\\[^\\]+)(?=[\\/]|$)/, '~');
}
