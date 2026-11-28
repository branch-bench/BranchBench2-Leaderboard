import { describe, expect, it } from 'vitest';
import { heatByGroup, heatColumn, valueCell } from './heat';

describe('heat scales and cells', () => {
  it('compares values only inside their own group', () => {
    const heat = heatByGroup([1, 2, 100, 200, null], ['a', 'a', 'b', 'b', 'a']);
    expect(heat.get('a')!.fastest).toBe(1);
    expect(heat.get('b')!.fastest).toBe(100);
    // 100 is the fastest of its group, although it is slower than every value of the other group.
    expect(heat.get('b')!.level(100)).toBe(5);
    expect(heat.get('a')!.level(2)).toBe(1);
  });

  it('gives a lone value no color and no fastest mark', () => {
    const heat = heatByGroup([1, 2, 7], ['a', 'a', 'b']);
    expect(heat.get('b')!.level(7)).toBeUndefined();
    expect(heat.get('b')!.fastest).toBeNull();
    expect(valueCell('subject', 7, heat.get('b')!)).toEqual({
      kind: 'value',
      subject: 'subject',
      level: undefined,
      fastest: false,
    });
  });

  it('places a value on its scale and marks only the fastest', () => {
    const heat = heatColumn([0.5, 1, 1.5]);
    expect(valueCell('fast', 0.5, heat)).toMatchObject({
      level: 5,
      fastest: true,
    });
    expect(valueCell('slow', 1.5, heat)).toMatchObject({
      level: 1,
      fastest: false,
    });
    expect(valueCell('absent', null, heat)).toMatchObject({
      level: undefined,
      fastest: false,
    });
  });
});
