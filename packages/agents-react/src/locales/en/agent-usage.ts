export default {
    limits: {
        notRead: 'No plan limits read yet. Choose Read limits again.',
        refresh: 'Read limits again',
        reading: 'Reading limits',
        refreshHint: 'Reads the limits again for every account that has them.',
        refreshFailed: 'Could not read limits. Try again.',
        offline: 'Connect to this machine to read limits.',
        lastKnown: 'Last known numbers',
        lastKnownWhen: 'Last known numbers, {{when}}.',
        title: 'Limits',
        explain: 'The mark shows where usage would be at an even pace. Past the mark, you use it up faster than it resets.',
        loading: 'Loading limits…',
        failed: 'Could not read the limits of this machine.',
        near: '{{name}} is at <level>{{percent}}</level>',
        nearUntil: '{{name}} is at <level>{{percent}}</level> until {{at}}',
        used: '{{percent}}% used',
        bar: '{{window}}, {{percent}}% used',
        windowPassed: '{{percent}}% of the window passed',
        faster: 'Using it faster than it resets.',
        slower: 'Using it slower than it resets.',
        pace: {
            ahead: '{{percent}}% used, ahead of an even pace of {{pace}}%',
            behind: '{{percent}}% used, behind an even pace of {{pace}}%',
            even: '{{percent}}% used, on an even pace'
        },
        even: 'Using it as fast as it resets.',
        resets: 'Resets {{at}}',
        resetsIn: 'Resets in {{time}}',
        none: 'No limits reported yet.',
        notInstalled: 'Not installed on this machine.',
        noSubscription: 'API key, no plan limits.',
        unreachable: 'Could not check the limits.',
        filter: 'Accounts shown',
        signedOut: 'Not logged in',
        signedOutDetail: 'Not logged in. Log in to see limits.',
        logIn: 'Log in',
        checked: {
            unknown: 'Update time unknown',
            updated: 'Last updated · {{when}}',
            old: 'May be out of date',
            fromTurn: 'From a turn · {{when}}'
        }
    },
    settings: {
        currency: {
            label: 'Currency',
            dollars: 'Prices as published, in dollars.',
            noRate: 'No exchange rate yet. Showing dollars.',
            converted: 'Converted at the ECB rate of {{date}}.',
            options: {
                USD: 'Dollars',
                EUR: 'Euros'
            }
        },
        page: {
            label: 'Usage page',
            description: 'Cost, tokens and plan limits, per account.',
            open: 'Open usage'
        }
    },
    section: {
        label: 'Usage',
        description: 'Currency of the usage page.'
    },
    dialog: {
        title: 'Usage',
        description: 'Cost, tokens and plan limits',
        close: 'Close usage',
        rescan: 'Scan again',
        period: 'Period',
        metric: 'Metric',
        failed: 'Could not show usage',
        periods: {
            today: 'Today',
            '7d': '7 days',
            '30d': '30 days',
            '90d': '90 days'
        },
        metrics: {
            cost: 'Cost',
            tokens: 'Tokens',
            sessions: 'Sessions',
            output: 'Output',
            savings: 'Cache savings'
        },
        accounts: {
            label: 'Account',
            all: 'All accounts'
        }
    },
    empty: {
        noTranscripts: 'No Claude or Codex chats found on this machine yet.',
        noUsage: 'No usage yet.',
        period: 'No activity in this window.',
        failed: 'Could not read usage. Scan again.'
    },
    agents: {
        none: 'No agent CLI installed.',
        installed: 'Installed: {{list}}.',
        settings: 'Agent settings'
    },
    provenance: {
        failed: 'Could not read the latest usage. Showing the last results.',
        scanned_one: 'Scanned {{time}}, {{files}} file',
        scanned_other: 'Scanned {{time}}, {{files}} files',
        bundledPrices: 'Built-in API prices',
        fetchedPrices: 'API prices of {{date}}',
        rate: '{{currency}} at the ECB rate of {{date}}'
    },
    figures: {
        more: '{{percent}} more than the {{days}} days before',
        less: '{{percent}} less than the {{days}} days before',
        equal: 'The same as the {{days}} days before',
        notPerDay: 'This machine does not report sessions per day.'
    },
    chart: {
        split: 'Split the chart by',
        days: 'Usage per day',
        hours: 'Usage per hour',
        average: '{{value}} a day',
        other: 'Other ({{value}})'
    },
    tabs: {
        label: 'Breakdown',
        projects: 'Projects',
        models: 'Models',
        providers: 'Providers',
        limits: 'Limits',
        spent_one: '{{value}} account near its limit',
        spent_other: '{{value}} accounts near their limit'
    },
    rows: {
        other: 'Other',
        sessions_one: '{{value}} session',
        sessions_other: '{{value}} sessions',
        accounts_one: '{{value}} account',
        accounts_other: '{{value}} accounts',
        pricedAs: 'Priced as {{model}}',
        noPrice: 'No known price',
        actions: 'Actions for {{name}}',
        showInChart: 'Show in chart',
        showAllInChart: 'Show all in chart'
    }
};
