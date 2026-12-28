import type { MysqlTlsMode } from './protocol/index.ts';

export const TLS_MODES: readonly MysqlTlsMode[] = ['disable', 'prefer', 'require', 'verify'];
