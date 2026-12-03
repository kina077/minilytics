import { describe, expect, it } from 'vitest';
import { playerSize } from '../src/dashboard/components/ReplayPlayer';

describe('playerSize', () => {
  it('fills the rotated phone screen in full screen, minus the control bar', () => {
    expect(playerSize(360, true, 800, 360)).toEqual({ width: 800, height: 280 });
  });
  it('fits the box (max 960) outside full screen', () => {
    expect(playerSize(360, false, 800, 360)).toEqual({ width: 360, height: 202 });
    expect(playerSize(1400, false, 0, 0)).toEqual({ width: 960, height: 538 });
  });
});
