import { expect, test } from 'bun:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const WHEEL_PX = 120;
const WHEELS = 40;
const PICTURE_DELAY_MS = 60;

const source = (path: string): string => JSON.stringify(join(import.meta.dir, path));

test('a picture that loads out of view leaves the text a person scrolls past where it is', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'adecore-timeline-scroll-'));
    const theme = await readFile(join(import.meta.dir, '../theme.css'), 'utf8');
    const entry = join(directory, 'entry.ts');

    await writeFile(
        entry,
        `
        import { createElement } from ${source('../../../../node_modules/react')};
        import { createRoot } from ${source('../../../../node_modules/react-dom/client')};
        import { compileUi } from ${source('../../../intelligent-ui/src/index.ts')};
        import { ChatHostProvider } from ${source('../host/host.ts')};
        import { ChatScopeContext } from ${source('../scope.ts')};
        import { useChats } from ${source('../state/chats.ts')};
        import { Timeline } from ${source('ui/Timeline.tsx')};
        const items = [];
        for (let turn = 0; turn < 60; turn += 1) {
            const id = 'reply' + turn;
            const text = 'Before. ' + 'word '.repeat(80) + '\\n\\n\`\`\`ui\\n<Image attachment="' + turn + '" alt="Picture"/>\\n\`\`\`\\n\\nAfter. ' + 'word '.repeat(40);
            items.push({ id: 'ask' + turn, kind: 'user', createdAt: turn, turnId: null, text: 'Question ' + turn });
            items.push({ id, kind: 'assistant', createdAt: turn, turnId: null, text, streaming: false, ui: compileUi(text, { id, final: true }) });
        }
        const info = {
            chatId: 'chat', provider: 'claude', cwd: '/', agentSessionId: 'session', model: null, selection: { model: 'claude-sonnet-5', options: {} },
            runtimeMode: 'full-access', status: 'idle', running: true, activeTurnId: null, slashCommands: [],
            usage: { contextTokens: 0, contextWindow: 200000, costUsd: 0, turns: 0 }, createdAt: 0
        };
        const scope = {
            id: 'test', keyOf: id => 'test/' + id, owns: () => true, chats: {},
            transport: { status: 'open', request: async () => ({}), on: () => () => {}, subscribeStatus: () => () => {} }
        };
        const host = { attachments: { useUrl: (scopeId, chatId, id) => ({ url: '/picture/' + id, failure: null }) } };
        useChats.getState().reset('test/chat', info, items, { history: { start: 0, cursor: null }, pending: [] });
        createRoot(document.getElementById('mount')).render(
            createElement(ChatHostProvider, { host }, createElement(ChatScopeContext.Provider, { value: scope }, createElement(Timeline, { chatId: 'chat' })))
        );
        const texts = () => new Map([...document.querySelectorAll('[data-index] p')].map(text => [text, text.getBoundingClientRect().top]));
        const inView = () => new Map([...texts()].filter(([, top]) => top > 0 && top < 600));
        window.ready = () => document.querySelectorAll('[data-index] img').length > 0;
        window.moved = 0;
        let last = new Map();
        const follow = () => {
            const now = texts();
            const moves = [...last].filter(([text]) => now.has(text)).map(([text, top]) => now.get(text) - top);
            window.moved += moves.sort((left, right) => Math.abs(right) - Math.abs(left))[0] ?? 0;
            last = inView();
            requestAnimationFrame(follow);
        };
        requestAnimationFrame(follow);
    `
    );

    const build = await Bun.build({ entrypoints: [entry], target: 'browser', conditions: ['source'] });
    expect(build.success).toBe(true);
    const script = await build.outputs[0]!.text();

    const server = Bun.serve({
        hostname: '127.0.0.1',
        port: 0,
        async fetch(request) {
            const path = new URL(request.url).pathname;

            if (path === '/entry.js') {
                return new Response(script, { headers: { 'Content-Type': 'text/javascript' } });
            }

            if (path.startsWith('/picture/')) {
                await Bun.sleep(PICTURE_DELAY_MS);

                return new Response('<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="800"/>', {
                    headers: { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'no-store' }
                });
            }

            return new Response(
                `<!doctype html><style>${theme}</style><style>*{box-sizing:border-box}body{margin:0}#mount,#mount>div{display:flex;flex-direction:column}#mount{height:600px;width:800px}.grow{flex-grow:1}.min-h-0{min-height:0}.relative{position:relative}.absolute{position:absolute}.inset-0{inset:0}.inset-x-0{left:0;right:0}.top-0{top:0}.flex{display:flex}.flex-col{flex-direction:column}.shrink-0{flex-shrink:0}.w-full{width:100%}.size-full{width:100%;height:100%}.chat-scroll{height:600px;overflow-y:auto}.sr-only{position:absolute;width:1px;height:1px;overflow:hidden}.max-h-70{max-height:280px}.max-w-full{max-width:100%}button svg{width:16px;height:16px}</style>
                <div id="mount"></div><script type="module" src="/entry.js"></script>`,
                { headers: { 'Content-Type': 'text/html' } }
            );
        }
    });

    const view = new Bun.WebView({ backend: { type: 'chrome', url: false }, headless: true, dataStore: { directory: join(directory, 'profile') } });

    // The text moves by what the wheel turned and no more, however many pictures came in on the way.
    const scroll = async (deltaY: number): Promise<number> => {
        await view.evaluate('window.moved = 0');

        for (let i = 0; i < WHEELS; i += 1) {
            await view.cdp('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 400, y: 300, deltaX: 0, deltaY });
            await Bun.sleep(40);
        }

        await Bun.sleep(500);

        return view.evaluate<number>('window.moved');
    };

    try {
        await view.navigate(`http://127.0.0.1:${server.port}`);
        await view.resize(800, 600);

        while (!(await view.evaluate<boolean>('window.ready?.() === true'))) {
            await Bun.sleep(20);
        }

        await Bun.sleep(500);
        expect(await scroll(-WHEEL_PX)).toBeCloseTo(WHEELS * WHEEL_PX, 0);
        expect(await scroll(WHEEL_PX)).toBeCloseTo(-WHEELS * WHEEL_PX, 0);
        expect(await scroll(-WHEEL_PX)).toBeCloseTo(WHEELS * WHEEL_PX, 0);
    } finally {
        view.close();
        await server.stop(true);
        await rm(directory, { recursive: true, force: true });
    }
}, 60_000);
