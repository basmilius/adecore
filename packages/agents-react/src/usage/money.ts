import { useUsage, type UsageMetric } from '../state/usage';
import { metricFormat, moneyFormat, type MetricFormat } from './format';

/* The formatter every amount on the page goes through: the chosen currency, at the rate the summary on screen carries. */
export function useMoney(): (usd: number) => string {
    const currency = useUsage((s) => s.currency);
    const rate = useUsage((s) => s.summary?.rate ?? null);

    return moneyFormat(currency, rate);
}

/* The formatter of whichever metric is picked, at the same currency and rate. */
export function useMetricFormat(metric: UsageMetric): MetricFormat {
    const currency = useUsage((s) => s.currency);
    const rate = useUsage((s) => s.summary?.rate ?? null);

    return metricFormat(metric, currency, rate);
}
