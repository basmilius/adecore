import { expect, test } from 'bun:test';
import { settleCarriageReturns } from './carriage-returns';

test('a redrawn line keeps only what was drawn last', () => {
    expect(settleCarriageReturns('start\n10%\r50%\r100%\ndone')).toBe('start\n100%\ndone');
});

test('a carriage return before a line break is part of the break', () => {
    expect(settleCarriageReturns('one\r\ntwo\r\n')).toBe('one\ntwo\n');
});

test('text without carriage returns stays as it is', () => {
    expect(settleCarriageReturns('plain\ntext')).toBe('plain\ntext');
});
