import { cancellableTimeout } from '@adecore/utils/async';

export type Schedule = (callback: () => void, delay: number) => () => void;

export const scheduleTimer: Schedule = (callback, delay) => cancellableTimeout(delay, callback);
