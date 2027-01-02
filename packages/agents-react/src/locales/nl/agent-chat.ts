export default {
    transport: {
        notConnected: 'De agents zijn niet bereikbaar',
        closedBeforeAnswer: 'De verbinding met de agents sloot voordat ze antwoordden',
        badReply: 'Kon het antwoord van de machine niet lezen',
        notSent: 'Kon de agents niet bereiken. Probeer het opnieuw.'
    },
    attachments: {
        rejected: {
            empty: 'Leeg bestand',
            tooLarge: 'Groter dan {{size}}',
            tooMany_one: 'Hoogstens {{count}} bestand per bericht',
            tooMany_other: 'Hoogstens {{count}} bestanden per bericht',
            tooHeavy: 'Hoogstens {{size}} in totaal per bericht'
        },
        unreadable: 'Kon {{name}} niet lezen',
        unreadableThumbnail: 'Kon de miniatuur niet lezen',
        named_one: 'Eén keer genoemd in de tekst',
        named_other: '{{count}} keer genoemd in de tekst',
        unnamed: 'Niet genoemd in de tekst',
        times: '{{times}}×',
        mention: 'Noem in de zin',
        undo: 'Ongedaan maken',
        draftGone_one: 'Een bestand is niet toegevoegd, omdat het invoerveld nu een ander bericht bevat',
        draftGone_other: '{{count}} bestanden zijn niet toegevoegd, omdat het invoerveld nu een ander bericht bevat',
        file: {
            label: 'Bestand {{n}}',
            titled: 'Bestand {{n}}, {{name}}',
            mentionOf: 'Noem bestand {{n}}, {{name}}, in de zin',
            removeOf: 'Bestand {{n}}, {{name}}, verwijderen',
            open: 'Bestand {{n}} openen',
            removed: 'Bestand {{n}} weggehaald',
            removedMany: '{{count}} bestanden weggehaald',
            removedNamed_one: 'Bestand {{n}} en de plek in de tekst weggehaald',
            removedNamed_other: 'Bestand {{n}} en de {{count}} plekken in de tekst weggehaald',
            stillNamed_one: 'Bestand {{n}} staat nog één keer in de tekst',
            stillNamed_other: 'Bestand {{n}} staat nog {{count}} keer in de tekst',
            placeGone_one: 'Het bestand is niet toegevoegd: de plek in de tekst is weg',
            placeGone_other: '{{count}} bestanden zijn niet toegevoegd: de plek in de tekst is weg'
        },
        image: {
            label: 'Afbeelding {{n}}',
            titled: 'Afbeelding {{n}}, {{name}}',
            mentionOf: 'Noem afbeelding {{n}}, {{name}}, in de zin',
            removeOf: 'Afbeelding {{n}}, {{name}}, verwijderen',
            open: 'Afbeelding {{n}} openen',
            removed: 'Afbeelding {{n}} weggehaald',
            removedMany: '{{count}} afbeeldingen weggehaald',
            removedNamed_one: 'Afbeelding {{n}} en de plek in de tekst weggehaald',
            removedNamed_other: 'Afbeelding {{n}} en de {{count}} plekken in de tekst weggehaald',
            stillNamed_one: 'Afbeelding {{n}} staat nog één keer in de tekst',
            stillNamed_other: 'Afbeelding {{n}} staat nog {{count}} keer in de tekst',
            placeGone_one: 'De afbeelding is niet toegevoegd: de plek in de tekst is weg',
            placeGone_other: '{{count}} afbeeldingen zijn niet toegevoegd: de plek in de tekst is weg'
        }
    },
    references: {
        gone: 'Niet in dit project',
        untitled: 'Naamloos'
    },
    fork: {
        refusal: {
            notInConversation: 'Deze turn zit niet in het gesprek',
            cliCannotFork: 'Deze agent kan zijn gesprek niet forken',
            agentsLoading: 'Wacht tot de agents geladen zijn',
            noConversation: 'Nog niets om te forken. Stuur eerst een bericht.',
            turnRunning: 'Wacht tot de turn klaar is',
            originalGone: 'Origineel niet meer in dit project'
        },
        point: {
            afterLast: 'Na de laatste turn',
            afterThis: 'Na deze turn',
            afterTurn: 'Na turn {{number}} van {{total}}',
            about: '{{where}}: "{{prompt}}"'
        },
        branch: {
            unnamed: 'Geef de branch een naam',
            taken: 'Naam al in gebruik'
        },
        pill: {
            label: 'Fork'
        }
    },
    resumeCompaction: {
        title: 'Hervatten met minder context',
        carried: '{{tokens}} tokens van eerder',
        keep: 'Hele geschiedenis houden',
        compact: 'Comprimeren',
        cacheExpired: {
            title: 'Cache verlopen',
            carried: 'Het volgende bericht kost {{tokens}} tokens tegen de volle prijs'
        }
    },
    goal: {
        status: {
            active: 'Werkt aan een doel',
            paused: 'Doel gepauzeerd',
            blocked: 'Doel geblokkeerd',
            'usage-limited': 'Doel gestopt op een verbruikslimiet',
            'budget-limited': 'Doel heeft zijn tokenbudget op',
            complete: 'Doel bereikt',
            unknown: 'Doel in een toestand die deze versie niet kent'
        },
        pill: 'Doel',
        checks_one: '{{count}} controle nog niet gehaald',
        checks_other: '{{count}} controles nog niet gehaald',
        tokens: '{{tokens}} tokens',
        budget: '{{tokens}} van {{budget}} tokens',
        lastCheck: 'Laatste controle: {{check}}',
        pause: 'Pauzeren',
        resume: 'Hervatten',
        clear: 'Wissen',
        failed: 'Kon het doel niet wijzigen'
    },
    limit: {
        other: {
            pill: 'Gestopt',
            title: 'Gestopt op een limiet'
        },
        usage: {
            pill: 'Limiet bereikt',
            pillUntil: 'Limiet tot {{time}}',
            pillResumes: 'Verder om {{time}}',
            pillReset: 'Limiet gereset',
            title: 'Gestopt op een verbruikslimiet',
            resets: 'De limiet reset om {{time}}.',
            reset: 'De limiet is gereset. Stuur een bericht om verder te gaan.',
            resumes: 'Gaat verder om {{time}}.'
        },
        overload: {
            pill: 'Overbelast',
            pillRetry: 'Opnieuw om {{time}}',
            title: 'Model overbelast',
            sendAgain: 'Stuur een bericht om het opnieuw te proberen.',
            retries: 'Probeert opnieuw om {{time}}.'
        },
        run: {
            usage: 'Verbruikslimiet bereikt',
            overload: 'Model te druk',
            other: 'Limiet bereikt',
            recovered_one: '{{count}} aanvraag mislukt, de volgende lukte',
            recovered_other: '{{count}} aanvragen mislukt, de volgende lukte',
            agents_one: '{{count}} sub-agent mislukt',
            agents_other: '{{count}} sub-agents mislukt',
            tries_one: '{{count}} poging mislukt',
            tries_other: '{{count}} pogingen mislukt',
            requests_one: '{{count}} aanvraag mislukt',
            requests_other: '{{count}} aanvragen mislukt',
            chat: 'Deze chat',
            agent: 'Sub-agent',
            request: 'Een aanvraag',
            failed: 'mislukt',
            failedAfter: 'mislukt na {{duration}}',
            requestFailed: 'een aanvraag mislukt',
            requestFailedAfter: 'een aanvraag mislukt na {{duration}}',
            wentOnFor: 'ging verder voor "{{label}}", mislukt na {{duration}}'
        },
        toggle: 'Verder na reset',
        toggleFailed: 'Kon Verder na reset niet aanpassen',
        machineOff: 'Uitgezet voor deze machine. Zet het aan in Instellingen, Agents.',
        continueOn: 'Verder op',
        continueOnAria: 'Verder op {{account}}',
        continueOnTip: 'Verstuurt de turn opnieuw op {{account}}, het account met de meeste ruimte over.',
        continueFailed: 'Kon niet verder op {{account}}',
        chooseAccount: 'Kies een ander account',
        continueInForkAria: 'Verder op {{account}} in een fork',
        inFork: 'in een fork'
    },
    contextMeter: {
        aria: '{{percent}}% van de context gebruikt',
        title: 'Context',
        of: '{{used}} van {{window}}',
        used: '{{tokens}} gebruikt',
        percentUsed: '{{percent}} gebruikt',
        estimate: '≈{{tokens}}',
        pending: 'Grootte bekend na het volgende antwoord',
        parts: {
            toolOutput: 'Tool-output',
            filesRead: 'Gelezen bestanden',
            conversation: 'Gesprek',
            system: 'Systeem'
        },
        compactNow: 'Nu comprimeren'
    },
    rows: {
        user: {
            heading: 'Jij',
            showAll: 'Alles tonen',
            showLess: 'Minder tonen',
            quoteGone: 'Geciteerd antwoord staat niet meer in deze chat.',
            delivery: {
                waiting: 'Wacht tot de agent dit oppakt',
                unsent: 'Niet verstuurd naar de agent',
                unsure: 'Mogelijk heeft de agent dit bericht niet',
                send: 'Versturen'
            }
        },
        message: {
            heading: 'Bericht van {{name}}',
            unnamed: 'een andere node',
            waiting: 'Wacht op de volgende turn.',
            dropped: 'Vervallen voordat de agent het las.',
            limited: 'Berichten mogen deze chat dit uur niet meer wekken.',
            deliverNow: 'Nu bezorgen',
            deliverPrompt: 'Lees de wachtende berichten en handel ernaar.',
            deliverFailed: 'Kon de berichten niet bezorgen',
            waits: 'wacht',
            expired: 'vervallen'
        },
        sent: {
            heading: 'Bericht aan {{name}}',
            to: 'Aan {{name}}',
            waiting: 'wacht',
            failed: 'niet verstuurd',
            showCall: 'Aanroep tonen',
            hideCall: 'Aanroep verbergen'
        },
        report: {
            heading: 'Rapport'
        },
        reply: {
            agent: 'Agent'
        },
        thinking: {
            live: 'Denkt na…',
            thoughtFor: 'Nagedacht, {{duration}}',
            stoppedFor: 'Gestopt met nadenken na {{duration}}',
            stoppedAfter: 'gestopt na {{duration}}'
        },
        unknown: {
            item: 'Werk de app bij om dit te zien.',
            request: 'Beantwoord dit op de machine, of werk de app bij om hier te antwoorden.'
        },
        note: {
            hide: 'Verbergen',
            show: 'Tonen',
            openFork: 'Fork openen',
            openWaiting: 'Openen om te antwoorden',
            logIn: 'Inloggen'
        },
        compaction: {
            plain: 'Context gecomprimeerd',
            from: 'Context gecomprimeerd vanaf {{tokens}} tokens',
            to: 'Context gecomprimeerd naar {{tokens}} tokens',
            fromTo: 'Context gecomprimeerd van {{from}} naar {{to}} tokens',
            summary: 'Alles hierboven kent de agent alleen nog als samenvatting'
        },
        selectionSwitch: {
            label: '{{from}} gewisseld naar {{to}}',
            summary: 'Model of denkniveau gewijzigd vóór deze turn'
        },
        approval: {
            allow: 'Toegestaan',
            'allow-always': 'Altijd toegestaan',
            deny: 'geweigerd',
            cancelled: 'niet meer nodig'
        },
        question: {
            notAnswered: 'niet beantwoord',
            dismissed: 'weggeklikt'
        },
        secret: {
            saved: 'opgeslagen',
            declined: 'geweigerd',
            'timed-out': 'niet op tijd beantwoord',
            cancelled: 'niet meer nodig'
        },
        subagent: {
            task: 'Taak',
            label: 'Sub-agent',
            background: 'achtergrond',
            failedIn: 'mislukt na {{duration}}',
            nothingYet: 'Nog niets te zien.',
            truncated: 'Alleen het begin is bewaard.',
            openChat: 'Chat openen'
        },
        todos: {
            title: 'Te doen',
            progress: '{{done}} van {{total}}',
            done_one: '{{count}} klaar',
            done_other: '{{count}} klaar',
            more_one: 'Nog {{count}}',
            more_other: 'Nog {{count}}',
            state: {
                open: 'Te doen',
                active: 'Bezig',
                paused: 'Hier gestopt',
                done: 'Klaar'
            }
        },
        task: {
            waiting: 'wacht op jou',
            paused: 'gepauzeerd',
            pausedUntil: 'gepauzeerd tot {{time}}',
            cancelled: 'geannuleerd',
            waitsThere: 'Hij wacht op een antwoord in zijn eigen chat.'
        },
        workflow: {
            notStarted: 'nog niet begonnen',
            waiting: 'wacht',
            stopped: 'gestopt',
            stalled: '5 minuten geen voortgang',
            running: 'Workflow loopt',
            done: 'Workflow klaar',
            failed: 'Workflow mislukt',
            agents_one: '{{count}} agent',
            agents_other: '{{count}} agents',
            title: 'Workflow',
            phase: '{{phase}}, {{done}} van {{total}}',
            settled: '{{done}} van {{total}}',
            stalledHint: 'Hij loopt nog, en je kunt hem stoppen.'
        }
    },
    work: {
        tools: {
            agent: 'Agent',
            command: 'Commando',
            edit: 'Bewerken',
            fetch: 'Ophalen',
            plan: 'Plan',
            read: 'Lezen',
            search: 'Zoeken',
            skill: 'Skill',
            webSearch: 'Zoeken op het web',
            workflow: 'Workflow',
            write: 'Schrijven'
        },
        moreCharacters_one: '[nog {{count}} teken]',
        moreCharacters_other: '[nog {{count}} tekens]',
        diffLabel: 'Wijzigingen in {{path}}',
        showDiff: 'Diff tonen',
        loadingDiff: 'Diff laden',
        diffUnavailable: 'Kon deze diff niet laden',
        failed: 'mislukt',
        awaitingApproval: 'wacht op jou',
        forksAfter_one: '{{count}} fork na deze turn',
        forksAfter_other: '{{count}} forks na deze turn',
        omitted: {
            binary: 'Binair bestand, geen diff',
            tooLarge: 'Te groot om te tonen'
        },
        changedFiles_one: '{{count}} bestand gewijzigd',
        changedFiles_other: '{{count}} bestanden gewijzigd',
        baseMoved: 'De branch ging in deze turn van {{from}} naar {{to}}. Wijzigingen die daarmee binnenkwamen tellen mee.',
        edits_one: '{{count}} bewerking',
        edits_other: '{{count}} bewerkingen',
        thinkingTokens: 'denkt na, ~{{tokens}} tokens',
        exitCode: 'Exit code {{code}}',
        alsoRan: '+ {{programs}}',
        heredoc: 'heredoc',
        moreRuns_one: '+{{count}}',
        moreRuns_other: '+{{count}}',
        showFullOutput: 'Volledige output tonen',
        showFullDiff: 'Volledige diff tonen',
        wholeSize: '{{size}} in totaal',
        fullOutputFailed: 'Kon de volledige output niet laden',
        fullDiffFailed: 'Kon de volledige diff niet laden',
        retry: 'Opnieuw proberen',
        exit: 'exit {{code}}',
        interrupted: 'onderbroken',
        changedFilesAtLeast_one: '{{count}}+ bestanden gewijzigd',
        changedFilesAtLeast_other: '{{count}}+ bestanden gewijzigd',
        branchMoved: 'de branch verschoof'
    },
    timeline: {
        welcome: {
            morning: 'Goedemorgen',
            afternoon: 'Goedemiddag',
            evening: 'Goedenavond',
            night: 'Nog wakker?'
        },
        empty: {
            ready: '{{model}} staat klaar',
            task: 'Stel een vraag of geef een opdracht.',
            ask: 'Vraag maar raak.',
            canRead: 'Kan lezen'
        },
        loading: 'Gesprek laden',
        loadingEarlier: 'Eerdere berichten laden',
        earlierFailed: 'Kon eerdere berichten niet laden',
        stripFailed: 'Kon de berichten niet tonen',
        cardFailed: 'Kon deze kaart niet tonen',
        actions: {
            label: 'Berichtacties',
            copied: 'Gekopieerd'
        },
        menu: {
            copyMessage: 'Bericht kopiëren',
            copyCode: 'Code kopiëren',
            copyMarkdown: 'Kopiëren als Markdown',
            forkFromHere: 'Vanaf hier forken',
            openInPreview: 'Openen in preview',
            openLink: 'Link openen',
            copyLink: 'Link kopiëren',
            copyTable: 'Tabel kopiëren',
            download: 'Downloaden'
        }
    },
    group: {
        failed_one: '{{count}} mislukt',
        failed_other: '{{count}} mislukt',
        running_one: '{{count}} bezig',
        running_other: '{{count}} bezig',
        tools: {
            Read_one: '{{count}} bestand',
            Read_other: '{{count}} bestanden',
            NotebookEdit_one: '{{count}} notebook bewerkt',
            NotebookEdit_other: '{{count}} notebooks bewerkt',
            Bash_one: '{{count}} commando',
            Bash_other: "{{count}} commando's",
            Grep_one: '{{count}} zoekopdracht',
            Grep_other: '{{count}} zoekopdrachten',
            WebFetch_one: '{{count}} pagina',
            WebFetch_other: "{{count}} pagina's",
            Agent_one: '{{count}} sub-agent',
            Agent_other: '{{count}} sub-agents',
            Skill_one: '{{count}} skill',
            Skill_other: '{{count}} skills',
            TodoWrite_one: '{{count}} planwijziging',
            TodoWrite_other: '{{count}} planwijzigingen'
        },
        edited_one: '{{count}} bestand bewerkt',
        edited_other: '{{count}} bestanden bewerkt',
        toolCalls_one: '{{count}} tool',
        toolCalls_other: '{{count}} tools',
        images_one: '{{count}} afbeelding',
        images_other: '{{count}} afbeeldingen',
        background_one: '{{count}} op de achtergrond',
        background_other: '{{count}} op de achtergrond'
    },
    turn: {
        wokenByTask_one: 'Verdergegaan, {{count}} taak is klaar',
        wokenByTask_other: 'Verdergegaan, {{count}} taken zijn klaar',
        wokenByMessage_one: 'Verdergegaan na een bericht',
        wokenByMessage_other: 'Verdergegaan na {{count}} berichten',
        subagentFinished: 'Verdergegaan, "{{label}}" is klaar',
        subagentFailed: 'Verdergegaan, "{{label}}" is mislukt',
        backgroundFinished: 'Verdergegaan, {{label}}',
        continued: 'Zelf verdergegaan',
        stopped: 'Gestopt na {{duration}}',
        youStopped: 'Door jou gestopt na {{duration}}',
        failed: 'Mislukt na {{duration}}',
        worked: 'Gewerkt, {{duration}}',
        working: 'Bezig, {{elapsed}}',
        waiting: 'Wacht op jou, {{elapsed}}',
        wokenByWakeup: 'Verdergegaan op een geplande wekker',
        counts: {
            steps_one: '{{count}} stap',
            steps_other: '{{count}} stappen',
            thoughts_one: '{{count}} gedachte',
            thoughts_other: '{{count}} gedachten',
            questions_one: '{{count}} vraag',
            questions_other: '{{count}} vragen',
            subagents_one: '{{count}} sub-agent',
            subagents_other: '{{count}} sub-agents',
            tasks_one: '{{count}} taak',
            tasks_other: '{{count}} taken',
            messages_one: '{{count}} bericht',
            messages_other: '{{count}} berichten',
            errors_one: '{{count}} fout',
            errors_other: '{{count}} fouten'
        }
    },
    composer: {
        slotFailed: 'Kon dit onderdeel niet tonen',
        inputLabel: 'Bericht',
        menu: {
            commands: "Commando's",
            skills: 'Skills',
            mentions: 'Vermeldingen',
            references: 'Weergaven en nodes'
        },
        held: {
            question: 'Er wacht een vraag. Opent zodra je stopt met typen.',
            approval: 'Er wacht een goedkeuring. Opent zodra je stopt met typen.',
            show: 'Nu tonen'
        },
        commands: {
            model: 'Wissel van model',
            compact: 'Comprimeer de context',
            clear: 'Begin een nieuwe context',
            goal: 'Werk tot een doel is bereikt',
            skill: 'Skill',
            cli: '{{cli}}-commando',
            anyCli: 'CLI'
        },
        notice: {
            effort: 'Denkniveau op {{effort}}',
            effortHighest: '{{effort}} is het hoogste denkniveau van {{model}}',
            effortLowest: '{{effort}} is het laagste denkniveau van {{model}}',
            noEffort: '{{model}} heeft geen denkniveau',
            clearFailed: 'Kon de thread niet wissen',
            stashChatsDropped_one: '1 chat uit een ander project weggelaten',
            stashChatsDropped_other: '{{count}} chats uit andere projecten weggelaten',
            compactFailed: 'Kon de context niet comprimeren',
            expandFailed: 'Kon /{{name}} niet invullen',
            noAttachments: '{{agent}} neemt geen bijlagen aan',
            thisAgent: 'Deze agent',
            rejected: '{{name}}: {{reason}}',
            queuedDoesNotFit: '{{name}} past niet naast dit concept ({{reason}}). Het bericht blijft in de wachtrij.',
            thatFile: 'Dat bestand',
            unreadable: 'Kon dat bestand niet lezen',
            draftUnstored: 'Geen ruimte om dit concept te bewaren. Je bent het kwijt als je dit venster herlaadt of sluit.',
            filesUnstored_one: 'Geen ruimte om dit bestand te bewaren. Je bent het kwijt als je dit venster herlaadt of sluit.',
            filesUnstored_other: 'Geen ruimte om deze bestanden te bewaren. Je bent ze kwijt als je dit venster herlaadt of sluit.',
            notSent: 'Niet verstuurd. Je bericht staat weer in het invoerveld.',
            notSentHeld: 'Niet verstuurd. De bestanden passen niet meer naast wat je sindsdien toevoegde.',
            notSentWaits: 'Niet verstuurd. Je bericht wacht hier tot je het terugzet.',
            maybeSent: 'Dit bericht is mogelijk al verstuurd. Kijk in het gesprek voordat je het terugzet.',
            maybeQueued: 'Dit bericht staat mogelijk nog in de wachtrij. Kijk in de wachtrij voordat je het terugzet.',
            queuedNotSavable: 'Een bericht uit de wachtrij kan nu niet worden opgeslagen. Je wijziging blijft hier staan.',
            offeredUnderEdit: 'Toegevoegd aan je concept, niet aan dit bericht uit de wachtrij.',
            heldWaits: 'Dit bericht wacht hier tot je het terugzet.',
            heldDoesNotFit: 'Dit bericht wacht hier, omdat de bestanden niet passen bij die in het invoerveld.',
            heldWhileEditing: 'Een bericht wacht hier tot je klaar bent met het bericht uit de wachtrij.',
            restoreDoesNotFit_one: 'Haal eerst 1 bestand weg om het bericht terug te zetten',
            restoreDoesNotFit_other: 'Haal eerst {{count}} bestanden weg om het bericht terug te zetten'
        },
        restore: 'Terugzetten',
        placeholder: {
            disconnected: 'Niet verbonden met de machine',
            lead: 'Vraag maar raak',
            joiner: ', of',
            commands: "commando's",
            files: 'bestanden',
            references: 'weergaven',
            skills: 'skills',
            readOnly: 'Ga terug naar de main agent om te schrijven',
            suggestion: 'om in te vullen'
        },
        jumpToEnd: 'Naar het einde',
        mentions: {
            here: 'Bestanden in deze map',
            files: 'Bestanden',
            noMatch: 'Geen bestanden gevonden',
            empty: 'Hier staan geen bestanden',
            failed: 'Kon niet in de bestanden zoeken',
            models: 'Modellen',
            accounts: 'Accounts'
        },
        references: {
            canvas: 'Op dit canvas',
            views: 'Weergaven',
            output: 'Output',
            noMatch: 'Niets gevonden',
            currentProject: 'Dit project',
            kinds: {
                canvas: 'canvas',
                chat: 'chat',
                terminal: 'terminal',
                note: 'notitie',
                text: 'tekst',
                drawing: 'tekening',
                diagram: 'diagram',
                browser: 'browser',
                device: 'apparaat',
                file: 'bestand',
                database: 'tabel'
            }
        },
        queue: {
            attachments_one: '{{count}} bijlage',
            attachments_other: '{{count}} bijlagen',
            alreadySent: 'Al verstuurd',
            editFailed: 'Kon het bericht niet bewerken',
            removeFailed: 'Kon het bericht niet verwijderen',
            sendNowFailed: 'Kon het bericht niet versturen',
            editing: 'Je bewerkt een taak. Escape annuleert.',
            sendNow: 'Nu versturen',
            paused: 'Wachtrij gepauzeerd. Verstuur een bericht of kies Nu versturen.',
            heldBy: 'Wacht tot {{command}} klaar is',
            heldByWork: 'Wacht tot werk op de achtergrond klaar is'
        },
        tasks: {
            title: 'Taken',
            progress: '{{number}} van {{total}}',
            waiting_one: '{{number}} wacht',
            waiting_other: '{{number}} wachten',
            next: 'Hierna: {{task}}',
            pause: 'Stop na deze taak',
            resume: 'Verder met de lijst',
            stopsAfter: 'Stopt na deze taak',
            paused: 'Gepauzeerd',
            asked: 'Taak {{number}} eindigde met een vraag. De lijst wacht op je antwoord.',
            askedNow: 'De agent eindigde met een vraag. De lijst wacht op je antwoord.',
            goOn: 'Toch door met taak {{number}}',
            move: 'Taak {{number}} verplaatsen',
            moveHint: 'Sleep om te verplaatsen, of druk op Option of Alt met een pijltjestoets',
            moveUp: 'Omhoog',
            moveDown: 'Omlaag',
            moved: 'Verplaatst naar plaats {{number}} van {{total}}',
            sendNowOf: 'Taak {{number}} nu versturen',
            editOf: 'Taak {{number}} bewerken',
            removeOf: 'Taak {{number}} verwijderen',
            moreFiles: '+{{number}}',
            moveFailed: 'Kon de taak niet verplaatsen',
            pauseFailed: 'Kon de lijst niet pauzeren',
            resumeFailed: 'Kon niet verdergaan met de lijst',
            state: {
                running: 'Taak {{number}}, bezig',
                done: 'Taak {{number}}, klaar',
                asked: 'Taak {{number}}, eindigde met een vraag',
                stopped: 'Taak {{number}}, gestopt',
                failed: 'Taak {{number}}, mislukt'
            }
        },
        quote: {
            add: 'Citeren',
            perPoint: 'Reageer per punt',
            goToSource: 'Naar het antwoord',
            noneAnswered: 'Nog geen punt heeft een antwoord. Verstuur nogmaals om ze zo te sturen.',
            unanswered_one: '1 punt heeft geen antwoord. Verstuur nogmaals om het weg te laten.',
            unanswered_other: '{{count}} punten hebben geen antwoord. Verstuur nogmaals om ze weg te laten.',
            show: 'Toon'
        },
        plus: {
            label: 'Toevoegen aan het bericht',
            attach: 'Bestanden toevoegen…',
            stash: 'Deze prompt stashen',
            mention: 'Een bestand noemen',
            reference: 'Naar een weergave of node verwijzen',
            skill: 'Een skill gebruiken',
            commands: "Commando's"
        },
        status: {
            label: 'Waar deze chat werkt'
        },
        tooLong: 'tekens, te lang om te versturen',
        stop: 'Stoppen. Shift-klik stopt ook de sub-agents',
        continue: 'Doorgaan',
        continueHint: 'Ga verder met de gestopte turn',
        continueUnsure: 'Doorgaan is mogelijk al verstuurd. Kijk in het gesprek voordat je het opnieuw probeert.',
        send: 'Versturen',
        sendTo: {
            agent: 'Versturen',
            agentOrList: 'Versturen. Houd Option of Alt ingedrukt om het op de lijst te zetten.',
            answer: 'Antwoorden',
            answerOrList: 'Antwoorden. Houd Option of Alt ingedrukt om het op de lijst te zetten.',
            list: 'Op de lijst',
            listOrAgent: 'Op de lijst. Houd Option of Alt ingedrukt om het nu te versturen.',
            steer: 'Nu bijsturen',
            steerOrList: 'Nu bijsturen. Houd Option of Alt ingedrukt om het op de lijst te zetten.'
        },
        save: 'Opslaan',
        clear: {
            title: 'Thread wissen?',
            description: 'Er loopt een turn.',
            confirm: 'Stoppen en wissen'
        },
        waitingBelow: 'Antwoord hieronder'
    },
    activity: {
        subagents_one: '{{count}} sub-agent',
        subagents_other: '{{count}} sub-agents',
        shells_one: '{{count}} shell',
        shells_other: '{{count}} shells',
        monitors_one: '{{count}} monitor',
        monitors_other: '{{count}} monitors',
        pausedUntil: 'gepauzeerd tot {{time}}',
        progress: '{{done}} van {{total}} sub-agents klaar',
        workflow: 'Workflow',
        workflows_one: '{{count}} workflow',
        workflows_other: '{{count}} workflows',
        workflowProgress: '{{name}} · {{done}}/{{total}}',
        workflowStalled: '{{name}} · geen voortgang',
        needsYou_one: '{{count}} vraagt aandacht',
        needsYou_other: '{{count}} vragen aandacht',
        took: {
            done: 'klaar in {{duration}}',
            failed: 'mislukt na {{duration}}',
            cancelled: 'geannuleerd na {{duration}}'
        },
        shell: 'Shell',
        monitor: 'Monitor',
        other: 'Achtergrondtaak',
        others_one: '{{count}} achtergrondtaak',
        others_other: '{{count}} achtergrondtaken',
        wakeup: 'Geplande wekker',
        wakeups_one: '{{count}} geplande wekker',
        wakeups_other: '{{count}} geplande wekkers',
        wakesAt: 'gaat af om {{time}}',
        stop: 'Stoppen',
        stopFailed: 'Kon de taak niet stoppen',
        open: 'Uitvoer van {{name}} tonen'
    },
    backgroundCommand: {
        back: 'Terug',
        copy: 'Commando kopiëren',
        ended: 'gestopt',
        empty: 'Nog geen uitvoer',
        tail: 'De laatste {{shown}} van {{total}}'
    },
    waitingOn: {
        needsYou_one: 'Een sub-agent vraagt aandacht',
        needsYou_other: '{{count}} sub-agents vragen aandacht',
        queue: 'Een bericht wacht op {{command}}',
        queueWork: 'Een bericht wacht op werk op de achtergrond',
        paused: 'Een sub-agent is gepauzeerd',
        pausedUntil: 'Een sub-agent is gepauzeerd tot {{time}}',
        command: '{{command}} · {{age}}',
        background: 'Bezig op de achtergrond',
        subagents_one: '{{count}} sub-agent op de achtergrond',
        subagents_other: '{{count}} sub-agents op de achtergrond',
        workflows_one: '{{count}} workflow',
        workflows_other: '{{count}} workflows'
    },
    subagents: {
        stop: {
            task: 'Taak stoppen',
            native: 'Sub-agent stoppen',
            mark: 'Markeren als gestopt. Hij werkt mogelijk door tot de chat stopt.'
        },
        stale: 'Deze sub-agent draait niet meer.',
        title: 'Sub-agents',
        backToMain: 'Terug naar de main agent',
        loading: 'Gesprek laden…',
        working: 'Bezig…',
        unsupported: 'Werk de app op deze machine bij om sub-agents te lezen.',
        unreadable: 'Kon het gesprek niet lezen.',
        noAnswer: 'De machine antwoordde niet',
        stopFailed: 'Kon de sub-agent niet stoppen',
        info: {
            label: 'Over deze sub-agent'
        }
    },
    modes: {
        supervised: {
            label: 'Met toezicht',
            hint: "Vraagt het eerst bij commando's en wijzigingen in bestanden",
            short: 'Vragen'
        },
        'auto-accept-edits': {
            label: 'Bewerkingen automatisch accepteren',
            hint: "Bewerkingen gaan door, commando's vragen het nog",
            short: 'Bewerken'
        },
        auto: {
            label: 'Automatisch',
            hint: 'Beoordeelt routineklussen zelf',
            short: 'Automatisch'
        },
        'full-access': {
            label: 'Volledige toegang',
            hint: 'Vraagt nooit om goedkeuring',
            short: 'Volledig'
        },
        unknown: {
            label: 'Ingesteld op de machine',
            short: 'Op de machine'
        }
    },
    pickers: {
        settings: {
            title: 'Model en rechten'
        },
        model: {
            choose: 'Model kiezen',
            search: 'Modellen zoeken',
            noProvider: 'Geen chatprovider geïnstalleerd',
            noMatch: 'Geen modellen gevonden',
            allGroup_one: 'Modellen ({{count}})',
            allGroup_other: 'Modellen ({{count}})',
            legacyGroup_one: 'Legacy-modellen ({{count}})',
            legacyGroup_other: 'Legacy-modellen ({{count}})',
            legacy: 'Legacy',
            tools: 'Kan tools gebruiken',
            requires: 'Vereist {{cli}} {{version}} of nieuwer op {{machine}}',
            requiresHere: 'Vereist {{cli}} {{version}} of nieuwer',
            providerSettings: 'Providerinstellingen',
            star: 'Aan favorieten toevoegen',
            unstar: 'Uit favorieten halen'
        },
        stash: {
            title: 'Stashed prompts',
            noText: 'Geen tekst',
            files_one: '{{count}} bestand, niet bewaard',
            files_other: '{{count}} bestanden, niet bewaard',
            chats_one: '{{count}} chat bijgevoegd',
            chats_other: '{{count}} chats bijgevoegd'
        },
        mode: {
            label: 'Rechten',
            effective: 'Draait met {{effective}}. Jij koos {{requested}}.'
        },
        account: {
            label: 'Account',
            default: 'Standaardaccount',
            manage: 'Accounts beheren…',
            forkToSwitch: '{{account}} kan dit gesprek niet openen. Fork de chat om verder te gaan op {{account}}.'
        }
    },
    scrubber: {
        strip: 'Berichten',
        tasks: 'Taken'
    },
    chatList: {
        label: 'Chats',
        none: 'Nog geen chats',
        noneOpen: 'Geen open chats',
        actions: 'Acties voor {{title}}',
        archive: 'Gearchiveerd',
        archived: 'Gearchiveerd ({{total}})',
        day: {
            today: 'Vandaag',
            yesterday: 'Gisteren',
            thisWeek: 'Deze week',
            earlier: 'Eerder'
        },
        state: {
            'needs-you': 'Wacht op jou',
            failed: 'Mislukt',
            paused: 'Gepauzeerd',
            working: 'Bezig'
        }
    },
    bookmarks: {
        menu: 'Bladwijzers',
        add: 'Bladwijzer plaatsen',
        rename: 'Bladwijzer hernoemen',
        remove: 'Bladwijzer verwijderen',
        unnamed: 'Bladwijzer',
        nameLabel: 'Naam van de bladwijzer',
        namePlaceholder: 'Optioneel',
        removed: 'Bladwijzer verwijderd',
        addFailed: 'Kon de bladwijzer niet toevoegen',
        renameFailed: 'Kon de bladwijzer niet hernoemen',
        removeFailed: 'Kon de bladwijzer niet verwijderen'
    },
    visuals: {
        actions: 'Acties voor {{title}}',
        expand: 'Groot openen',
        more: 'Meer acties',
        remove: 'Visualisatie verwijderen',
        removeTitle: 'Visualisatie verwijderen?',
        removeDescription: 'Verwijdert {{title}} uit de chat. Dit kan niet ongedaan worden gemaakt.',
        removeFailed: 'Kon de visualisatie niet verwijderen',
        loading: '{{title}} laden',
        failed: 'Kon {{title}} niet laden',
        renderFailed: 'Kon deze visualisatie niet tonen'
    },
    image: {
        copy: 'Afbeelding kopiëren',
        copied: 'Gekopieerd',
        copyFailed: 'Kon de afbeelding niet kopiëren',
        zoomIn: 'Inzoomen',
        zoomOut: 'Uitzoomen',
        reset: 'Herstellen',
        previous: 'Vorige afbeelding',
        next: 'Volgende afbeelding',
        position: '{{index}} van {{count}}'
    },
    generatedImage: {
        label: 'Afbeelding',
        generating: 'Afbeelding maken',
        empty: 'Afbeelding is leeg',
        notImage: 'Geen afbeelding',
        tooLarge: 'Groter dan {{size}}',
        dimensions: '{{width}} bij {{height}}',
        transparent: 'transparant',
        actions: 'Acties voor de afbeelding',
        more: 'Meer acties',
        copyPrompt: 'Prompt kopiëren',
        open: 'Openen',
        openLarge: 'Groot openen',
        save: 'Opslaan in project…',
        saved: 'Opgeslagen',
        savedTo: 'Opgeslagen in <file>{{path}}</file>',
        renderFailed: 'Kon deze afbeelding niet tonen'
    },
    account: {
        pill: '{{provider}}-account {{account}}'
    },
    common: {
        action: {
            close: 'Sluiten',
            copy: 'Kopiëren',
            delete: 'Verwijderen',
            dismiss: 'Sluiten',
            edit: 'Bewerken',
            open: 'Openen',
            remove: 'Verwijderen',
            selectAll: 'Alles selecteren',
            undo: 'Ongedaan maken'
        },
        status: {
            running: 'bezig',
            paused: 'gepauzeerd',
            done: 'klaar',
            failed: 'mislukt',
            cancelled: 'geannuleerd'
        }
    },
    code: {
        actions: 'Codeacties',
        copyFailed: 'Kon de code niet kopiëren.',
        mermaid: {
            diagram: 'Diagram',
            copyPng: 'Kopiëren als PNG',
            copySvg: 'Kopiëren als SVG',
            showSource: 'Bron tonen',
            showDiagram: 'Diagram tonen',
            failed: 'Kon het diagram niet tonen. Dit is de bron.',
            crashed: 'Kon dit diagram niet tonen'
        }
    },
    blocks: {
        label: 'Interactief blok',
        head: {
            alternatives_one: '{{count}} optie bekeken',
            alternatives_other: '{{count}} opties vergeleken',
            changes_one: '{{count}} bestand gewijzigd',
            changes_other: '{{count}} bestanden gewijzigd',
            compare: 'Voor en na',
            checks: 'Nagekeken',
            findings_one: '{{count}} bevinding',
            findings_other: '{{count}} bevindingen'
        },
        progress: {
            label: 'Voortgang',
            of: '{{value}} van {{max}}'
        },
        step: {
            done: 'Klaar',
            running: 'Bezig',
            pending: 'Wacht',
            failed: 'Mislukt',
            skipped: 'Overgeslagen',
            until: 'Klaar als {{until}}',
            count: '{{done}} van {{total}} klaar'
        },
        checks: {
            done_one: '{{count}} gedaan',
            done_other: '{{count}} gedaan',
            open_one: '{{count}} niet gedaan',
            open_other: '{{count}} niet gedaan',
            left: 'Niet gedaan',
            yes: 'Gedaan:',
            no: 'Niet gedaan:'
        },
        findings: {
            state: {
                confirmed: 'Vastgesteld',
                unexplained: 'Onverklaard',
                accepted: 'Blijft zo',
                fixed: 'Opgelost'
            },
            tally: {
                unexplained_one: '{{count}} onverklaard',
                unexplained_other: '{{count}} onverklaard',
                fixed_one: '{{count}} opgelost',
                fixed_other: '{{count}} opgelost'
            },
            fix: 'Oplossing',
            where: 'Waar',
            size: 'Omvang'
        },
        countdown: {
            days_one: 'Nog {{count}} dag',
            days_other: 'Nog {{count}} dagen',
            hours_one: 'Nog {{count}} uur',
            hours_other: 'Nog {{count}} uur',
            minutes_one: 'Nog {{count}} minuut',
            minutes_other: 'Nog {{count}} minuten',
            today: 'Vandaag',
            passed: 'Voorbij',
            course: 'Voortgang van de periode'
        },
        run: {
            planned: 'Gepland',
            running: 'Bezig',
            done: 'Klaar',
            failed: 'Mislukt',
            paused: 'Gepauzeerd'
        },
        playing: {
            paused: 'Gepauzeerd',
            left: 'nog {{time}}'
        },
        timeline: {
            today: 'Vandaag',
            yesterday: 'Gisteren'
        },
        weather: {
            clear: 'Helder',
            partly: 'Half bewolkt',
            cloudy: 'Bewolkt',
            fog: 'Mist',
            drizzle: 'Motregen',
            rain: 'Regen',
            snow: 'Sneeuw',
            thunder: 'Onweer',
            wind: 'Winderig'
        },
        shifts: {
            before: 'voor',
            after: 'na',
            pair: 'van {{before}} naar {{after}}'
        },
        event: {
            tone: {
                neutral: 'Neutraal',
                info: 'Info',
                success: 'Gelukt',
                warning: 'Waarschuwing',
                danger: 'Gevaar'
            }
        },
        stat: {
            change: '{{change}} vanaf {{previous}}',
            was: 'was {{previous}}',
            trend: 'Verloop van {{first}} naar {{last}}'
        },
        node: {
            status: {
                running: 'Bezig',
                needsYou: 'Wacht op jou',
                done: 'Klaar'
            }
        },
        meter: {
            label: 'Meter',
            reading: '{{value}} van {{max}}',
            limit: 'van {{max}}',
            mark: 'markering bij {{mark}}'
        },
        parts: {
            label: 'Delen van het geheel',
            part: '{{label}}: {{value}}, {{share}}'
        },
        table: {
            label: 'Tabel van {{columns}}',
            showAll: 'Alle {{total}} rijen tonen',
            yes: 'Ja',
            partly: 'Deels',
            no: 'Nee'
        },
        changes: {
            label_one: '{{count}} gewijzigd bestand',
            label_other: '{{count}} gewijzigde bestanden',
            added_one: '{{count}} regel toegevoegd',
            added_other: '{{count}} regels toegevoegd',
            removed_one: '{{count}} regel verwijderd',
            removed_other: '{{count}} regels verwijderd',
            state: {
                added: 'Nieuw',
                modified: 'Gewijzigd',
                deleted: 'Verwijderd',
                renamed: 'Hernoemd'
            }
        },
        diff: {
            label: 'Wijzigingen in {{path}}',
            unchanged: 'Geen wijzigingen',
            partial: 'Alleen de eerste regels staan hier.',
            showAll: 'Hele diff openen',
            unavailable: 'Kon deze diff niet lezen'
        },
        alternatives: {
            label_one: '{{count}} optie',
            label_other: '{{count}} opties',
            recommended: 'Aanbevolen',
            pros_one: '{{count}} voor',
            pros_other: '{{count}} voor',
            cons_one: '{{count}} tegen',
            cons_other: '{{count}} tegen',
            pro: 'Voor:',
            con: 'Tegen:'
        },
        tree: {
            label: 'Boom'
        },
        numberField: {
            between: 'Een getal van {{min}} tot en met {{max}}',
            atLeast: 'Een getal van minstens {{min}}',
            atMost: 'Een getal van hoogstens {{max}}',
            number: 'Een getal'
        },
        chart: {
            values: 'Waarden',
            summary: '{{count}} waarden, hoogste {{label}} met {{value}}',
            summarySeries: '{{count}} categorieën, hoogste {{series}} bij {{label}} met {{value}}',
            now: 'nu',
            below: 'Onder {{target}}',
            above: 'Boven {{target}}',
            withTarget: '{{summary}}, met een lijn op {{target}}',
            rowsLeftOut: '{{shown}} van {{total}} rijen getoond.',
            seriesLeftOut_one: '{{series}} niet getoond.',
            seriesLeftOut_other: '{{series}} niet getoond.',
            sideBySide: 'Negatieve waarden kunnen niet stapelen. Reeksen staan naast elkaar.',
            showValues: 'Alle waarden tonen',
            hideValues: 'Waarden verbergen'
        },
        gallery: {
            label_one: '{{count}} afbeelding',
            label_other: '{{count}} afbeeldingen'
        },
        compare: {
            label: 'Vergelijk {{before}} en {{after}}',
            before: 'Voor',
            after: 'Na',
            missing: 'Eén afbeelding ontbreekt'
        },
        image: {
            label: 'Afbeelding',
            unavailable: 'Afbeelding niet beschikbaar'
        },
        model: {
            label: '3D-model',
            unavailable: 'Model niet beschikbaar',
            crashed: 'Kon dit model niet tonen'
        },
        sources: 'Bronnen',
        citation: 'Bron {{number}}: {{title}}',
        outsideProject: 'Buiten het project, als tekst getoond',
        textField: {
            count: '{{used}} van {{max}} tekens'
        },
        options: 'Opties',
        choices: 'Keuzes',
        checklist: 'Checklijst',
        choice: {
            waiting: 'Beschikbaar zodra het antwoord klaar is',
            reading: 'Beschikbaar zodra de live gegevens gelezen zijn',
            unavailable: 'Niet beschikbaar',
            sent: 'Verstuurd',
            queued: 'In de wachtrij',
            failed: 'Versturen lukte niet. Probeer het opnieuw.',
            ready: 'De keuzes staan klaar'
        },
        answered: 'Beantwoord met "{{label}}"',
        chose: 'Gekozen: "{{label}}"',
        choseOlder: 'Gekozen: "{{label}}", bij het antwoord van {{time}}',
        notes_one: '{{count}} opmerking',
        notes_other: '{{count}} opmerkingen',
        shownAsText: 'Als tekst getoond',
        partsAsText_one: 'Eén onderdeel als tekst getoond',
        partsAsText_other: '{{count}} onderdelen als tekst getoond',
        unknownComponent: 'Deze versie kan {{component}} niet tonen',
        renderFailed: 'Kon dit deel niet tonen',
        unreadable: 'Kon het blok niet lezen',
        openFailed: 'Kon deze link niet openen',
        live: {
            read: 'Gelezen om {{time}}',
            readFrom: 'Gelezen om {{time}} uit {{sources}}',
            kept: 'Laatst gelezen om {{time}}.',
            sources: 'Leest {{sources}}',
            failed: '{{source}} lezen lukte niet.',
            refused: 'Geen toegang tot {{source}}',
            notRead: 'Niet gelezen',
            reasons: {
                'access-unavailable': 'De chat die dit maakte heeft geen toegang meer.',
                'block-stale': 'Dit blok is veranderd sinds het getekend werd.',
                busy: 'Er lezen te veel live blokken tegelijk.',
                'diffs-unsupported': 'De machine toont geen diffs in blokken.',
                'link-unchecked': 'Deze link moet opnieuw gecontroleerd worden.',
                'link-unsupported': 'De machine kan deze link niet openen.',
                'links-unsupported': 'De machine opent geen links uit blokken.',
                'no-unique-match': 'Die naam past niet op precies één ding.',
                'outside-project': 'Buiten het project van de agent.',
                'query-undeclared': 'Dit blok leest die bron niet.',
                'refresh-limit': 'Deze bron leest hooguit eens per tien seconden.',
                'result-too-large': 'Resultaat te groot.',
                'snapshot-too-large': 'De eerste metingen waren te groot om te bewaren.',
                'source-unregistered': 'De machine kent deze bron niet.',
                'stale-read': 'Lees de bron opnieuw voordat je kiest.',
                'target-unavailable': 'Doel niet meer beschikbaar.',
                'timed-out': 'Bron reageerde te traag.',
                unreadable: 'Kon de bron niet lezen.'
            }
        }
    },
    modelOptions: {
        effort: {
            label: 'Denkniveau',
            choices: {
                low: 'Laag',
                medium: 'Gemiddeld',
                high: 'Hoog',
                xhigh: 'Extra hoog',
                max: 'Max'
            }
        },
        contextWindow: { label: 'Contextvenster' },
        fastMode: { label: 'Snelle modus' },
        thinking: { label: 'Nadenken' },
        serviceTier: { label: 'Voorrang' }
    },
    readingWidth: {
        label: 'Leesbreedte',
        narrow: {
            label: 'Smal',
            hint: 'Korte, makkelijke regels.'
        },
        comfortable: {
            label: 'Comfortabel',
            hint: 'Ongeveer 90 tekens per regel.'
        },
        full: {
            label: 'Volledig',
            hint: 'Zo breed als de weergave.'
        }
    },
    sendKey: {
        label: 'Versturen met',
        enter: {
            label: 'Enter',
            hint: 'Enter verstuurt en Shift+Enter voegt een regel toe.'
        },
        'mod-enter-multiline': {
            label: 'Enter, {{mod}}+Enter bij meer regels',
            hint: 'Enter verstuurt één regel. Met meer regels voegt Enter een regel toe en verstuurt {{mod}}+Enter.'
        },
        'mod-enter': {
            label: '{{mod}}+Enter',
            hint: 'Enter voegt een regel toe en {{mod}}+Enter verstuurt.'
        }
    }
};
