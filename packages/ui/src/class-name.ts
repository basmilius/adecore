import clsx from 'clsx';

/* Puts the library's own classes before a caller's. */
export const withClass = (own: string, className: string | undefined): string => clsx(own, className);
