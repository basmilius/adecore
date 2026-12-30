import { checkModuleCycles } from '../packages/dev/src/module-cycles.ts';
import { repositoryRoot } from './workspaces.ts';

checkModuleCycles({ root: repositoryRoot });
