import { expect, test } from 'bun:test';
import { forgetMeasure, measureNow, measureSoon, type Measure } from './measure-together.ts';

function logged(log: string[], name: string, again: Measure | null = null): Measure {
    return () => {
        log.push(`read ${name}`);

        return () => {
            log.push(`write ${name}`);

            return again;
        };
    };
}

test('everything asked for in one task reads before anything writes, right after it', async () => {
    const log: string[] = [];
    const twice = logged(log, 'a');
    measureSoon(twice);
    measureSoon(logged(log, 'b'));
    measureSoon(twice);

    expect(log).toEqual([]);

    await Promise.resolve();

    expect(log).toEqual(['read a', 'read b', 'write a', 'write b']);
});

test('what has to be measured again after a write does so together too', () => {
    const log: string[] = [];
    measureNow([logged(log, 'a', logged(log, 'a2')), logged(log, 'b'), logged(log, 'c', logged(log, 'c2'))]);

    expect(log).toEqual(['read a', 'read b', 'read c', 'write a', 'write b', 'write c', 'read a2', 'read c2', 'write a2', 'write c2']);
});

test('a measure that is forgotten does not run', async () => {
    const log: string[] = [];
    const gone = logged(log, 'gone');
    measureSoon(gone);
    forgetMeasure(gone);
    await Promise.resolve();

    expect(log).toEqual([]);

    measureSoon(logged(log, 'next'));
    await Promise.resolve();

    expect(log).toEqual(['read next', 'write next']);
});
