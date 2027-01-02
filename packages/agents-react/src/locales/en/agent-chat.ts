export default {
    transport: {
        notConnected: 'The agents are not reachable',
        closedBeforeAnswer: 'The connection to the agents closed before they answered',
        badReply: 'Could not read the answer from the machine',
        notSent: 'Could not reach the agents. Try again.'
    },
    attachments: {
        rejected: {
            empty: 'Empty file',
            tooLarge: 'Larger than {{size}}',
            tooMany_one: 'At most {{count}} file per message',
            tooMany_other: 'At most {{count}} files per message',
            tooHeavy: 'At most {{size}} in total per message'
        },
        unreadable: 'Could not read {{name}}',
        unreadableThumbnail: 'Could not read the thumbnail',
        named_one: 'Named once in the text',
        named_other: 'Named {{count}} times in the text',
        unnamed: 'Not named in the text',
        times: '{{times}}×',
        mention: 'Name in the text',
        undo: 'Undo',
        draftGone_one: 'A file was not added, because the box has another message now',
        draftGone_other: '{{count}} files were not added, because the box has another message now',
        file: {
            label: 'File {{n}}',
            titled: 'File {{n}}, {{name}}',
            mentionOf: 'Name file {{n}}, {{name}}, in the text',
            removeOf: 'Remove file {{n}}, {{name}}',
            open: 'Open file {{n}}',
            removed: 'Removed file {{n}}',
            removedMany: 'Removed {{count}} files',
            removedNamed_one: 'Removed file {{n}} and its place in the text',
            removedNamed_other: 'Removed file {{n}} and its {{count}} places in the text',
            stillNamed_one: 'File {{n}} is still named once in the text',
            stillNamed_other: 'File {{n}} is still named {{count}} times in the text',
            placeGone_one: 'The file was not added: its place in the text is gone',
            placeGone_other: '{{count}} files were not added: their place in the text is gone'
        },
        image: {
            label: 'Image {{n}}',
            titled: 'Image {{n}}, {{name}}',
            mentionOf: 'Name image {{n}}, {{name}}, in the text',
            removeOf: 'Remove image {{n}}, {{name}}',
            open: 'Open image {{n}}',
            removed: 'Removed image {{n}}',
            removedMany: 'Removed {{count}} images',
            removedNamed_one: 'Removed image {{n}} and its place in the text',
            removedNamed_other: 'Removed image {{n}} and its {{count}} places in the text',
            stillNamed_one: 'Image {{n}} is still named once in the text',
            stillNamed_other: 'Image {{n}} is still named {{count}} times in the text',
            placeGone_one: 'The picture was not added: its place in the text is gone',
            placeGone_other: '{{count}} pictures were not added: their place in the text is gone'
        }
    },
    references: {
        gone: 'Not in this project',
        untitled: 'Untitled'
    },
    fork: {
        refusal: {
            notInConversation: 'This turn is not in the conversation',
            cliCannotFork: 'This agent cannot fork its conversation',
            agentsLoading: 'Wait for the agents to load',
            noConversation: 'Nothing to fork yet. Send a message first.',
            turnRunning: 'Wait for the turn to end',
            originalGone: 'Original no longer in this project'
        },
        point: {
            afterLast: 'After the last turn',
            afterThis: 'After this turn',
            afterTurn: 'After turn {{number}} of {{total}}',
            about: '{{where}}: "{{prompt}}"'
        },
        branch: {
            unnamed: 'Name the branch',
            taken: 'Name already taken'
        },
        pill: {
            label: 'Fork'
        }
    },
    resumeCompaction: {
        title: 'Resume with less context',
        carried: '{{tokens}} tokens from earlier',
        keep: 'Keep full history',
        compact: 'Compact',
        cacheExpired: {
            title: 'Cache expired',
            carried: 'The next message costs {{tokens}} tokens at full price'
        }
    },
    goal: {
        status: {
            active: 'Working toward a goal',
            paused: 'Goal paused',
            blocked: 'Goal blocked',
            'usage-limited': 'Goal stopped on a usage limit',
            'budget-limited': 'Goal used up its token budget',
            complete: 'Goal met',
            unknown: 'Goal in a state this version does not know'
        },
        pill: 'Goal',
        checks_one: '{{count}} check not met yet',
        checks_other: '{{count}} checks not met yet',
        tokens: '{{tokens}} tokens',
        budget: '{{tokens}} of {{budget}} tokens',
        lastCheck: 'Last check: {{check}}',
        pause: 'Pause',
        resume: 'Resume',
        clear: 'Clear',
        failed: 'Could not change goal'
    },
    limit: {
        other: {
            pill: 'Stopped',
            title: 'Stopped on a limit'
        },
        usage: {
            pill: 'Limited',
            pillUntil: 'Limited until {{time}}',
            pillResumes: 'Resumes {{time}}',
            pillReset: 'Limit reset',
            title: 'Stopped on a usage limit',
            resets: 'The limit resets at {{time}}.',
            reset: 'The limit has reset. Send a message to continue.',
            resumes: 'Resumes at {{time}}.'
        },
        overload: {
            pill: 'Overloaded',
            pillRetry: 'Retry {{time}}',
            title: 'Model overloaded',
            sendAgain: 'Send a message to try again.',
            retries: 'Retries at {{time}}.'
        },
        run: {
            usage: 'Hit the usage limit',
            overload: 'Model too busy',
            other: 'Hit a limit',
            recovered_one: '{{count}} request failed, the next one went through',
            recovered_other: '{{count}} requests failed, the next one went through',
            agents_one: '{{count}} sub-agent failed',
            agents_other: '{{count}} sub-agents failed',
            tries_one: '{{count}} try failed',
            tries_other: '{{count}} tries failed',
            requests_one: '{{count}} request failed',
            requests_other: '{{count}} requests failed',
            chat: 'This chat',
            agent: 'Sub-agent',
            request: 'A request',
            failed: 'failed',
            failedAfter: 'failed after {{duration}}',
            requestFailed: 'a request failed',
            requestFailedAfter: 'a request failed after {{duration}}',
            wentOnFor: 'continued for "{{label}}", failed after {{duration}}'
        },
        toggle: 'Resume at reset',
        toggleFailed: 'Could not change Resume at reset',
        machineOff: 'Turned off for this machine. Turn it on in Settings, Agents.',
        continueOn: 'Continue on',
        continueOnAria: 'Continue on {{account}}',
        continueOnTip: 'Resends the turn on {{account}}, the account with the most room left.',
        continueFailed: 'Could not continue on {{account}}',
        chooseAccount: 'Choose another account',
        continueInForkAria: 'Continue on {{account}} in a fork',
        inFork: 'in a fork'
    },
    contextMeter: {
        aria: '{{percent}}% of context used',
        title: 'Context',
        of: '{{used}} of {{window}}',
        used: '{{tokens}} used',
        percentUsed: '{{percent}} used',
        estimate: '≈{{tokens}}',
        pending: 'Size known after the next reply',
        parts: {
            toolOutput: 'Tool output',
            filesRead: 'Files read',
            conversation: 'Conversation',
            system: 'System'
        },
        compactNow: 'Compact now'
    },
    rows: {
        user: {
            heading: 'You',
            showAll: 'Show all',
            showLess: 'Show less',
            quoteGone: 'Quoted reply no longer in this chat.',
            delivery: {
                waiting: 'Waiting for the agent to pick this up',
                unsent: 'Not sent to the agent',
                unsure: 'The agent may not have this message',
                send: 'Send'
            }
        },
        message: {
            heading: 'Message from {{name}}',
            unnamed: 'another node',
            waiting: 'Waiting for the next turn.',
            dropped: 'Expired before the agent read it.',
            limited: 'Messages may not wake this chat again this hour.',
            deliverNow: 'Deliver now',
            deliverPrompt: 'Read the waiting messages and act on them.',
            deliverFailed: 'Could not deliver the messages',
            waits: 'waiting',
            expired: 'expired'
        },
        sent: {
            heading: 'Message to {{name}}',
            to: 'To {{name}}',
            waiting: 'waiting',
            failed: 'not sent',
            showCall: 'Show the call',
            hideCall: 'Hide the call'
        },
        report: {
            heading: 'Report'
        },
        reply: {
            agent: 'Agent'
        },
        thinking: {
            live: 'Thinking…',
            thoughtFor: 'Thought for {{duration}}',
            stoppedFor: 'Stopped thinking after {{duration}}',
            stoppedAfter: 'stopped after {{duration}}'
        },
        unknown: {
            item: 'Update the app to see this.',
            request: 'Answer this on the machine, or update the app to answer here.'
        },
        note: {
            hide: 'Hide',
            show: 'Show',
            openFork: 'Open fork',
            openWaiting: 'Open to answer',
            logIn: 'Log in'
        },
        compaction: {
            plain: 'Context compacted',
            from: 'Context compacted from {{tokens}} tokens',
            to: 'Context compacted to {{tokens}} tokens',
            fromTo: 'Context compacted from {{from}} to {{to}} tokens',
            summary: 'Everything above reaches the agent only as a summary'
        },
        selectionSwitch: {
            label: '{{from}} switched to {{to}}',
            summary: 'The model or reasoning effort changed before this turn'
        },
        approval: {
            allow: 'Allowed',
            'allow-always': 'Always allowed',
            deny: 'denied',
            cancelled: 'no longer needed'
        },
        question: {
            notAnswered: 'not answered',
            dismissed: 'dismissed'
        },
        secret: {
            saved: 'saved',
            declined: 'declined',
            'timed-out': 'not answered in time',
            cancelled: 'no longer needed'
        },
        subagent: {
            task: 'Task',
            label: 'Sub-agent',
            background: 'background',
            failedIn: 'failed after {{duration}}',
            nothingYet: 'Nothing to show yet.',
            truncated: 'Only the start is kept.',
            openChat: 'Open chat'
        },
        todos: {
            title: 'To-do',
            progress: '{{done}} of {{total}}',
            done_one: '{{count}} done',
            done_other: '{{count}} done',
            more_one: '{{count}} more',
            more_other: '{{count}} more',
            state: {
                open: 'To do',
                active: 'In progress',
                paused: 'Stopped here',
                done: 'Done'
            }
        },
        task: {
            waiting: 'waiting for you',
            paused: 'paused',
            pausedUntil: 'paused until {{time}}',
            cancelled: 'canceled',
            waitsThere: 'It waits for an answer in its own chat.'
        },
        workflow: {
            notStarted: 'not started',
            waiting: 'waiting',
            stopped: 'stopped',
            stalled: 'no progress for 5 minutes',
            running: 'Workflow running',
            done: 'Workflow done',
            failed: 'Workflow failed',
            agents_one: '{{count}} agent',
            agents_other: '{{count}} agents',
            title: 'Workflow',
            phase: '{{phase}}, {{done}} of {{total}}',
            settled: '{{done}} of {{total}}',
            stalledHint: 'It is still running, and you can stop it.'
        }
    },
    work: {
        tools: {
            agent: 'Agent',
            command: 'Command',
            edit: 'Edit',
            fetch: 'Fetch',
            plan: 'Plan',
            read: 'Read',
            search: 'Search',
            skill: 'Skill',
            webSearch: 'Web search',
            workflow: 'Workflow',
            write: 'Write'
        },
        moreCharacters_one: '[{{count}} more character]',
        moreCharacters_other: '[{{count}} more characters]',
        diffLabel: 'Changes in {{path}}',
        showDiff: 'Show diff',
        loadingDiff: 'Loading diff',
        diffUnavailable: 'Could not load this diff',
        failed: 'failed',
        awaitingApproval: 'waiting for you',
        forksAfter_one: '{{count}} fork after this turn',
        forksAfter_other: '{{count}} forks after this turn',
        omitted: {
            binary: 'Binary file, no diff',
            tooLarge: 'Too large to show'
        },
        changedFiles_one: '{{count}} file changed',
        changedFiles_other: '{{count}} files changed',
        baseMoved: 'The branch moved from {{from}} to {{to}} this turn. Changes that came in with it count too.',
        edits_one: '{{count}} edit',
        edits_other: '{{count}} edits',
        thinkingTokens: 'thinking, ~{{tokens}} tokens',
        exitCode: 'Exit code {{code}}',
        alsoRan: '+ {{programs}}',
        heredoc: 'heredoc',
        moreRuns_one: '+{{count}}',
        moreRuns_other: '+{{count}}',
        showFullOutput: 'Show full output',
        showFullDiff: 'Show full diff',
        wholeSize: '{{size}} in total',
        fullOutputFailed: 'Could not load the full output',
        fullDiffFailed: 'Could not load the full diff',
        retry: 'Try again',
        exit: 'exit {{code}}',
        interrupted: 'interrupted',
        changedFilesAtLeast_one: '{{count}}+ files changed',
        changedFilesAtLeast_other: '{{count}}+ files changed',
        branchMoved: 'the branch moved'
    },
    timeline: {
        welcome: {
            morning: 'Good morning',
            afternoon: 'Good afternoon',
            evening: 'Good evening',
            night: 'Still up?'
        },
        empty: {
            ready: '{{model}} is ready',
            task: 'Ask a question or give it a task.',
            ask: 'Ask anything.',
            canRead: 'It can read'
        },
        loading: 'Loading conversation',
        loadingEarlier: 'Loading earlier messages',
        earlierFailed: 'Could not load earlier messages',
        stripFailed: 'Could not show the messages',
        cardFailed: 'Could not show this card',
        actions: {
            label: 'Message actions',
            copied: 'Copied'
        },
        menu: {
            copyMessage: 'Copy message',
            copyCode: 'Copy code',
            copyMarkdown: 'Copy as Markdown',
            forkFromHere: 'Fork from here',
            openInPreview: 'Open in preview',
            openLink: 'Open link',
            copyLink: 'Copy link',
            copyTable: 'Copy table',
            download: 'Download'
        }
    },
    group: {
        failed_one: '{{count}} failed',
        failed_other: '{{count}} failed',
        running_one: '{{count}} running',
        running_other: '{{count}} running',
        tools: {
            Read_one: '{{count}} file',
            Read_other: '{{count}} files',
            NotebookEdit_one: '{{count}} notebook edited',
            NotebookEdit_other: '{{count}} notebooks edited',
            Bash_one: '{{count}} command',
            Bash_other: '{{count}} commands',
            Grep_one: '{{count}} search',
            Grep_other: '{{count}} searches',
            WebFetch_one: '{{count}} page',
            WebFetch_other: '{{count}} pages',
            Agent_one: '{{count}} sub-agent',
            Agent_other: '{{count}} sub-agents',
            Skill_one: '{{count}} skill',
            Skill_other: '{{count}} skills',
            TodoWrite_one: '{{count}} plan update',
            TodoWrite_other: '{{count}} plan updates'
        },
        edited_one: '{{count}} file edited',
        edited_other: '{{count}} files edited',
        toolCalls_one: '{{count}} tool',
        toolCalls_other: '{{count}} tools',
        images_one: '{{count}} image',
        images_other: '{{count}} images',
        background_one: '{{count}} in the background',
        background_other: '{{count}} in the background'
    },
    turn: {
        wokenByTask_one: 'Continued, {{count}} task is done',
        wokenByTask_other: 'Continued, {{count}} tasks are done',
        wokenByMessage_one: 'Continued after a message',
        wokenByMessage_other: 'Continued after {{count}} messages',
        subagentFinished: 'Continued, "{{label}}" is done',
        subagentFailed: 'Continued, "{{label}}" failed',
        backgroundFinished: 'Continued, {{label}}',
        continued: 'Continued by itself',
        stopped: 'Stopped after {{duration}}',
        youStopped: 'Stopped by you after {{duration}}',
        failed: 'Failed after {{duration}}',
        worked: 'Worked, {{duration}}',
        working: 'Working, {{elapsed}}',
        waiting: 'Waiting for you, {{elapsed}}',
        wokenByWakeup: 'Continued at a scheduled wake-up',
        counts: {
            steps_one: '{{count}} step',
            steps_other: '{{count}} steps',
            thoughts_one: '{{count}} thought',
            thoughts_other: '{{count}} thoughts',
            questions_one: '{{count}} question',
            questions_other: '{{count}} questions',
            subagents_one: '{{count}} sub-agent',
            subagents_other: '{{count}} sub-agents',
            tasks_one: '{{count}} task',
            tasks_other: '{{count}} tasks',
            messages_one: '{{count}} message',
            messages_other: '{{count}} messages',
            errors_one: '{{count}} error',
            errors_other: '{{count}} errors'
        }
    },
    composer: {
        slotFailed: 'Could not show this control',
        inputLabel: 'Message',
        menu: {
            commands: 'Commands',
            skills: 'Skills',
            mentions: 'Mentions',
            references: 'Views and nodes'
        },
        held: {
            question: 'Question waiting. Opens when you pause typing.',
            approval: 'Approval waiting. Opens when you pause typing.',
            show: 'Show now'
        },
        commands: {
            model: 'Switch model',
            compact: 'Compact context',
            clear: 'Start a new context',
            goal: 'Work until a goal is met',
            skill: 'Skill',
            cli: '{{cli}} command',
            anyCli: 'CLI'
        },
        notice: {
            effort: 'Reasoning set to {{effort}}',
            effortHighest: '{{effort}} is the most reasoning {{model}} takes',
            effortLowest: '{{effort}} is the least reasoning {{model}} takes',
            noEffort: '{{model}} takes no reasoning effort',
            clearFailed: 'Could not clear thread',
            stashChatsDropped_one: 'Left out 1 chat from another project',
            stashChatsDropped_other: 'Left out {{count}} chats from other projects',
            compactFailed: 'Could not compact context',
            expandFailed: 'Could not fill in /{{name}}',
            noAttachments: '{{agent}} takes no attachments',
            thisAgent: 'This agent',
            rejected: '{{name}}: {{reason}}',
            queuedDoesNotFit: '{{name}} does not fit beside this draft ({{reason}}). The message stays queued.',
            thatFile: 'That file',
            unreadable: 'Could not read that file',
            draftUnstored: 'No room to save this draft. You lose it when you reload or close this window.',
            filesUnstored_one: 'No room to save this file. You lose it when you reload or close this window.',
            filesUnstored_other: 'No room to save these files. You lose them when you reload or close this window.',
            notSent: 'Not sent. Your message is back in the box.',
            notSentHeld: 'Not sent. Its files do not fit beside the ones added since.',
            notSentWaits: 'Not sent. Your message waits here until you put it back.',
            maybeSent: 'This message may already be sent. Check the conversation before you put it back.',
            maybeQueued: 'This message may still be in the queue. Check the queue before you put it back.',
            queuedNotSavable: 'A queued message cannot be saved right now. Your change stays here.',
            offeredUnderEdit: 'Added to your draft, not to this queued message.',
            heldWaits: 'This message waits here until you put it back.',
            heldDoesNotFit: 'This message waits here, because its files do not fit with the ones in the box.',
            heldWhileEditing: 'A message waits here until you are done with the queued one.',
            restoreDoesNotFit_one: 'Take 1 file out first to put the message back',
            restoreDoesNotFit_other: 'Take {{count}} files out first to put the message back'
        },
        restore: 'Put back',
        placeholder: {
            disconnected: 'Not connected to the machine',
            lead: 'Ask anything',
            joiner: ', or',
            commands: 'commands',
            files: 'files',
            references: 'views',
            skills: 'skills',
            readOnly: 'Go back to the main agent to write',
            suggestion: 'to fill in'
        },
        jumpToEnd: 'Jump to end',
        mentions: {
            here: 'Files in this folder',
            files: 'Files',
            noMatch: 'No files match',
            empty: 'No files here',
            failed: 'Could not search files',
            models: 'Models',
            accounts: 'Accounts'
        },
        references: {
            canvas: 'On this canvas',
            views: 'Views',
            output: 'Output',
            noMatch: 'Nothing matches',
            currentProject: 'This project',
            kinds: {
                canvas: 'canvas',
                chat: 'chat',
                terminal: 'terminal',
                note: 'note',
                text: 'text',
                drawing: 'drawing',
                diagram: 'diagram',
                browser: 'browser',
                device: 'device',
                file: 'file',
                database: 'table'
            }
        },
        queue: {
            attachments_one: '{{count}} attachment',
            attachments_other: '{{count}} attachments',
            alreadySent: 'Already sent',
            editFailed: 'Could not edit message',
            removeFailed: 'Could not remove message',
            sendNowFailed: 'Could not send message',
            editing: 'Editing a task. Escape cancels.',
            sendNow: 'Send now',
            paused: 'Queue paused. Send a message or choose Send now.',
            heldBy: 'Waiting for {{command}} to end',
            heldByWork: 'Waiting for work in the background to end'
        },
        tasks: {
            title: 'Tasks',
            progress: '{{number}} of {{total}}',
            waiting_one: '{{number}} waiting',
            waiting_other: '{{number}} waiting',
            next: 'Next: {{task}}',
            pause: 'Stop after this task',
            resume: 'Continue with the list',
            stopsAfter: 'Stops after this task',
            paused: 'Paused',
            asked: 'Task {{number}} ended with a question. The list waits for your answer.',
            askedNow: 'The agent ended with a question. The list waits for your answer.',
            goOn: 'Continue with task {{number}}',
            move: 'Move task {{number}}',
            moveHint: 'Drag to reorder, or press Option or Alt with an arrow key',
            moveUp: 'Move up',
            moveDown: 'Move down',
            moved: 'Moved to place {{number}} of {{total}}',
            sendNowOf: 'Send task {{number}} now',
            editOf: 'Edit task {{number}}',
            removeOf: 'Remove task {{number}}',
            moreFiles: '+{{number}}',
            moveFailed: 'Could not move the task',
            pauseFailed: 'Could not pause the list',
            resumeFailed: 'Could not continue with the list',
            state: {
                running: 'Task {{number}}, running',
                done: 'Task {{number}}, done',
                asked: 'Task {{number}}, ended with a question',
                stopped: 'Task {{number}}, stopped',
                failed: 'Task {{number}}, failed'
            }
        },
        quote: {
            add: 'Quote',
            perPoint: 'Reply per point',
            goToSource: 'Go to reply',
            noneAnswered: 'No point has an answer yet. Send again to send them as they are.',
            unanswered_one: '1 point has no answer. Send again to leave it out.',
            unanswered_other: '{{count}} points have no answer. Send again to leave them out.',
            show: 'Show'
        },
        plus: {
            label: 'Add to the message',
            attach: 'Attach files…',
            stash: 'Stash this prompt',
            mention: 'Mention a file',
            reference: 'Reference a view or node',
            skill: 'Use a skill',
            commands: 'Commands'
        },
        status: {
            label: 'Where this chat works'
        },
        tooLong: 'characters, too long to send',
        stop: 'Stop. Shift-click stops sub-agents too',
        continue: 'Continue',
        continueHint: 'Continue the stopped turn',
        continueUnsure: 'Continue may already be sent. Check the conversation before you try again.',
        send: 'Send',
        sendTo: {
            agent: 'Send',
            agentOrList: 'Send. Hold Option or Alt to add it to the list.',
            answer: 'Answer',
            answerOrList: 'Answer. Hold Option or Alt to add it to the list.',
            list: 'Add to the list',
            listOrAgent: 'Add to the list. Hold Option or Alt to send it now.',
            steer: 'Steer now',
            steerOrList: 'Steer now. Hold Option or Alt to add it to the list.'
        },
        save: 'Save',
        clear: {
            title: 'Clear thread?',
            description: 'A turn is running.',
            confirm: 'Stop and clear'
        },
        waitingBelow: 'Answer below'
    },
    activity: {
        subagents_one: '{{count}} sub-agent',
        subagents_other: '{{count}} sub-agents',
        shells_one: '{{count}} shell',
        shells_other: '{{count}} shells',
        monitors_one: '{{count}} monitor',
        monitors_other: '{{count}} monitors',
        pausedUntil: 'paused until {{time}}',
        progress: '{{done}} of {{total}} sub-agents done',
        workflow: 'Workflow',
        workflows_one: '{{count}} workflow',
        workflows_other: '{{count}} workflows',
        workflowProgress: '{{name}} · {{done}}/{{total}}',
        workflowStalled: '{{name}} · no progress',
        needsYou_one: '{{count}} needs you',
        needsYou_other: '{{count}} need you',
        took: {
            done: 'done in {{duration}}',
            failed: 'failed after {{duration}}',
            cancelled: 'canceled after {{duration}}'
        },
        shell: 'Shell',
        monitor: 'Monitor',
        other: 'Background task',
        others_one: '{{count}} background task',
        others_other: '{{count}} background tasks',
        wakeup: 'Scheduled wakeup',
        wakeups_one: '{{count}} scheduled wakeup',
        wakeups_other: '{{count}} scheduled wakeups',
        wakesAt: 'wakes at {{time}}',
        stop: 'Stop',
        stopFailed: 'Could not stop task',
        open: 'Show output of {{name}}'
    },
    backgroundCommand: {
        back: 'Back',
        copy: 'Copy command',
        ended: 'ended',
        empty: 'No output yet',
        tail: 'Showing the last {{shown}} of {{total}}'
    },
    waitingOn: {
        needsYou_one: 'A sub-agent needs you',
        needsYou_other: '{{count}} sub-agents need you',
        queue: 'A message waits for {{command}}',
        queueWork: 'A message waits for work in the background',
        paused: 'A sub-agent is paused',
        pausedUntil: 'A sub-agent is paused until {{time}}',
        command: '{{command}} · {{age}}',
        background: 'Working in the background',
        subagents_one: '{{count}} sub-agent in the background',
        subagents_other: '{{count}} sub-agents in the background',
        workflows_one: '{{count}} workflow',
        workflows_other: '{{count}} workflows'
    },
    subagents: {
        stop: {
            task: 'Stop task',
            native: 'Stop sub-agent',
            mark: 'Mark as stopped. It may keep working until the chat stops.'
        },
        stale: 'This sub-agent is no longer running.',
        title: 'Sub-agents',
        backToMain: 'Back to main agent',
        loading: 'Loading conversation…',
        working: 'Working…',
        unsupported: 'Update the app on this machine to read sub-agents.',
        unreadable: 'Could not read conversation.',
        noAnswer: 'The machine did not answer',
        stopFailed: 'Could not stop sub-agent',
        info: {
            label: 'About this sub-agent'
        }
    },
    modes: {
        supervised: {
            label: 'Supervised',
            hint: 'Asks before commands and file changes',
            short: 'Ask'
        },
        'auto-accept-edits': {
            label: 'Auto-accept edits',
            hint: 'File edits go through, commands still ask',
            short: 'Edits'
        },
        auto: {
            label: 'Auto',
            hint: 'Reviews routine actions itself',
            short: 'Auto'
        },
        'full-access': {
            label: 'Full access',
            hint: 'Never asks for approval',
            short: 'Full access'
        },
        unknown: {
            label: 'Set on the machine',
            short: 'On the machine'
        }
    },
    pickers: {
        settings: {
            title: 'Model and permissions'
        },
        model: {
            choose: 'Choose model',
            search: 'Search models',
            noProvider: 'No chat provider installed',
            noMatch: 'No models match',
            allGroup_one: 'Models ({{count}})',
            allGroup_other: 'Models ({{count}})',
            legacyGroup_one: 'Legacy models ({{count}})',
            legacyGroup_other: 'Legacy models ({{count}})',
            legacy: 'Legacy',
            tools: 'Can use tools',
            requires: 'Requires {{cli}} {{version}} or later on {{machine}}',
            requiresHere: 'Requires {{cli}} {{version}} or later',
            providerSettings: 'Provider settings',
            star: 'Add to favorites',
            unstar: 'Remove from favorites'
        },
        stash: {
            title: 'Stashed prompts',
            noText: 'No text',
            files_one: '{{count}} file, not kept',
            files_other: '{{count}} files, not kept',
            chats_one: '{{count}} chat attached',
            chats_other: '{{count}} chats attached'
        },
        mode: {
            label: 'Permissions',
            effective: 'Running with {{effective}}. You selected {{requested}}.'
        },
        account: {
            label: 'Account',
            default: 'Default account',
            manage: 'Manage accounts…',
            forkToSwitch: '{{account}} cannot open this conversation. Fork the chat to continue on {{account}}.'
        }
    },
    scrubber: {
        strip: 'Messages',
        tasks: 'Tasks'
    },
    chatList: {
        label: 'Chats',
        none: 'No chats yet',
        noneOpen: 'No open chats',
        actions: 'Actions for {{title}}',
        archive: 'Archived',
        archived: 'Archived ({{total}})',
        day: {
            today: 'Today',
            yesterday: 'Yesterday',
            thisWeek: 'This week',
            earlier: 'Earlier'
        },
        state: {
            'needs-you': 'Needs you',
            failed: 'Failed',
            paused: 'Paused',
            working: 'Working'
        }
    },
    bookmarks: {
        menu: 'Bookmarks',
        add: 'Bookmark message',
        rename: 'Rename bookmark',
        remove: 'Remove bookmark',
        unnamed: 'Bookmark',
        nameLabel: 'Bookmark name',
        namePlaceholder: 'Optional',
        removed: 'Bookmark removed',
        addFailed: 'Could not add bookmark',
        renameFailed: 'Could not rename bookmark',
        removeFailed: 'Could not remove bookmark'
    },
    visuals: {
        actions: 'Actions for {{title}}',
        expand: 'Open large',
        more: 'More actions',
        remove: 'Remove visual',
        removeTitle: 'Remove visual?',
        removeDescription: 'Deletes {{title}} from the chat. This cannot be undone.',
        removeFailed: 'Could not remove visual',
        loading: 'Loading {{title}}',
        failed: 'Could not load {{title}}',
        renderFailed: 'Could not show this visual'
    },
    image: {
        copy: 'Copy image',
        copied: 'Copied',
        copyFailed: 'Could not copy the image',
        zoomIn: 'Zoom in',
        zoomOut: 'Zoom out',
        reset: 'Reset',
        previous: 'Previous image',
        next: 'Next image',
        position: '{{index}} of {{count}}'
    },
    generatedImage: {
        label: 'Image',
        generating: 'Make an image',
        empty: 'Image is empty',
        notImage: 'Not an image',
        tooLarge: 'Larger than {{size}}',
        dimensions: '{{width}} by {{height}}',
        transparent: 'transparent',
        actions: 'Image actions',
        more: 'More actions',
        copyPrompt: 'Copy prompt',
        open: 'Open',
        openLarge: 'Open large',
        save: 'Save to project…',
        saved: 'Saved',
        savedTo: 'Saved to <file>{{path}}</file>',
        renderFailed: 'Could not show this image'
    },
    account: {
        pill: '{{provider}} account {{account}}'
    },
    common: {
        action: {
            close: 'Close',
            copy: 'Copy',
            delete: 'Delete',
            dismiss: 'Dismiss',
            edit: 'Edit',
            open: 'Open',
            remove: 'Remove',
            selectAll: 'Select all',
            undo: 'Undo'
        },
        status: {
            running: 'running',
            paused: 'paused',
            done: 'done',
            failed: 'failed',
            cancelled: 'canceled'
        }
    },
    code: {
        actions: 'Code actions',
        copyFailed: 'Could not copy code.',
        mermaid: {
            diagram: 'Diagram',
            copyPng: 'Copy as PNG',
            copySvg: 'Copy as SVG',
            showSource: 'Show source',
            showDiagram: 'Show diagram',
            failed: 'Could not show diagram. Showing its source.',
            crashed: 'Could not show this diagram'
        }
    },
    blocks: {
        label: 'Interactive block',
        head: {
            alternatives_one: '{{count}} option considered',
            alternatives_other: '{{count}} options compared',
            changes_one: '{{count}} file changed',
            changes_other: '{{count}} files changed',
            compare: 'Before and after',
            checks: 'Checked',
            findings_one: '{{count}} finding',
            findings_other: '{{count}} findings'
        },
        progress: {
            label: 'Progress',
            of: '{{value}} of {{max}}'
        },
        step: {
            done: 'Done',
            running: 'Running',
            pending: 'Waiting',
            failed: 'Failed',
            skipped: 'Skipped',
            until: 'Done when {{until}}',
            count: '{{done}} of {{total}} done'
        },
        checks: {
            done_one: '{{count}} done',
            done_other: '{{count}} done',
            open_one: '{{count}} not done',
            open_other: '{{count}} not done',
            left: 'Not done',
            yes: 'Done:',
            no: 'Not done:'
        },
        findings: {
            state: {
                confirmed: 'Confirmed',
                unexplained: 'Unexplained',
                accepted: 'Left as is',
                fixed: 'Fixed'
            },
            tally: {
                unexplained_one: '{{count}} unexplained',
                unexplained_other: '{{count}} unexplained',
                fixed_one: '{{count}} fixed',
                fixed_other: '{{count}} fixed'
            },
            fix: 'Fix',
            where: 'Where',
            size: 'Size'
        },
        countdown: {
            days_one: '{{count}} day left',
            days_other: '{{count}} days left',
            hours_one: '{{count}} hour left',
            hours_other: '{{count}} hours left',
            minutes_one: '{{count}} minute left',
            minutes_other: '{{count}} minutes left',
            today: 'Today',
            passed: 'Passed',
            course: 'Progress of the period'
        },
        run: {
            planned: 'Planned',
            running: 'Running',
            done: 'Done',
            failed: 'Failed',
            paused: 'Paused'
        },
        playing: {
            paused: 'Paused',
            left: '{{time}} left'
        },
        timeline: {
            today: 'Today',
            yesterday: 'Yesterday'
        },
        weather: {
            clear: 'Clear',
            partly: 'Partly cloudy',
            cloudy: 'Cloudy',
            fog: 'Fog',
            drizzle: 'Drizzle',
            rain: 'Rain',
            snow: 'Snow',
            thunder: 'Thunder',
            wind: 'Windy'
        },
        shifts: {
            before: 'before',
            after: 'after',
            pair: 'from {{before}} to {{after}}'
        },
        event: {
            tone: {
                neutral: 'Neutral',
                info: 'Info',
                success: 'Success',
                warning: 'Warning',
                danger: 'Danger'
            }
        },
        stat: {
            change: '{{change}} from {{previous}}',
            was: 'was {{previous}}',
            trend: 'Trend from {{first}} to {{last}}'
        },
        node: {
            status: {
                running: 'Running',
                needsYou: 'Needs you',
                done: 'Done'
            }
        },
        meter: {
            label: 'Meter',
            reading: '{{value}} of {{max}}',
            limit: 'of {{max}}',
            mark: 'mark at {{mark}}'
        },
        parts: {
            label: 'Parts of the whole',
            part: '{{label}}: {{value}}, {{share}}'
        },
        table: {
            label: 'Table of {{columns}}',
            showAll: 'Show all {{total}} rows',
            yes: 'Yes',
            partly: 'Partly',
            no: 'No'
        },
        changes: {
            label_one: '{{count}} changed file',
            label_other: '{{count}} changed files',
            added_one: '{{count}} line added',
            added_other: '{{count}} lines added',
            removed_one: '{{count}} line removed',
            removed_other: '{{count}} lines removed',
            state: {
                added: 'New',
                modified: 'Changed',
                deleted: 'Deleted',
                renamed: 'Renamed'
            }
        },
        diff: {
            label: 'Changes in {{path}}',
            unchanged: 'No changes',
            partial: 'Only the first lines are shown.',
            showAll: 'Open the whole diff',
            unavailable: 'Could not read this diff'
        },
        alternatives: {
            label_one: '{{count}} option',
            label_other: '{{count}} options',
            recommended: 'Recommended',
            pros_one: '{{count}} for',
            pros_other: '{{count}} for',
            cons_one: '{{count}} against',
            cons_other: '{{count}} against',
            pro: 'For:',
            con: 'Against:'
        },
        tree: {
            label: 'Tree'
        },
        numberField: {
            between: 'A number from {{min}} to {{max}}',
            atLeast: 'A number of at least {{min}}',
            atMost: 'A number of at most {{max}}',
            number: 'A number'
        },
        chart: {
            values: 'Values',
            summary: '{{count}} values, highest {{label}} at {{value}}',
            summarySeries: '{{count}} categories, highest {{series}} for {{label}} at {{value}}',
            now: 'now',
            below: 'Below {{target}}',
            above: 'Above {{target}}',
            withTarget: '{{summary}}, with a line at {{target}}',
            rowsLeftOut: 'Showing {{shown}} of {{total}} rows.',
            seriesLeftOut_one: '{{series}} not shown.',
            seriesLeftOut_other: '{{series}} not shown.',
            sideBySide: 'Negative values cannot stack. Series shown side by side.',
            showValues: 'Show all values',
            hideValues: 'Hide values'
        },
        gallery: {
            label_one: '{{count}} image',
            label_other: '{{count}} images'
        },
        compare: {
            label: 'Compare {{before}} and {{after}}',
            before: 'Before',
            after: 'After',
            missing: 'One image missing'
        },
        image: {
            label: 'Image',
            unavailable: 'Image unavailable'
        },
        model: {
            label: '3D model',
            unavailable: 'Model unavailable',
            crashed: 'Could not show this model'
        },
        sources: 'Sources',
        citation: 'Source {{number}}: {{title}}',
        outsideProject: 'Outside the project, shown as text',
        textField: {
            count: '{{used}} of {{max}} characters'
        },
        options: 'Options',
        choices: 'Choices',
        checklist: 'Checklist',
        choice: {
            waiting: 'Available when the reply is done',
            reading: 'Available once the live data is read',
            unavailable: 'Not available',
            sent: 'Sent',
            queued: 'Queued',
            failed: 'Could not send. Try again.',
            ready: 'Choices are ready'
        },
        answered: 'Answered with "{{label}}"',
        chose: 'Chose "{{label}}"',
        choseOlder: 'Chose "{{label}}" on the reply of {{time}}',
        notes_one: '{{count}} note',
        notes_other: '{{count}} notes',
        shownAsText: 'Shown as text',
        partsAsText_one: 'One part shown as text',
        partsAsText_other: '{{count}} parts shown as text',
        unknownComponent: 'This version cannot show {{component}}',
        renderFailed: 'Could not show this part',
        unreadable: 'Could not read block',
        openFailed: 'Could not open this link',
        live: {
            read: 'Read at {{time}}',
            readFrom: 'Read at {{time}} from {{sources}}',
            kept: 'Last read at {{time}}.',
            sources: 'Reads {{sources}}',
            failed: 'Could not read {{source}}.',
            refused: 'Not allowed to read {{source}}',
            notRead: 'Not read',
            reasons: {
                'access-unavailable': 'The chat that made this no longer has access.',
                'block-stale': 'This block changed since it was drawn.',
                busy: 'Too many live blocks are reading at once.',
                'diffs-unsupported': 'The machine does not show diffs in blocks.',
                'link-unchecked': 'This link has to be checked again.',
                'link-unsupported': 'The machine cannot open this link.',
                'links-unsupported': 'The machine does not open links from blocks.',
                'no-unique-match': 'No single match for that name.',
                'outside-project': "Outside the agent's project.",
                'query-undeclared': 'This block does not read that source.',
                'refresh-limit': 'This source reads at most once every ten seconds.',
                'result-too-large': 'Result too large.',
                'snapshot-too-large': 'The first readings were too large to keep.',
                'source-unregistered': 'The machine does not know this source.',
                'stale-read': 'Read the source again before you choose.',
                'target-unavailable': 'Target no longer available.',
                'timed-out': 'The source took too long to answer.',
                unreadable: 'Could not read the source.'
            }
        }
    },
    modelOptions: {
        effort: {
            label: 'Reasoning',
            choices: {
                low: 'Low',
                medium: 'Medium',
                high: 'High',
                xhigh: 'Extra high',
                max: 'Max'
            }
        },
        contextWindow: { label: 'Context window' },
        fastMode: { label: 'Fast mode' },
        thinking: { label: 'Thinking' },
        serviceTier: { label: 'Priority' }
    },
    readingWidth: {
        label: 'Reading width',
        narrow: {
            label: 'Narrow',
            hint: 'Short, easy lines.'
        },
        comfortable: {
            label: 'Comfortable',
            hint: 'About 90 characters per line.'
        },
        full: {
            label: 'Full',
            hint: 'As wide as the view.'
        }
    },
    sendKey: {
        label: 'Send with',
        enter: {
            label: 'Enter',
            hint: 'Enter sends and Shift+Enter adds a line.'
        },
        'mod-enter-multiline': {
            label: 'Enter, {{mod}}+Enter for more lines',
            hint: 'Enter sends one line. With more lines, Enter adds a line and {{mod}}+Enter sends.'
        },
        'mod-enter': {
            label: '{{mod}}+Enter',
            hint: 'Enter adds a line and {{mod}}+Enter sends.'
        }
    }
};
