export default {
    limits: {
        notRead: 'Nog geen planlimieten gelezen. Kies Limieten opnieuw lezen.',
        refresh: 'Limieten opnieuw lezen',
        reading: 'Limieten lezen',
        refreshHint: 'Leest de limieten opnieuw voor elk account dat ze heeft.',
        refreshFailed: 'Kon de limieten niet lezen. Probeer het opnieuw.',
        offline: 'Maak verbinding met deze machine om limieten te lezen.',
        lastKnown: 'Laatst bekende cijfers',
        lastKnownWhen: 'Laatst bekende cijfers, {{when}}.',
        title: 'Limieten',
        explain: 'De markering toont waar het verbruik bij een gelijkmatig tempo zou staan. Voorbij de markering verbruik je sneller dan het weer vrijkomt.',
        loading: 'Limieten laden…',
        failed: 'Kon de limieten van deze machine niet lezen.',
        near: '{{name}} zit op <level>{{percent}}</level>',
        nearUntil: '{{name}} zit op <level>{{percent}}</level> tot {{at}}',
        used: '{{percent}}% gebruikt',
        bar: '{{window}}, {{percent}}% gebruikt',
        windowPassed: '{{percent}}% van het venster voorbij',
        faster: 'Sneller verbruikt dan het weer vrijkomt.',
        slower: 'Langzamer verbruikt dan het weer vrijkomt.',
        pace: {
            ahead: '{{percent}}% gebruikt, voor op een gelijkmatig tempo van {{pace}}%',
            behind: '{{percent}}% gebruikt, achter op een gelijkmatig tempo van {{pace}}%',
            even: '{{percent}}% gebruikt, op een gelijkmatig tempo'
        },
        even: 'Even snel verbruikt als het vrijkomt.',
        resets: 'Reset {{at}}',
        resetsIn: 'Reset over {{time}}',
        none: 'Nog geen limieten gemeld.',
        notInstalled: 'Niet geïnstalleerd op deze machine.',
        noSubscription: 'API-sleutel, geen planlimieten.',
        unreachable: 'Kon de limieten niet ophalen.',
        filter: 'Getoonde accounts',
        signedOut: 'Niet ingelogd',
        signedOutDetail: 'Niet ingelogd. Log in om limieten te zien.',
        logIn: 'Inloggen',
        checked: {
            unknown: 'Bijwerktijd onbekend',
            updated: 'Laatst bijgewerkt · {{when}}',
            old: 'Mogelijk verouderd',
            fromTurn: 'Uit een turn · {{when}}'
        }
    },
    settings: {
        currency: {
            label: 'Valuta',
            dollars: 'Prijzen zoals gepubliceerd, in dollars.',
            noRate: 'Nog geen wisselkoers. Bedragen in dollars.',
            converted: 'Omgerekend met de ECB-koers van {{date}}.',
            options: {
                USD: 'Dollars',
                EUR: "Euro's"
            }
        },
        page: {
            label: 'Verbruikspagina',
            description: 'Kosten, tokens en planlimieten, per account.',
            open: 'Verbruik openen'
        }
    },
    section: {
        label: 'Verbruik',
        description: 'Valuta van de verbruikspagina.'
    },
    dialog: {
        title: 'Verbruik',
        description: 'Kosten, tokens en planlimieten',
        close: 'Verbruik sluiten',
        rescan: 'Opnieuw scannen',
        period: 'Periode',
        metric: 'Eenheid',
        failed: 'Kon het verbruik niet tonen',
        periods: {
            today: 'Vandaag',
            '7d': '7 dagen',
            '30d': '30 dagen',
            '90d': '90 dagen'
        },
        metrics: {
            cost: 'Kosten',
            tokens: 'Tokens',
            sessions: 'Sessies',
            output: 'Output',
            savings: 'Bespaard met cache'
        },
        accounts: {
            label: 'Account',
            all: 'Alle accounts'
        }
    },
    empty: {
        noTranscripts: 'Nog geen chats van Claude of Codex gevonden op deze machine.',
        noUsage: 'Nog geen verbruik.',
        period: 'Geen activiteit in deze periode.',
        failed: 'Kon het verbruik niet lezen. Scan opnieuw.'
    },
    agents: {
        none: 'Geen agent-CLI geïnstalleerd.',
        installed: 'Geïnstalleerd: {{list}}.',
        settings: 'Agent-instellingen'
    },
    provenance: {
        failed: 'Kon het laatste verbruik niet lezen. Dit zijn de vorige resultaten.',
        scanned_one: 'Gescand om {{time}}, {{files}} bestand',
        scanned_other: 'Gescand om {{time}}, {{files}} bestanden',
        bundledPrices: 'Ingebouwde API-prijzen',
        fetchedPrices: 'API-prijzen van {{date}}',
        rate: '{{currency}} tegen de ECB-koers van {{date}}'
    },
    figures: {
        more: '{{percent}} meer dan de {{days}} dagen ervoor',
        less: '{{percent}} minder dan de {{days}} dagen ervoor',
        equal: 'Gelijk aan de {{days}} dagen ervoor',
        notPerDay: 'Deze machine geeft geen sessies per dag door.'
    },
    chart: {
        split: 'Grafiek verdelen op',
        days: 'Verbruik per dag',
        hours: 'Verbruik per uur',
        average: '{{value}} per dag',
        other: 'Overig ({{value}})'
    },
    tabs: {
        label: 'Uitsplitsing',
        projects: 'Projecten',
        models: 'Modellen',
        providers: 'Providers',
        limits: 'Limieten',
        spent_one: '{{value}} account bijna op de limiet',
        spent_other: '{{value}} accounts bijna op de limiet'
    },
    rows: {
        other: 'Overig',
        sessions_one: '{{value}} sessie',
        sessions_other: '{{value}} sessies',
        accounts_one: '{{value}} account',
        accounts_other: '{{value}} accounts',
        pricedAs: 'Geprijsd als {{model}}',
        noPrice: 'Geen prijs bekend',
        actions: 'Acties voor {{name}}',
        showInChart: 'In grafiek tonen',
        showAllInChart: 'Alles in grafiek tonen'
    }
};
