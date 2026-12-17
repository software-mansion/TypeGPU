import { expect, it } from 'vitest';
import { Probe, ProbeFrame } from '../../src/core/resolve/probe.ts';

it('applies matching transforms inside out and restores the outer scope after an error', () => {
  const frame = new ProbeFrame();
  const a = new Probe<number>();
  const b = new Probe<number>();
  const double = (n: number) => 2 * n;
  const increment = (n: number) => n + 1;

  frame.withTransform(a, double, () => {
    frame.withTransform(b, increment, () => {
      expect(() =>
        frame.withTransform(a, increment, () => {
          frame.report(a, 2);
          frame.report(b, 2);
          throw new Error('stop');
        }),
      ).toThrow('stop');
      frame.report(a, 2);
    });
  });
  frame.report(a, 2);
  frame.report(b, 2);

  expect([...frame.get(a)]).toEqual([6, 4, 2]);
  expect([...frame.get(b)]).toEqual([3, 2]);
});
