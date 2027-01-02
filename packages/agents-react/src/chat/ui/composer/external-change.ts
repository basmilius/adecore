import { Annotation } from '@codemirror/state';

/* Marks a transaction that brings the editor in line with a value set from outside, so it is not reported back. */
export const externalChange = Annotation.define<boolean>();
