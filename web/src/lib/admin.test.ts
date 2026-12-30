import { describe, expect, it } from 'vitest';
import {
  adminTabFrom,
  bars,
  createdViaLabel,
  formatExpiry,
  formatUptime,
  inviteStatus,
  inviteTokenFrom,
  inviteURL,
  niceMax,
  percent,
  sourceLabel,
  usesLabel,
  usesSummary,
  type BoolSetting,
} from './admin';

const now = new Date('2026-12-18T12:00:00Z');
const inv = (p: Partial<{ revoked_at: string | null; expires_at: string | null; max_uses: number | null; uses: number }>) => ({
  revoked_at: null,
  expires_at: null,
  max_uses: 1,
  uses: 0,
  ...p,
});

describe('inviteStatus', () => {
  it('is active with uses left and time to go', () => {
    expect(inviteStatus(inv({}), now)).toBe('active');
    expect(inviteStatus(inv({ max_uses: null, uses: 40 }), now)).toBe('active');
    expect(inviteStatus(inv({ expires_at: '2026-12-18T12:00:01Z' }), now)).toBe('active');
  });
  it('is used up at max uses', () => {
    expect(inviteStatus(inv({ uses: 1 }), now)).toBe('used_up');
    expect(inviteStatus(inv({ max_uses: 5, uses: 5 }), now)).toBe('used_up');
  });
  it('expires at its time', () => {
    expect(inviteStatus(inv({ expires_at: '2026-12-18T12:00:00Z' }), now)).toBe('expired');
  });
  it('revoked wins over everything', () => {
    expect(inviteStatus(inv({ revoked_at: '2026-12-01T00:00:00Z', uses: 1, expires_at: '2026-01-01T00:00:00Z' }), now)).toBe('revoked');
  });
  it('used up wins over expired', () => {
    expect(inviteStatus(inv({ uses: 1, expires_at: '2026-01-01T00:00:00Z' }), now)).toBe('used_up');
  });
});

describe('formatExpiry', () => {
  it('says never', () => expect(formatExpiry(null, now)).toBe('Never expires'));
  it('counts down', () => {
    expect(formatExpiry('2026-12-25T12:00:00Z', now)).toBe('Expires in 7 days');
    expect(formatExpiry('2026-12-19T12:00:00Z', now)).toBe('Expires in 24 hours');
    expect(formatExpiry('2026-12-18T12:20:00Z', now)).toBe('Expires in 20 minutes');
    expect(formatExpiry('2026-12-18T12:00:10Z', now)).toBe('Expires in 1 minute');
  });
  it('says how long ago it expired', () => {
    expect(formatExpiry('2026-12-18T07:00:00Z', now)).toBe('Expired 5 hours ago');
    expect(formatExpiry('2026-12-08T12:00:00Z', now)).toBe('Expired 10 days ago');
  });
  it('survives garbage', () => expect(formatExpiry('nope', now)).toBe(''));
});

describe('usesLabel', () => {
  it('reads naturally', () => {
    expect(usesLabel(0, 1)).toBe('Not used yet · 1 use');
    expect(usesLabel(1, 1)).toBe('Used');
    expect(usesLabel(2, 5)).toBe('2 of 5 used');
    expect(usesLabel(0, null)).toBe('Not used yet · no limit');
    expect(usesLabel(3, null)).toBe('3 joined · no limit');
    expect(usesSummary(1)).toBe('One use');
    expect(usesSummary(5)).toBe('Up to 5 people');
    expect(usesSummary(null)).toBe('No limit');
  });
});

describe('invite links', () => {
  const token = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQ';
  it('builds and parses', () => {
    const url = inviteURL(token, 'https://tab.example.com');
    expect(url).toBe(`https://tab.example.com/invite/${token}`);
    expect(inviteTokenFrom(new URL(url).pathname)).toBe(token);
    expect(inviteTokenFrom(`/invite/${token}/`)).toBe(token);
  });
  it('rejects other paths', () => {
    expect(inviteTokenFrom('/invite/')).toBeNull();
    expect(inviteTokenFrom('/invite/short')).toBeNull();
    expect(inviteTokenFrom('/invites')).toBeNull();
    expect(inviteTokenFrom(`/invite/${token}/x`)).toBeNull();
  });
});

describe('chart scaling', () => {
  it('rounds the axis up', () => {
    expect(niceMax(0)).toBe(1);
    expect(niceMax(1)).toBe(1);
    expect(niceMax(3)).toBe(5);
    expect(niceMax(7)).toBe(10);
    expect(niceMax(12)).toBe(20);
    expect(niceMax(50)).toBe(50);
    expect(niceMax(51)).toBe(100);
    expect(niceMax(NaN)).toBe(1);
  });
  it('lays out bars in equal slots, scaled to the axis', () => {
    const { bars: b, max } = bars([0, 5, 10, 1], 100, 50, 4);
    expect(max).toBe(10);
    expect(b).toHaveLength(4);
    expect(b.map((x) => x.w)).toEqual([21, 21, 21, 21]);
    expect(b[0].x).toBe(2);
    expect(b[1].x).toBe(27);
    expect(b[0].h).toBe(0);
    expect(b[1].h).toBe(25);
    expect(b[2].h).toBe(50);
    expect(b[2].y).toBe(0);
    expect(b[1].y).toBe(25);
    // Small but non-zero values still show.
    expect(b[3].h).toBe(5);
    expect(bars([1, 1000], 100, 50).bars[0].h).toBe(2);
  });
  it('handles no data', () => {
    expect(bars([], 100, 50)).toEqual({ bars: [], max: 1 });
    expect(bars([0, 0], 100, 50).bars.every((x) => x.h === 0)).toBe(true);
  });
});

describe('small formatters', () => {
  it('percent', () => {
    expect(percent(1, 3)).toBe('33%');
    expect(percent(0, 0)).toBe('—');
  });
  it('uptime', () => {
    expect(formatUptime(30)).toBe('0m');
    expect(formatUptime(8 * 60)).toBe('8m');
    expect(formatUptime(5 * 3600 + 12 * 60)).toBe('5h 12m');
    expect(formatUptime(3 * 86400 + 4 * 3600 + 59)).toBe('3d 4h');
  });
  it('created via', () => {
    expect(createdViaLabel({ created_via: 'invite', invite_label: 'For Sam', invited_by: 'Robin' })).toBe('Invite "For Sam" from Robin');
    expect(createdViaLabel({ created_via: 'invite', invite_label: '', invited_by: '' })).toBe('Invite link');
    expect(createdViaLabel({ created_via: 'oidc', invite_label: '', invited_by: '' }, 'Authentik')).toBe('Authentik sign-in');
    expect(createdViaLabel({ created_via: '', invite_label: '', invited_by: '' })).toBe('—');
  });
  it('setting source', () => {
    const s: BoolSetting = { value: false, source: 'admin', fallback: true, fallback_source: 'environment', env_var: 'TABERNACLE_ALLOW_SIGNUP', updated_by: 'Robin' };
    expect(sourceLabel(s)).toBe('Set here by Robin. Without it: on (from TABERNACLE_ALLOW_SIGNUP).');
    expect(sourceLabel({ ...s, source: 'environment' })).toBe("From TABERNACLE_ALLOW_SIGNUP in the server's environment.");
    expect(sourceLabel({ ...s, source: 'default' })).toBe('Default.');
  });
  it('admin routes', () => {
    expect(adminTabFrom('/admin')).toBe('overview');
    expect(adminTabFrom('/admin/')).toBe('overview');
    expect(adminTabFrom('/admin/invites')).toBe('invites');
    expect(adminTabFrom('/users')).toBe('users');
    expect(adminTabFrom('/backups/')).toBe('backups');
    expect(adminTabFrom('/admin/nope')).toBeNull();
    expect(adminTabFrom('/library')).toBeNull();
  });
});
