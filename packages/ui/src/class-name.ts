import clsx from 'clsx';

type StateClassName<State> = string | ((state: State) => string | undefined) | undefined;

/* Puts the library's own classes before a caller's, whichever form the caller's takes. */
export function withClass<State>(own: string, className: StateClassName<State>): string | ((state: State) => string) {
    return typeof className === 'function' ? (state: State) => clsx(own, className(state)) : clsx(own, className);
}
