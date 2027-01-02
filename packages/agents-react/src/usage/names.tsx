import type { UsageProvider } from '@adecore/agent-contracts';
import { Icon } from '@adecore/ui';
import { Folder, Layers } from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { modelName } from '../agents/model-name';
import { useHostProjectLook } from '../host/host-hooks';
import { useChatScope } from '../scope';
import { useProviders } from '../state/providers';
import { NO_FOLDER, type ProjectRow } from './summary';

/* Names a model as the CLI of its provider does, for a list with models of several. */
export function useModelNames(): (provider: UsageProvider, slug: string) => string {
    const providers = useProviders((state) => state.providers);

    return (provider, slug) => modelName(slug, providers.find((entry) => entry.kind === provider)?.models);
}

/* What the app calls a project and draws before it. The usage on screen is one host's, so the look is that host's too. */
export function useProjectLook({ project }: ProjectRow): { name: string; mark: ReactNode } {
    const { t } = useTranslation('agent-usage');
    const look = useHostProjectLook(useChatScope().id, project.projectId);

    if (project.folder === NO_FOLDER) {
        return { name: t('rows.other'), mark: <Icon icon={Layers} size={16} className="text-text-muted" /> };
    }

    return { name: look?.name ?? project.name, mark: look?.mark ?? <Icon icon={Folder} size={16} className="text-text-muted" /> };
}
