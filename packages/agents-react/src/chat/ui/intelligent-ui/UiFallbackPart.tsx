import { useTranslation } from 'react-i18next';
import { Markdown } from '../Markdown';

/* Why a part is drawn as its text: a component this version does not know, or one it could not draw. */
type UiFallbackProblem = { kind: 'unknown'; component: string } | { kind: 'failed' };

/*
 * One part of a block as the Markdown it stands for, plain among the other parts. The foot of the block says which
 * components this version does not know; a part that failed while it was drawn says so itself. A person sees it as a
 * repair, never as an error, so nothing here is red.
 */
export function UiFallbackPart({ fallback, problem }: { fallback: string; problem: UiFallbackProblem }) {
    const { t } = useTranslation('agent-chat');

    return (
        // A fallback is often data without a space in it, such as the JSON of a chart.
        <div className="flex min-w-0 flex-col gap-1 wrap-anywhere" data-ui-fallback={problem.kind}>
            {fallback !== '' && <Markdown text={fallback} fileLinks={false} />}
            {(problem.kind === 'failed' || fallback === '') && (
                <span className="text-2xs text-text-muted">
                    {problem.kind === 'failed' ? t('blocks.renderFailed') : t('blocks.unknownComponent', { component: problem.component })}
                </span>
            )}
        </div>
    );
}
