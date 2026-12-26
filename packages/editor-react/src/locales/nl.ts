export default {
    language: {
        hover: {
            quickFix: 'Quick fix…',
            quickFixNone: 'Geen quick fixes',
            definition: 'Ga naar definitie',
            references_one: '{{formatted}} referentie',
            references_other: '{{formatted}} referenties',
            line: 'Regel {{line}}',
            none: 'Hier geen informatie',
            failed: 'Kon de informatie niet opzoeken: {{message}}'
        },
        inlay: {
            failed: 'Kon de hintactie niet uitvoeren: {{message}}'
        },
        edit: {
            staged_one: '{{count}} niet-opgeslagen bestand',
            staged_other: '{{count}} niet-opgeslagen bestanden',
            stagedMore: '{{names}} en nog {{count}}',
            saveAll: 'Alles opslaan',
            notSaved: 'Kon {{name}} niet opslaan'
        },
        actions: {
            show: 'Codeacties tonen',
            none: 'Hier geen codeacties',
            unavailable: 'Hier geen codeacties beschikbaar',
            organized: 'Imports zijn al georganiseerd',
            noFormatter: 'Geen formatter voor dit bestand',
            readOnly: 'Bestand is alleen-lezen',
            failed: 'Kon de actie niet toepassen: {{message}}',
            refused: 'Wijziging geweigerd',
            moreLines: 'nog {{count}} regels',
            otherFiles_one: 'en nog {{count}} bestand',
            otherFiles_other: 'en nog {{count}} bestanden',
            moves_one: 'verplaatst {{count}} bestand',
            moves_other: 'verplaatst {{count}} bestanden',
            creates_one: 'maakt {{count}} bestand aan',
            creates_other: 'maakt {{count}} bestanden aan',
            deletes_one: 'verwijdert {{count}} bestand',
            deletes_other: 'verwijdert {{count}} bestanden',
            groups: {
                quickfix: 'Quick fix',
                rewrite: 'Herschrijven',
                extract: 'Extraheren',
                inline: 'Inline',
                move: 'Verplaatsen',
                refactor: 'Refactor',
                source: 'Source',
                other: 'Overig'
            }
        },
        rename: {
            unavailable: 'Hernoemen niet beschikbaar in dit bestand',
            nothing: 'Niets om te hernoemen',
            refused: 'Nieuwe naam geweigerd',
            stale: 'De tekst veranderde voordat de hernoeming klaar was. Probeer het opnieuw.',
            failed: 'Kon niet hernoemen: {{message}}',
            occurrences_one: '{{formatted}} voorkomen',
            occurrences_other: '{{formatted}} voorkomens',
            occurrencesFiles_one: '{{formatted}} voorkomen in {{files}} bestanden',
            occurrencesFiles_other: '{{formatted}} voorkomens in {{files}} bestanden',
            rename: 'Hernoemen',
            preview: 'Voorbeeld',
            cancel: 'Annuleren',
            apply: 'Hernoemen',
            suggestions: 'Voorgestelde namen',
            useSuggestion: 'Suggestie gebruiken',
            operations: {
                create: 'Maakt aan',
                rename: 'Verplaatst',
                delete: 'Verwijdert'
            }
        },
        markup: {
            wrap: 'Omwikkelen met afkorting',
            placeholder: 'Afkorting, zoals div.card>p',
            apply: 'Omwikkelen',
            invalid: 'Geen geldige afkorting'
        },
        navigation: {
            unavailable: 'Hier niet beschikbaar',
            none: 'Niets gevonden',
            failed: 'Kon het niet opzoeken: {{message}}',
            titles: {
                definition: 'Definities',
                declaration: 'Declaraties',
                typeDefinition: 'Typedefinities',
                implementation: 'Implementaties',
                symbol: 'Overeenkomsten'
            }
        },
        panel: {
            resize: 'Paneel vergroten of verkleinen'
        },
        peek: {
            unavailable: 'Referenties niet beschikbaar in dit bestand',
            none: 'Geen referenties gevonden',
            failed: 'Kon de referenties niet opzoeken: {{message}}',
            references_one: '{{formatted}} referentie',
            references_other: '{{formatted}} referenties',
            close: 'Sluiten',
            collapse: 'Inklappen',
            expand: 'Uitklappen',
            definitions_one: '{{formatted}} definitie',
            definitions_other: '{{formatted}} definities',
            noDefinition: 'Geen definitie gevonden',
            unavailableDefinition: 'Definities niet beschikbaar in dit bestand'
        },
        callHierarchy: {
            unavailable: 'Aanroepen niet beschikbaar in dit bestand',
            none: 'Hier geen aanroepen',
            failed: 'Kon de aanroepen niet opzoeken: {{message}}',
            label: 'Aanroephiërarchie',
            direction: 'Richting',
            incoming: 'Aanroepers',
            outgoing: 'Aangeroepen',
            close: 'Sluiten',
            loading: 'Laden…',
            noIncoming: 'Geen aanroepers',
            noOutgoing: 'Roept niets aan',
            retry: 'Kon de aanroepen niet laden: {{message}}. Klik om het opnieuw te proberen',
            more_one: 'Toon nog {{formatted}} aanroep ({{hidden}} over)',
            more_other: 'Toon nog {{formatted}} aanroepen ({{hidden}} over)',
            sites_one: '{{formatted}} aanroep',
            sites_other: '{{formatted}} aanroepen',
            site: 'Aanroep {{current}} van {{total}}',
            previousSite: 'Vorige aanroep',
            nextSite: 'Volgende aanroep',
            typesUnavailable: 'Typehiërarchie niet beschikbaar in dit bestand',
            typesNone: 'Hier geen type',
            typesFailed: 'Kon de types niet opzoeken: {{message}}',
            typesLabel: 'Typehiërarchie',
            supertypes: 'Supertypes',
            subtypes: 'Subtypes',
            noSupertypes: 'Geen supertypes',
            noSubtypes: 'Geen subtypes',
            announce: {
                incoming_one: '{{count}} aanroeper van {{name}}',
                incoming_other: '{{count}} aanroepers van {{name}}',
                outgoing_one: '{{count}} aangeroepen door {{name}}',
                outgoing_other: '{{count}} aangeroepen door {{name}}',
                supertypes_one: '{{count}} supertype van {{name}}',
                supertypes_other: '{{count}} supertypes van {{name}}',
                subtypes_one: '{{count}} subtype van {{name}}',
                subtypes_other: '{{count}} subtypes van {{name}}'
            }
        },
        colors: {
            swatch: 'Kleur {{color}}',
            title: 'Kleur',
            other: 'Andere kleur kiezen…'
        },
        codeVision: {
            usagesNone: 'Niet gebruikt',
            usages_one: '{{formatted}} keer gebruikt',
            usages_other: '{{formatted}} keer gebruikt',
            newCode: 'nieuw *',
            lines_one: '{{formatted}} regel',
            lines_other: '{{formatted}} regels',
            uncommitted: 'Niet gecommit',
            latest: 'Laatste wijziging',
            showCommit: 'Commit tonen'
        },
        signature: {
            failed: 'Kon de parameters niet opzoeken: {{message}}'
        },
        symbols: {
            unavailable: 'Symbolen niet beschikbaar in dit bestand',
            failed: 'Kon de symbolen niet lezen: {{message}}',
            placeholder: 'Ga naar symbool in {{file}}',
            navigate: 'Navigeer',
            open: 'Open',
            workspace: 'Symbolen in het project',
            line: 'Ga naar regel',
            none: 'Geen symbolen gevonden',
            workspaceHint: 'Typ een symboolnaam',
            lineHint: 'Typ een regelnummer',
            goToLine: 'Ga naar regel {{line}}',
            groups: {
                namespaces: 'Namespaces',
                classes: 'Classes',
                interfaces: 'Interfaces',
                enums: 'Enums',
                functions: 'Functies',
                methods: 'Methoden',
                properties: 'Properties',
                variables: 'Variabelen',
                constants: 'Constanten',
                other: 'Overig'
            }
        },
        context: {
            refactor: 'Refactor',
            cut: 'Knippen',
            copy: 'Kopiëren',
            paste: 'Plakken',
            renameSymbol: 'Symbool hernoemen…',
            goTo: {
                menu: 'Ga naar',
                definition: 'Definitie',
                declaration: 'Declaratie',
                typeDefinition: 'Typedefinitie',
                implementation: 'Implementatie'
            }
        },
        snippet: {
            choices: 'Snippetkeuze'
        },
        completion: {
            tooLarge: 'Te groot om in te voegen',
            insert: 'Invoegen',
            replace: 'Vervangen',
            details: 'Details',
            none: 'Geen suggesties',
            requestFailed: 'Kon de suggesties niet opzoeken: {{message}}',
            transformBusy: 'Het snippet is nog niet klaar. Probeer het opnieuw.',
            transformFailed: 'Kon het snippet niet invullen',
            failed: 'Kon de suggestie niet invoegen: {{message}}'
        },
        history: {
            recent: 'Recente plekken'
        },
        pasteHistory: {
            title: 'Kies wat je plakt',
            empty: 'Nog niets gekopieerd'
        },
        templates: {
            none: 'Geen sjablonen gedefinieerd in deze context',
            selectToSave: 'Selecteer de tekst die je als live sjabloon wilt opslaan'
        },
        postfix: {
            expressions: 'Expressies'
        },
        surround: {
            title: 'Omring met',
            selectTemplate: 'Kies een sjabloon',
            liveTemplates: 'Live sjablonen',
            configure: 'Live sjablonen instellen…',
            comments: '{{construct}}-commentaar',
            none: 'Omring met heeft hier geen opties',
            noTemplates: 'Geen omringende sjablonen gedefinieerd in deze context',
            unwrap: {
                title: 'Kies het statement om uit te pakken of te verwijderen',
                if: "'if...' uitpakken",
                else: "'else...' uitpakken",
                removeElse: "'else...' verwijderen",
                for: "'for...' uitpakken",
                while: "'while...' uitpakken",
                do: "'do...' uitpakken",
                try: "'try...' uitpakken",
                removeCatch: "'catch...' verwijderen",
                removeFinally: "'finally...' verwijderen",
                braces: 'Accolades uitpakken',
                tag: 'Omringende tag verwijderen: {{name}}'
            }
        },
        announce: {
            problem: '{{severity}}: {{message}}',
            severity: {
                error: 'Fout',
                warning: 'Waarschuwing',
                info: 'Informatie',
                hint: 'Hint'
            },
            field: 'Veld {{current}} van {{total}}',
            fieldChoices_one: 'Veld {{current}} van {{total}}, {{count}} keuze',
            fieldChoices_other: 'Veld {{current}} van {{total}}, {{count}} keuzes'
        },
        fold: {
            fold: 'Regels {{start}} tot {{end}} invouwen',
            unfold: 'Regels {{start}} tot {{end}} uitvouwen'
        },
        docs: {
            label: 'Weergegeven documentatie',
            labelNamed: 'Weergegeven documentatie: {{- summary}}',
            render: 'Toon weergegeven documentatie',
            showSource: 'Toon bron van documentatie',
            tags: {
                deprecated: 'Verouderd',
                template: 'Typeparameters',
                param: 'Parameters',
                property: 'Eigenschappen',
                type: 'Type',
                var: 'Variabele',
                return: 'Geeft terug',
                yield: 'Levert op',
                throws: 'Gooit',
                see: 'Zie ook',
                example: 'Voorbeeld',
                since: 'Sinds',
                version: 'Versie',
                author: 'Auteur'
            }
        }
    },
    commands: {
        goToDefinition: 'Ga naar definitie',
        goToTypeDefinition: 'Ga naar typedefinitie',
        goToImplementation: 'Ga naar implementatie',
        callHierarchy: 'Aanroephiërarchie',
        typeHierarchy: 'Typehiërarchie',
        peekReferences: 'Bekijk referenties',
        renameSymbol: 'Symbool hernoemen',
        codeActions: 'Codeacties',
        formatDocument: 'Document formatteren',
        formatSelection: 'Selectie formatteren'
    },
    find: {
        label: 'Zoeken',
        count: '{{current}} / {{total}}',
        countLimited: '{{current}} / {{total}}+',
        none: 'Geen resultaten',
        invalid: 'Ongeldige reguliere expressie',
        caseSensitive: 'Hoofdlettergevoelig',
        wholeWord: 'Heel woord',
        regex: 'Reguliere expressie gebruiken',
        inSelection: 'In selectie',
        noSelection: 'Geen selectie',
        selectAll: 'Alle treffers selecteren',
        previous: 'Vorige treffer',
        next: 'Volgende treffer',
        close: 'Sluiten',
        replace: {
            label: 'Vervangen door',
            one: 'Vervangen',
            all: 'Alles',
            allLabel: 'Alles vervangen',
            preserveCase: 'Hoofdletters behouden',
            toggle: 'Vervangen tonen',
            hide: 'Vervangen verbergen',
            failed: {
                limit: 'Te veel om ineens te vervangen (meer dan {{edits}} treffers of {{characters}} tekens)',
                timeout: 'Vervangen duurde te lang. Er is niets gewijzigd',
                unavailable: 'Vervangen is nu niet beschikbaar',
                error: 'Kon niet vervangen. Er is niets gewijzigd'
            }
        },
        countMore: '{{total}}+ treffers',
        searching: 'Zoeken…',
        large: 'Dit document is groot. Druk op Enter om te zoeken',
        replaced: '{{count}} treffers vervangen',
        failed: {
            timeout: 'Zoeken duurde te lang. Druk op Enter om het opnieuw te proberen',
            unavailable: 'Zoeken met regex is niet beschikbaar',
            invalid: 'Ongeldige reguliere expressie',
            error: 'Kon de zoekopdracht niet voltooien'
        }
    },
    diff: {
        hidden: 'Toon {{count}} verborgen regels',
        contextLimit: 'Limiet voor context bereikt',
        oldSide: 'Voor de wijziging',
        newSide: 'Na de wijziging',
        noNewline: 'Geen afsluitende nieuwe regel',
        added: 'Toegevoegd, nieuwe regel {{number}}',
        removed: 'Verwijderd, oude regel {{number}}',
        unchanged: 'Oude regel {{old}}, nieuwe regel {{new}}',
        addedLine: 'Toegevoegde regel',
        removedLine: 'Verwijderde regel'
    }
};
