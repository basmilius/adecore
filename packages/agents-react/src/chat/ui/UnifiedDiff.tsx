import { LazyBoundary, lazyNamed } from '@adecore/ui';
import { useTranslation } from 'react-i18next';
import { useChatHost } from '../../host/host';
import type { UnifiedDiffProps } from './diff/diff-props';
import { diffSourceBudget, legacyDiffBudget, patchSourceBudget } from './diff/diff-source-budget';
import { DiffFallbackBoundary } from './diff/DiffFallbackBoundary';
import { DiffOmitted } from './diff/DiffOmitted';
import { DiffUnavailable } from './diff/DiffUnavailable';
import { RawDiff } from './diff/RawDiff';

const LegacyUnifiedDiff = lazyNamed(() => import('./diff/LegacyUnifiedDiff'), 'default', { prefetch: false });
const EditorPatchDiff = lazyNamed(() => import('./diff/EditorPatchDiff'), 'default');

export default function UnifiedDiff(props: UnifiedDiffProps) {
    const host = useChatHost();
    const { t } = useTranslation('agent-chat');
    const {
        change,
        contents,
        allowEditor = true,
        ignoreWhitespace = false,
        overflow = 'wrap',
        diffStyle = 'unified',
        fill = false,
        maxHeight,
        onSource
    } = props;
    const loadEngine = host.code.editor;
    const oldText = contents?.old ?? '';
    const newText = contents?.new ?? '';
    const sourceAllowed = diffSourceBudget(oldText, newText) && patchSourceBudget(change.diff);
    const legacyMode = !allowEditor || loadEngine === undefined;
    const hasHunks = /^@@/m.test(change.diff);
    const omitted = <DiffOmitted path={change.path} />;
    const unavailable = <DiffUnavailable path={change.path} />;

    if (!sourceAllowed) {
        return omitted;
    }

    if (!hasHunks) {
        return legacyDiffBudget('', '', change.diff) ? <RawDiff text={change.diff} overflow={overflow} fill={fill} maxHeight={maxHeight} /> : omitted;
    }

    if (legacyMode) {
        return legacyDiffBudget(oldText, newText, change.diff) ? (
            <DiffFallbackBoundary fallback={unavailable} resetKeys={[change.path, change.diff, oldText, newText, diffStyle]}>
                <LazyBoundary fallback={<div className="px-3 py-2 text-xs text-text-faint">{t('work.loadingDiff')}</div>}>
                    <LegacyUnifiedDiff {...props} />
                </LazyBoundary>
            </DiffFallbackBoundary>
        ) : (
            omitted
        );
    }

    return (
        <DiffFallbackBoundary fallback={unavailable} resetKeys={[change.path, change.diff, oldText, newText, ignoreWhitespace, diffStyle, loadEngine]}>
            <LazyBoundary fallback={<div className="px-3 py-2 text-xs text-text-faint">{t('work.loadingDiff')}</div>}>
                <EditorPatchDiff
                    change={change}
                    contents={contents}
                    ignoreWhitespace={ignoreWhitespace}
                    wrap={overflow === 'wrap'}
                    fill={fill}
                    maxHeight={maxHeight}
                    layout={diffStyle}
                    loadEngine={loadEngine}
                    fallback={unavailable}
                    onSource={onSource}
                />
            </LazyBoundary>
        </DiffFallbackBoundary>
    );
}
