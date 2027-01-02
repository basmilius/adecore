export function uiPlainText(value: unknown): string {
    return value == null ? '' : typeof value === 'object' ? JSON.stringify(value) : String(value);
}

interface FallbackChild {
    readonly type: string;
    readonly props: Readonly<Record<string, unknown>>;
    readonly fallback: string;
    readonly error?: string;
}

/* The fallbacks of a node's children as one text, the way its kind joins them. */
export function uiChildrenFallback(type: string, props: Readonly<Record<string, unknown>>, children: readonly FallbackChild[]): string {
    // A reader of the fallback has no control to look at, so the option a dropdown or a segmented control starts on says it is chosen.
    const chosen = type === 'Select' || type === 'Segmented' || type === 'Radio' ? props.value : undefined;

    return children
        .map((child) =>
            type === 'Select' && child.type === '$text' && child.fallback.trim() !== ''
                ? `${child.fallback.trim()}\n`
                : chosen !== undefined && child.type === 'Option' && !child.error && child.props.value === chosen
                  ? `${child.fallback.trimEnd()} (chosen)\n`
                  : child.fallback
        )
        .join('');
}

function given(value: unknown): boolean {
    return value !== undefined && value !== null && value !== '';
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/* The words of one cell on one line, with a bar in them escaped so it does not end the cell. */
function cellText(value: unknown): string {
    return uiPlainText(value).replace(/\s+/g, ' ').replaceAll('|', '\\|').trim();
}

// A few columns under a long key repeat it for every row, so the text stops growing here.
const TABLE_FALLBACK_CHARACTERS = 65536;

/* The rows of a table as a Markdown table, which reads as one whether it is drawn or not. */
function tableFallback(props: Readonly<Record<string, unknown>>, children: readonly FallbackChild[]): string {
    const rows = (Array.isArray(props.rows) ? props.rows : []).filter(isRecord);
    const note = given(props.note) ? uiPlainText(props.note) : undefined;
    const declared = children.filter((child) => child.type === 'Column' && child.error === undefined && given(child.props.key));

    const named =
        declared.length > 0
            ? declared.map(({ props: column }) => ({
                  key: uiPlainText(column.key),
                  title: `${uiPlainText(column.title ?? column.key)}${given(column.unit) ? ` (${uiPlainText(column.unit)})` : ''}`
              }))
            : [...new Set(rows.flatMap((row) => Object.keys(row)))].filter((key) => key !== note).map((key) => ({ key, title: key }));

    // A column written twice says nothing the first did not.
    const columns = named.filter(({ key }, i) => named.findIndex((column) => column.key === key) === i);

    if (columns.length === 0) {
        return '';
    }

    const line = (cells: readonly string[]): string => `| ${cells.join(' | ')} |\n`;

    let text = `\n${line(columns.map((column) => cellText(column.title)))}${line(columns.map(() => '---'))}`;

    for (const row of [...rows, ...(isRecord(props.total) ? [props.total] : [])]) {
        if (text.length >= TABLE_FALLBACK_CHARACTERS) {
            break;
        }

        text += line(
            columns.map(({ key }, i) => `${cellText(row[key])}${i === 0 && note !== undefined && given(row[note]) ? ` (${cellText(row[note])})` : ''}`)
        );
    }

    return `${text.slice(0, TABLE_FALLBACK_CHARACTERS - 1)}\n`;
}

/* The readable text of a node over the children it has, which for a table are its columns and not its words. */
export function uiFallback(type: string, props: Readonly<Record<string, unknown>>, children: readonly FallbackChild[]): string {
    return type === 'Table' ? tableFallback(props, children) : uiNodeFallback(type, props, uiChildrenFallback(type, props, children));
}

/*
 * The readable text a node leaves behind where it cannot be drawn, from its props and its children's text.
 * Another agent reads a reply through it too, so every prop that says something (a state, a detail, a
 * badge, a unit) is in it; only props that style a node or drive local state are left out.
 */
export function uiNodeFallback(type: string, props: Readonly<Record<string, unknown>>, children: string): string {
    const label = props.label ?? props.title;

    switch (type) {
        case '$text':
            return uiPlainText(props.text);
        case 'Summary':
            return `${children.trimEnd()}${given(props.badge) ? ` (${uiPlainText(props.badge)})` : ''}${given(props.detail) ? `: ${uiPlainText(props.detail)}` : ''}\n`;
        case 'Meter': {
            const unit = given(props.unit) ? ` ${uiPlainText(props.unit)}` : '';
            const mark = given(props.mark) ? `, mark at ${uiPlainText(props.mark)}` : '';
            const detail = given(props.detail) ? `: ${uiPlainText(props.detail)}` : '';

            return `${children.trimEnd()}: ${uiPlainText(props.value)} of ${uiPlainText(props.max ?? 100)}${unit}${mark}${detail}\n`;
        }
        case 'Part':
            return `${children.trim()}: ${uiPlainText(props.value)}\n`;
        case 'Parts':
            return given(props.unit) ? `${children.trimEnd()}\n(${uiPlainText(props.unit)})\n` : children;
        case 'Change': {
            const added = given(props.added) ? ` +${uiPlainText(props.added)}` : '';
            const removed = given(props.removed) ? ` -${uiPlainText(props.removed)}` : '';
            const counts = added || removed ? ` (${`${added}${removed}`.trim()})` : '';
            const state = given(props.state) ? `, ${uiPlainText(props.state)}` : '';

            return `${uiPlainText(props.path)}${counts}${state}${children.trim() ? `: ${children.trim()}` : ''}\n`;
        }
        case 'Alternative':
            return `${uiPlainText(props.title)}${props.recommended === true ? ' (recommended)' : ''}\n${children.trimEnd()}\n`;
        case 'Pro':
            return `\n+ ${children.trim()}`;
        case 'Con':
            return `\n- ${children.trim()}`;
        case 'Pane':
            return `${given(props.title) ? `${uiPlainText(props.title)}\n` : ''}${children.trimEnd()}\n`;
        case 'Branch':
            return `${uiPlainText(props.label)}\n${children
                .split('\n')
                .filter(Boolean)
                .map((line) => `  ${line}\n`)
                .join('')}`;
        case 'Leaf': {
            const name = children.trim();
            const path = given(props.path) ? uiPlainText(props.path) : '';

            return `${name || path}${name && path ? ` (${path})` : ''}${given(props.detail) ? `: ${uiPlainText(props.detail)}` : ''}\n`;
        }
        case 'Tab':
        case 'Section': {
            const text = `${uiPlainText(props.title)}${given(props.badge) ? ` (${uiPlainText(props.badge)})` : ''}: ${children}`;

            return text.endsWith('\n') ? text : `${text}\n`;
        }
        case 'CodeBlock': {
            const file = given(props.file) ? `${uiPlainText(props.file)}${given(props.start) ? `:${uiPlainText(props.start)}` : ''}\n` : '';
            const text = `${file}${children}`;

            return text.endsWith('\n') ? text : `${text}\n`;
        }
        case 'Item':
        case 'Option':
            if (given(props.detail)) {
                return `${children.trimEnd()}: ${uiPlainText(props.detail)}\n`;
            }

            break;
        case 'NumberField':
            return `${children.trim()}: ${uiPlainText(props.value)}${given(props.unit) ? ` ${uiPlainText(props.unit)}` : ''}\n`;
        case 'Quote':
            return `"${children.trim()}"${given(props.source) ? ` (${uiPlainText(props.source)})` : ''}\n`;
        case 'Keys':
            return children;
        case 'Step':
            return `${children.trimEnd()}${given(props.state) ? ` (${uiPlainText(props.state)})` : ''}${given(props.detail) ? `: ${uiPlainText(props.detail)}` : ''}${given(props.until) ? `, done when ${uiPlainText(props.until)}` : ''}\n`;
        case 'Event':
            return `${uiPlainText(props.at)} ${children.trimEnd()}${given(props.tone) ? ` (${uiPlainText(props.tone)})` : ''}${given(props.detail) ? `: ${uiPlainText(props.detail)}` : ''}\n`;
        case 'Progress':
            return `${children.trimEnd()}${given(props.value) ? `: ${uiPlainText(props.value)} of ${uiPlainText(props.max ?? 100)}` : ''}${given(props.detail) ? ` (${uiPlainText(props.detail)})` : ''}\n`;
        case 'Stat': {
            const unit = given(props.unit) ? ` ${uiPlainText(props.unit)}` : '';
            const previous = given(props.previous) ? ` (was ${uiPlainText(props.previous)}${unit})` : '';

            return `${uiPlainText(label)}: ${uiPlainText(props.value)}${unit}${previous}\n`;
        }
        case 'Source':
            return `${uiPlainText(label)}${given(props.detail) ? ` (${uiPlainText(props.detail)})` : ''}: ${uiPlainText(props.url ?? props.node)}\n`;
        case 'Column':
            return `${uiPlainText(props.title ?? props.key)}${given(props.unit) ? ` (${uiPlainText(props.unit)})` : ''}\n`;
        case 'Countdown':
            return `${children.trim()}: ${given(props.from) ? `from ${uiPlainText(props.from)} ` : ''}until ${uiPlainText(props.until)}\n`;
        case 'Run':
            return `${uiPlainText(props.at)} ${children.trim()}${given(props.state) ? ` (${uiPlainText(props.state)})` : ''}${given(props.project) ? ` in ${uiPlainText(props.project)}` : ''}${given(props.detail) ? `: ${uiPlainText(props.detail)}` : ''}\n`;
        case 'Project':
            return `${given(props.name) ? `${uiPlainText(props.name)} (${uiPlainText(props.id)})` : uiPlainText(props.id)}${children.trim() ? `: ${children.trim()}\n` : ' '}`;
        case 'Line':
            return `${children.trim()}${given(props.tone) ? ` (${uiPlainText(props.tone)})` : ''}\n`;
        case 'Weather': {
            const facts = Array.isArray(props.facts) && props.facts.length > 0 ? ` (${props.facts.map(uiPlainText).join(', ')})` : '';

            return `${uiPlainText(props.temperature)}°, ${uiPlainText(props.condition)}${children.trim() ? `: ${children.trim()}` : ''}${facts}\n`;
        }
        case 'NowPlaying': {
            const detail = given(props.detail) ? `, ${uiPlainText(props.detail)}` : '';
            const place = given(props.place) ? `, ${uiPlainText(props.place)}` : '';
            const course = given(props.position) && given(props.duration) ? `, ${uiPlainText(props.position)} of ${uiPlainText(props.duration)} s` : '';

            return `${uiPlainText(props.title)}${detail}${place}${course}${props.paused === true ? ' (paused)' : ''}${given(props.ends) ? `: ${uiPlainText(props.ends)}` : ''}\n`;
        }
        case 'Hop': {
            const at = given(props.at) ? `${uiPlainText(props.at)}: ` : '';
            const detail = given(props.detail) ? `: ${uiPlainText(props.detail)}` : '';
            const aside = given(props.aside) ? ` (otherwise: ${uiPlainText(props.aside)})` : '';

            return `${at}${children.trim()}${detail}${aside}\n`;
        }
        case 'Shift': {
            const detail = given(props.detail) ? ` (${uiPlainText(props.detail)})` : '';
            const change = given(props.change) ? `, ${uiPlainText(props.change)}` : '';

            return `${children.trim()}${detail}: from ${uiPlainText(props.before)} to ${uiPlainText(props.after)}${change}\n`;
        }
        case 'Shifts':
            return given(props.unit) ? `${children.trimEnd()}\n(${uiPlainText(props.unit)})\n` : children;
        case 'Check':
            return `${children.trim()} (${props.done === false ? 'not done' : 'done'})${given(props.detail) ? `: ${uiPlainText(props.detail)}` : ''}\n`;
        case 'Finding': {
            const place = given(props.path) ? `${uiPlainText(props.path)}${given(props.line) ? `:${uiPlainText(props.line)}` : ''}` : '';

            const lines = [
                `${uiPlainText(props.title)}${given(props.state) ? ` (${uiPlainText(props.state)})` : ''}`,
                children.trim(),
                given(props.fix) ? `Fix: ${uiPlainText(props.fix)}` : '',
                place === '' ? '' : `Where: ${place}`,
                given(props.size) ? `Size: ${uiPlainText(props.size)}` : ''
            ];

            return `${lines.filter(Boolean).join('\n')}\n`;
        }
        case 'Ref':
            return `${uiPlainText(props.url)}${children.trim() ? ` ${children.trim()}` : ''}\n`;
        case 'Chart': {
            const target = given(props.target) ? `, ${uiPlainText(props.targetLabel || 'target')} ${uiPlainText(props.target)}` : '';

            return `${given(props.title) ? `${uiPlainText(props.title)}\n` : ''}${children.trim() ? `${children.trim()}\n` : ''}${uiPlainText(props.data ?? [])}${given(props.unit) ? ` (${uiPlainText(props.unit)})` : ''}${target}\n`;
        }
        case 'Compare':
            return `[Compare: ${uiPlainText(props.beforeLabel || 'Before')} ${uiPlainText(props.before)}, ${uiPlainText(props.afterLabel || 'After')} ${uiPlainText(props.after)}]${children.trim() ? ` ${children.trim()}` : ''}\n`;
        case 'Image':
            return `[Image: ${uiPlainText(props.alt ?? props.attachment ?? props.generated ?? 'unavailable')}]${children}\n`;
        case 'Model':
            return `[Model: ${uiPlainText(props.alt ?? props.attachment ?? 'unavailable')}]${children.trim() ? ` ${children.trim()}` : ''}\n`;
    }

    const path = given(props.path) && given(props.line) ? `${uiPlainText(props.path)}:${uiPlainText(props.line)}` : props.path;
    const target = path ?? props.sha ?? (type === 'Node' ? props.id : undefined);
    const context = props.context ? `\n${uiPlainText(props.context)}` : '';
    const text = `${label !== undefined ? `${uiPlainText(label)}: ` : ''}${target !== undefined ? `${uiPlainText(target)} ` : ''}${children}${context}`;

    return type === 'Tag' || text.endsWith('\n') ? text : `${text}\n`;
}
