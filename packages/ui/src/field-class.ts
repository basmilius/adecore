import clsx from 'clsx';

export function fieldClass(small: boolean, variant: 'field' | 'bare'): string {
    return clsx('field', small && 'field-sm', variant === 'bare' && 'field-bare');
}

/* The input inside a box that draws the field around it. */
export function fieldTextClass(small: boolean, mono: boolean, hasIcon: boolean, hasEnd: boolean): string {
    return clsx(
        'min-w-0 flex-1 bg-transparent outline-none placeholder:text-text-faint',
        hasIcon ? (small ? 'pl-7' : 'pl-8') : small ? 'pl-2' : 'pl-2.5',
        hasEnd ? 'pr-1' : small ? 'pr-2' : 'pr-2.5',
        mono && 'font-mono text-code'
    );
}
