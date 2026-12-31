import type { UsageAccount, UsageSummaryPayload, UsageSummaryResult } from '@adecore/agent-contracts';
import { ClientSinks } from '../client-sinks.ts';
import { errorText } from '../error-text.ts';
import type { AgentEvent, AgentSink } from '../events.ts';
import { accountOfRecord, aggregate } from './aggregate.ts';
import { ExchangeRates } from './exchange.ts';
import { PriceBook } from './pricing.ts';
import { ProjectResolver, type KnownProject } from './projects.ts';
import type { UsageRecord } from './record.ts';
import type { UsageRootPath } from './roots.ts';
import { UsageScanner, type ScanReport, type UsageScannerOptions } from './scanner.ts';
import { indexBySession, sumSessions, type SessionIndex, type SessionUsage, type UsageSession } from './session-usage.ts';

/* A scan this fresh answers the question the page is asking, so nothing is opened for it. */
const SCAN_TTL_MS = 60_000;

/* How long the history stays in memory after the last question: reading it again takes a moment, and it can be hundreds of megabytes. */
const RELEASE_AFTER_MS = 10 * 60_000;

interface UsageServiceOptions {
    home: string;
    /* Off, the bundled table prices everything and no rate is asked for. */
    allowPriceFetch?: boolean;
    /* The projects the host knows, so a folder can wear the name it has in the app. */
    knownProjects(): Promise<KnownProject[]>;
    /* Where the transcripts are, asked again on every scan when a function. */
    roots?: UsageRootPath[] | (() => UsageRootPath[]);
    sessionAccounts?: UsageScannerOptions['sessionAccounts'];
    /* The accounts of the machine, for the page to filter by; absent names none. */
    accounts?: () => UsageAccount[];
}

/*
 * The accounts the page can filter by: those of the machine, and after them any a record names that the
 * machine no longer has, under its id. Every CLI has a default account, installed or not, so one no
 * record names is left out; an account a person added stays, also before its first turn. So does one in
 * `asked`, the accounts the page is held to, for the name and color it shows.
 */
function filterAccounts(accounts: UsageAccount[], records: readonly UsageRecord[], asked: readonly string[]): UsageAccount[] {
    const used = new Map<string, UsageAccount['kind']>();

    for (const record of records) {
        const id = accountOfRecord(record);

        if (!used.has(id)) {
            used.set(id, record.provider);
        }
    }

    const listed = accounts.filter((account) => account.id !== account.kind || used.has(account.id) || asked.includes(account.id));
    const known = new Set(listed.map((account) => account.id));
    const gone = [...used].filter(([id]) => !known.has(id)).map(([id, kind]) => ({ id, kind, label: id }));

    return [...listed, ...gone];
}

const EMPTY_SCAN: ScanReport = { at: 0, files: 0, changedFiles: 0, durationMs: 0, roots: [] };

/*
 * What the usage page asks the host. It owns one scanner and one price table for every client:
 * the transcripts are machine-wide, so a second person looking costs a second aggregation and not a
 * second scan. The scan runs when a request finds the last one stale and, while any client has the
 * page open, once a minute, which is what `usage.changed` announces.
 */
export class UsageService {
    private readonly scanner: UsageScanner;
    private readonly prices: PriceBook;
    private readonly rates: ExchangeRates;
    private readonly knownProjects: UsageServiceOptions['knownProjects'];
    private readonly accounts: (() => UsageAccount[]) | null;
    private readonly sinks = new ClientSinks<AgentEvent>((clientId) => this.unfollow(clientId));
    private readonly followers = new Set<string>();
    private report: ScanReport = EMPTY_SCAN;
    private failed = false;
    private bySession: { from: readonly UsageRecord[]; index: SessionIndex } | null = null;
    private inFlight: Promise<void> | null = null;
    private timer: ReturnType<typeof setInterval> | null = null;
    private releaseTimer: ReturnType<typeof setTimeout> | null = null;

    constructor(options: UsageServiceOptions) {
        this.scanner = new UsageScanner(options.home, options.roots, options.sessionAccounts ? { sessionAccounts: options.sessionAccounts } : {});
        this.accounts = options.accounts ?? null;
        this.prices = new PriceBook(options.home, options.allowPriceFetch ?? true);
        this.rates = new ExchangeRates(options.home, options.allowPriceFetch ?? true);
        this.knownProjects = options.knownProjects;
    }

    subscribe(clientId: string, sink: AgentSink): () => void {
        return this.sinks.subscribe(clientId, sink);
    }

    /* The page is open here: keep the numbers moving until it closes or the socket does. */
    follow(clientId: string): void {
        this.followers.add(clientId);

        this.timer ??= setInterval(() => {
            void this.rescan();
        }, SCAN_TTL_MS);
    }

    unfollow(clientId: string): void {
        this.followers.delete(clientId);

        if (this.followers.size === 0 && this.timer !== null) {
            clearInterval(this.timer);
            this.timer = null;
            this.releaseLater();
        }
    }

    async summary(payload: UsageSummaryPayload): Promise<UsageSummaryResult> {
        await this.fresh();

        const records = this.scanner.records();
        const { buckets, models, projects, providers, slots, sessions } = await aggregate(
            records,
            payload,
            this.prices,
            new ProjectResolver(await this.knownProjects())
        );

        return {
            from: payload.from,
            to: payload.to,
            resolution: payload.resolution,
            timeZone: payload.timeZone,
            buckets,
            models,
            projects,
            providers,
            slots,
            sessions,
            scan: {
                at: this.report.at,
                files: this.report.files,
                changedFiles: this.report.changedFiles,
                durationMs: this.report.durationMs,
                running: this.inFlight !== null,
                failed: this.failed
            },
            pricing: this.prices.pricing,
            rate: this.rates.current,
            roots: this.report.roots,
            ...(this.accounts === null ? {} : { accounts: filterAccounts(this.accounts(), records, payload.accounts ?? []) })
        };
    }

    /*
     * What each of these sessions spent since it began, in the order asked for; one nothing was counted for is left out.
     * The records are laid out by session once per change of the history, so a call costs only the sessions it names.
     */
    async sessions(asked: readonly UsageSession[]): Promise<SessionUsage[]> {
        await this.fresh();
        const records = this.scanner.records();

        if (this.bySession?.from !== records) {
            this.bySession = { from: records, index: indexBySession(records, this.scanner.parents()) };
        }

        return sumSessions(asked, this.bySession.index, this.prices);
    }

    stop(): void {
        if (this.timer !== null) {
            clearInterval(this.timer);
            this.timer = null;
        }

        this.cancelRelease();
    }

    /* Every question starts here, so the time until the history is let go starts over with it. */
    private async fresh(): Promise<void> {
        this.releaseLater();

        if (!this.scanner.holds || Date.now() - this.report.at > SCAN_TTL_MS) {
            await this.rescan();
        }

        // A history that did not read back would count as no usage at all, while the caller still has its last answer.
        if (!this.scanner.holds) {
            throw new Error('The usage history could not be read');
        }
    }

    private releaseLater(): void {
        this.cancelRelease();

        this.releaseTimer = setTimeout(() => {
            this.releaseTimer = null;

            // A page that is open keeps the history until it closes, which starts the wait again.
            if (this.followers.size > 0) {
                return;
            }

            if (this.inFlight !== null) {
                this.releaseLater();

                return;
            }

            this.scanner.release();
            this.bySession = null;
        }, RELEASE_AFTER_MS);

        this.releaseTimer.unref?.();
    }

    private cancelRelease(): void {
        if (this.releaseTimer !== null) {
            clearTimeout(this.releaseTimer);
            this.releaseTimer = null;
        }
    }

    /* One pass at a time: a request that arrives while a pass runs waits for that one's answer. */
    private rescan(): Promise<void> {
        this.inFlight ??= this.runScan().finally(() => {
            this.inFlight = null;
        });

        return this.inFlight;
    }

    private async runScan(): Promise<void> {
        // A fetch never holds up the scan or the answer waiting on it; a table or rate it brings in is announced on its own.
        void Promise.all([this.prices.ensure(), this.rates.ensure()]).then((fetched) => {
            if (fetched.includes(true)) {
                this.sinks.emit({ event: 'usage.changed', payload: { scannedAt: this.report.at } });
            }
        });

        const [report] = await Promise.all([
            this.scanner.scan().catch((e: unknown) => {
                console.error('The usage scan failed:', errorText(e));

                return null;
            }),
            this.prices.load(),
            this.rates.load()
        ]);

        this.failed = report === null;

        if (report === null) {
            // The last good numbers stay on screen; only the moment of the scan is not moved on.
            return;
        }

        this.report = report;

        if (report.changedFiles > 0) {
            this.sinks.emit({ event: 'usage.changed', payload: { scannedAt: report.at } });
        }
    }
}
