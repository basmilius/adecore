/* The IANA time zone this machine is set to, or null when the runtime does not say. */
export function localTimeZone(): string | null {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || null;
}
