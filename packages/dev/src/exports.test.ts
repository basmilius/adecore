import { describePublicApi } from '../../../scripts/public-api.ts';

await describePublicApi({
    url: import.meta.url,
    entries: {
        './electron': 'electron.ts',
        './link': 'link.ts',
        './module-cycles': 'module-cycles.ts',
        './react-compiler': 'react-compiler.ts'
    }
});
