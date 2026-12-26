import { UIProvider } from '@adecore/ui';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { DatabaseProvider, type DatabaseProviderProps } from '../DatabaseProvider.tsx';
import { createI18n, stubClient, stubSession } from './stub.ts';

export const i18n = await createI18n();

const client = stubClient({ session: stubSession });

/* The markup of a view inside the providers an app puts around it, on a client that never answers. Internal, not exported from the testing entry. */
export function render(node: ReactNode, props: Omit<DatabaseProviderProps, 'client' | 'children'> = {}): string {
    return renderToStaticMarkup(
        <UIProvider i18n={i18n}>
            <DatabaseProvider client={client} {...props}>
                {node}
            </DatabaseProvider>
        </UIProvider>
    );
}
