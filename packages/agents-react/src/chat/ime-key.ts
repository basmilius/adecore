interface ImeKeyEvent {
    key: string;
    isComposing?: boolean;
    keyCode?: number;
}

/*
 * Whether an input method is handling this keystroke. `isComposing` alone misses the keydown that ends
 * a composition in Safari, which reports keyCode 229 or the key "Process" instead.
 */
export function isImeKey(event: ImeKeyEvent): boolean {
    return event.isComposing === true || event.keyCode === 229 || event.key === 'Process';
}
