import { expect, test } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { frame, specifier, withFixturePage } from './browser-page.fixture.test';

test('real Markdown links, timeline menus and shell slots retain their source context', async () => {
    const theme = await readFile(join(import.meta.dir, '../../../../ui/src/theme.css'), 'utf8');

    const entry = `
            import React from ${specifier('react')};
            import { createRoot } from ${specifier('react-dom/client')};
            import i18next from ${specifier('i18next')};
            import { UIProvider, ContextMenu } from ${specifier('@adecore/ui')};
            import { ChatHostProvider, ChatScopeContext } from ${specifier('@adecore/agents-react')};
            import { Markdown, MessageMarkdown, FileLinkContext } from ${specifier('@adecore/agents-react/chat/ui')};
            import { TimelineMenuPopup } from ${specifier('./TimelineMenu')};
            import { AssistantRow } from ${specifier('./rows/MessageRows')};
            import { ReplyContext } from ${specifier('./reply-context')};
            import { readTimelineTarget, EMPTY_TARGET } from ${specifier('../logic/timeline-target')};
            await i18next.init({lng:'en',resources:{en:{'agent-chat':{timeline:{menu:{openInPreview:'Open in preview'}},common:{action:{copy:'Copy',selectAll:'Select all'}}}}}});
            window.opens=[]; window.targets=[]; window.shell=[]; window.clicks=[];
            const code='  printf "héllo"  ';
            const closed='\x60\x60\x60bash\\n'+code+'\\n\x60\x60\x60\\n';
            const host={
                useStreaming:()=> 'blocks',
                code:{useMode:()=> 'light',useThemes:()=>({light:'missing-theme-for-fallback-test',dark:'missing-theme-for-fallback-test'}),custom:[]},
                fileLinks:{
                    target(text,cwd,scopeId){
                        window.targets.push({text,cwd,scopeId});
                        if(text.startsWith('https:')) return null;
                        if(text==='src/a file.ts:12:4-16') return {path:'src/a file.ts',line:scopeId==='machine-b'?99:12,column:4,endLine:scopeId==='machine-b'?103:16,directory:false};
                        if(text==='src/') return {path:'src/',directory:true};
                        return null;
                    },
                    open(cwd,ref,scopeId){window.opens.push({cwd,ref,scopeId});}
                },
                renderShellCodeBlock(context){
                    window.shell.push(context);
                    return <button data-shell-action disabled={!context.complete} onClick={()=>window.clicks.push(context)}>Prepare</button>;
                }
            };
            function Fixture(){
                const thread=React.useRef(null);
                const [target,setTarget]=React.useState(EMPTY_TARGET);
                const [machine,changeMachine]=React.useState('machine-a');
                const [cwd,changeCwd]=React.useState('/original-cwd');
                const [streaming,changeStreaming]=React.useState(true);
                const [text,changeText]=React.useState(closed+'\\nReply continues.\\n');
                const [child,changeChild]=React.useState(false);
                window.changeMachine=()=>{changeMachine('machine-b');changeCwd('/other-cwd');};
                window.changeCwd=changeCwd;window.changeStreaming=changeStreaming;window.changeText=changeText;window.changeChild=changeChild;
                const scope={id:machine,keyOf:id=>machine+'/'+id,owns:key=>key.startsWith(machine+'/'),transport:{},chats:{}};
                return <ChatScopeContext.Provider value={scope}><FileLinkContext.Provider value={cwd}>
                    <ContextMenu.Root><ContextMenu.Trigger ref={thread} data-file-cwd={cwd} data-file-scope-id={machine}
                        onContextMenuCapture={event=>setTarget(readTimelineTarget(event.target,thread.current,[]))}>
                        <Markdown text={'[Named source](<src/a file.ts:12:4-16>) and \x60src/a file.ts:12:4-16\x60 and [Folder](src/) and [Web](https://example.com)'}/>
                        <MessageMarkdown text="@src/" mentions={['src/']}/>
                        <Markdown text={closed} fileLinks={false}/>
                        <ReplyContext.Provider value={child?{provider:'claude',chatId:'child-chat'}:null}>
                            <AssistantRow chatId="main-chat" item={{id:'main-item',kind:'assistant',turnId:null,createdAt:0,text,streaming}}/>
                        </ReplyContext.Provider>
                    </ContextMenu.Trigger><TimelineMenuPopup target={target} thread={thread}/></ContextMenu.Root>
                </FileLinkContext.Provider></ChatScopeContext.Provider>;
            }
            createRoot(document.getElementById('root')).render(<UIProvider i18n={i18next}><ChatHostProvider host={host}><Fixture/></ChatHostProvider></UIProvider>);
        `;

    const html = `<!doctype html><style>${theme}body{margin:16px}svg{width:14px;height:14px}.invisible{visibility:hidden}</style><div id="root"></div><script>window.errors=[];window.addEventListener('error',event=>errors.push(event.message));window.addEventListener('unhandledrejection',event=>errors.push(String(event.reason)));</script><script type="module" src="/entry.js"></script>`;

    await withFixturePage({ name: 'markdown-host', entry, html }, async (browser) => {
        const waitFor = async (expression: string): Promise<void> => {
            const deadline = Date.now() + 2000;

            while (Date.now() < deadline) {
                if (await browser.evaluate<boolean>(expression)) {
                    return;
                }

                await browser.evaluate<unknown>(frame);
            }

            throw new Error(`Browser condition did not settle: ${expression}`);
        };

        const click = async (selector: string, button: 'left' | 'right' = 'left'): Promise<void> => {
            const point = await browser.evaluate<{ x: number; y: number }>(
                `(()=>{const rect=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();return {x:rect.x+rect.width/2,y:rect.y+rect.height/2};})()`
            );

            await browser.cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', ...point });
            await browser.cdp('Input.dispatchMouseEvent', { type: 'mousePressed', ...point, button, buttons: button === 'left' ? 1 : 2, clickCount: 1 });
            await browser.cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', ...point, button, buttons: 0, clickCount: 1 });
            await browser.evaluate<unknown>(frame);
        };

        await waitFor('document.querySelectorAll("[data-file-path]").length===4');
        const expected = { cwd: '/original-cwd', scopeId: 'machine-a', ref: { path: 'src/a file.ts', line: 12, column: 4, endLine: 16, directory: false } };
        await click('[data-file-path]');
        await click('[data-file-path]:nth-of-type(2)');
        expect(await browser.evaluate<unknown>('window.opens')).toEqual([expected, expected]);
        await click('[data-file-path]', 'right');
        await waitFor('document.querySelector("[role=menuitem]")!==null');
        await browser.evaluate<unknown>('window.changeMachine()');
        await browser.evaluate<unknown>(frame);
        await click('[role=menuitem]');
        expect(await browser.evaluate<unknown>('window.opens.at(-1)')).toEqual(expected);
        await click('[data-file-path]');

        expect(await browser.evaluate<unknown>('window.opens.at(-1)')).toEqual({
            ...expected,
            cwd: '/other-cwd',
            scopeId: 'machine-b',
            ref: { ...expected.ref, line: 99, endLine: 103 }
        });

        await click('span[data-file-path="src/"]', 'right');
        await waitFor('document.querySelector("[role=menuitem]")!==null');
        await browser.evaluate<unknown>('window.changeCwd("/child-cwd")');
        await browser.evaluate<unknown>(frame);
        await click('[role=menuitem]');

        expect(await browser.evaluate<unknown>('window.opens.at(-1)')).toEqual({
            cwd: '/other-cwd',
            scopeId: 'machine-b',
            ref: { path: 'src/', directory: true }
        });

        expect(await browser.evaluate<unknown>('window.targets.some(target=>target.scopeId==="machine-a"&&target.cwd==="/original-cwd")')).toBe(true);
        expect(await browser.evaluate<unknown>('document.querySelector(\'a[href="https://example.com"]\')!==null')).toBe(true);
        expect(await browser.evaluate<unknown>('window.shell.every(context=>context.complete===false)')).toBe(true);
        expect(await browser.evaluate<unknown>('window.clicks')).toEqual([]);
        await browser.evaluate<unknown>('window.changeStreaming(false)');
        await browser.evaluate<unknown>(frame);
        await waitFor('document.querySelector("[data-shell-action]:not([disabled])")!==null');
        await waitFor('document.querySelectorAll(".chat-code pre:not(.invisible)").length===2');
        expect(await browser.evaluate<boolean>('document.querySelector("[data-shell-action]").closest(".invisible")===null')).toBe(true);
        await click('[data-shell-action]');

        expect(await browser.evaluate<unknown>('window.clicks')).toEqual([
            { scopeId: 'machine-b', chatId: 'main-chat', itemId: 'main-item', language: 'bash', code: '  printf "héllo"  ', complete: true }
        ]);

        await browser.evaluate<unknown>('window.changeText("```bash\\nprintf unfinished")');
        await browser.evaluate<unknown>(frame);
        await waitFor('document.querySelector("[data-shell-action][disabled]")!==null');
        await browser.evaluate<unknown>('window.changeChild(true)');
        await browser.evaluate<unknown>(frame);
        await waitFor('document.querySelector("[data-shell-action]")===null');
        expect(await browser.evaluate<unknown>('window.errors')).toEqual([]);
    });
});
