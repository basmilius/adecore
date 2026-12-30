import { describePublicApi } from '../../../scripts/public-api.ts';

await describePublicApi({
    url: import.meta.url,
    entries: {
        './module-cycles': 'module-cycles.ts'
    }
});
