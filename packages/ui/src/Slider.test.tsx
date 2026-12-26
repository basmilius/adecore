import { describe, expect, test } from 'bun:test';
import { installFakeFormats, render } from './render.fixture.test.tsx';
import { Slider } from './Slider.tsx';

installFakeFormats();

describe('a slider', () => {
    test('names its range input after the visible label and says the value with its unit', () => {
        const markup = render(<Slider label="Opacity" value={0.4} onValueChange={() => {}} min={0} max={1} step={0.05} unit="%" />);
        const labelId = /<span id="([^"]+)"[^>]*>Opacity<\/span>/.exec(markup)?.[1];
        expect(labelId).toBeDefined();
        expect(markup).toContain('type="range"');
        expect(markup).toContain(`aria-labelledby="${labelId}"`);
        expect(markup).toContain('aria-valuenow="0.4"');
        expect(markup).toContain('aria-valuetext="0.40%"');
        expect(markup).toContain('min="0"');
        expect(markup).toContain('max="1"');
        expect(markup).toContain('step="0.05"');
    });

    test('writes the value with the places of its step unless told otherwise', () => {
        expect(render(<Slider label="Agents" value={8} onValueChange={() => {}} min={1} max={16} />)).toContain('aria-valuetext="8"');
        expect(render(<Slider label="Scale" value={2} onValueChange={() => {}} min={1} max={3} step={0.5} decimals={2} />)).toContain('aria-valuetext="2.00"');
    });

    test('without its heading names the thumb after the label and still says the value', () => {
        const markup = render(<Slider label="Volume" value={40} onValueChange={() => {}} min={0} max={100} unit="%" heading={false} />);
        expect(markup).not.toContain('>Volume<');
        expect(markup).not.toContain('aria-labelledby');
        expect(markup).toContain('aria-label="Volume"');
        expect(markup).toContain('aria-valuetext="40%"');
    });

    test('turns its input off when disabled', () => {
        const markup = render(<Slider label="Agents" value={8} onValueChange={() => {}} min={1} max={16} disabled />);
        expect(markup).toContain('data-disabled');
        expect(markup).toMatch(/<input[^>]*disabled/);
    });
});
