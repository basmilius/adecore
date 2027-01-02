import { buildDist } from '../../../scripts/build-dist.ts';

/* The helper is built by cargo and ships apart from this package. */
await buildDist();
