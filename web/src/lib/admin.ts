// Types and pure helpers for the admin dashboard and account invite links
// (server side: admin.go, invites.go, settings.go).

import type { GroupRef, Person } from './api';
import type { User } from './auth.svelte';

export type InviteStatus = 'active' | 'expired' | 'used_up' | 'revoked';

export interface InviteUse {
  user_id: number | null;
  username: string;
  display_name: string;
  /** signup: a new account; join: an existing account joined the band. */
  kind: 'signup' | 'join';
  used_at: string;
}

export interface Invite {
  id: number;
  label: string;
  created_by: Person | null;
  created_at: string;
  expires_at: string | null;
  /** null = unlimited. */
  max_uses: number | null;
  uses: number;
  group: GroupRef | null;
  make_admin: boolean;
  /** Whoever signs up becomes the inviter's friend. */
  befriend?: boolean;
  revoked_at: string | null;
  status: InviteStatus;
  used_by: InviteUse[];
  /** Only in the answer to creating it: the server keeps just a hash. */
  token?: string;
}

export interface InviteInput {
  label: string;
  /** 0 = never. */
  expires_in_hours: number;
  /** 0 = unlimited. */
  max_uses: number;
  group_id: number | null;
  make_admin: boolean;
  /** Whoever signs up with it becomes my friend (default on). */
  befriend?: boolean;
}

/** What /invite/<token> shows. */
export interface InviteLanding {
  invited_by: string;
  band: GroupRef | null;
  make_admin: boolean;
  expires_at: string | null;
  oidc: { enabled: boolean; name: string };
  signed_in: boolean;
  member: boolean;
}

export const EXPIRY_OPTIONS = [
  { label: '1 day', hours: 24 },
  { label: '7 days', hours: 24 * 7 },
  { label: '30 days', hours: 24 * 30 },
  { label: 'Never', hours: 0 },
] as const;

export const USES_OPTIONS = [
  { label: 'Once', uses: 1 },
  { label: '5 people', uses: 5 },
  { label: 'Unlimited', uses: 0 },
] as const;

/** An invite's status now (the server's may be stale on an open page). */
export function inviteStatus(inv: Pick<Invite, 'revoked_at' | 'expires_at' | 'max_uses' | 'uses'>, now = new Date()): InviteStatus {
  if (inv.revoked_at) return 'revoked';
  if (inv.max_uses != null && inv.uses >= inv.max_uses) return 'used_up';
  if (inv.expires_at && new Date(inv.expires_at).getTime() <= now.getTime()) return 'expired';
  return 'active';
}

export const STATUS_LABEL: Record<InviteStatus, string> = {
  active: 'Active',
  expired: 'Expired',
  used_up: 'Used up',
  revoked: 'Revoked',
};

const plural = (n: number, one: string, many = one + 's') => `${n} ${n === 1 ? one : many}`;

function span(ms: number): string {
  const min = Math.round(ms / 60000);
  if (min < 60) return plural(Math.max(1, min), 'minute');
  const h = Math.round(min / 60);
  if (h < 48) return plural(h, 'hour');
  return plural(Math.round(h / 24), 'day');
}

/** "Never expires", "Expires in 3 days", "Expired 5 hours ago". */
export function formatExpiry(expiresAt: string | null, now = new Date()): string {
  if (!expiresAt) return 'Never expires';
  const ms = new Date(expiresAt).getTime() - now.getTime();
  if (isNaN(ms)) return '';
  return ms > 0 ? `Expires in ${span(ms)}` : `Expired ${span(-ms)} ago`;
}

/** "Not used yet · 1 use", "2 of 5 used", "3 joined · no limit". */
export function usesLabel(uses: number, max: number | null): string {
  if (max == null) return uses ? `${uses} joined · no limit` : 'Not used yet · no limit';
  if (max === 1) return uses ? 'Used' : 'Not used yet · 1 use';
  return `${uses} of ${max} used`;
}

/** What an invite allows: "One use", "Up to 5 people", "No limit". */
export function usesSummary(max: number | null): string {
  if (max == null) return 'No limit';
  return max === 1 ? 'One use' : `Up to ${max} people`;
}

/** The link to share. */
export function inviteURL(token: string, origin = location.origin): string {
  return `${origin}/invite/${token}`;
}

/** The token in a /invite/<token> path, or null. */
export function inviteTokenFrom(path: string): string | null {
  return path.match(/^\/invite\/([A-Za-z0-9_-]{16,128})\/?$/)?.[1] ?? null;
}

export function inviteTitle(inv: Pick<Invite, 'label' | 'group'>): string {
  return inv.label || (inv.group ? `Invite to ${inv.group.name}` : 'Invite link');
}

// ---- users ----

export interface AdminUser extends User {
  last_seen_at: string | null;
  created_via: '' | 'setup' | 'signup' | 'admin' | 'oidc' | 'invite';
  invite_label: string;
  invited_by: string;
  songs: number;
  setlists: number;
  bands: GroupRef[];
}

/** How the account came to be, for the users table. */
export function createdViaLabel(u: Pick<AdminUser, 'created_via' | 'invite_label' | 'invited_by'>, ssoName = 'SSO'): string {
  switch (u.created_via) {
    case 'setup':
      return 'First account';
    case 'signup':
      return 'Signed up';
    case 'admin':
      return 'Added by an admin';
    case 'oidc':
      return `${ssoName} sign-in`;
    case 'invite': {
      const what = u.invite_label ? `Invite "${u.invite_label}"` : 'Invite link';
      return u.invited_by ? `${what} from ${u.invited_by}` : what;
    }
  }
  return '—';
}

// ---- activity log ----

export interface AdminEvent {
  id: number;
  at: string;
  actor_id: number | null;
  actor: string;
  kind: string;
  detail: string;
}

export const EVENT_LABEL: Record<string, string> = {
  'user.created': 'New account',
  'user.deleted': 'Account deleted',
  'user.admin_granted': 'Admin added',
  'user.admin_revoked': 'Admin removed',
  'user.password_reset': 'Password reset',
  'invite.created': 'Invite made',
  'invite.used': 'Invite used',
  'invite.revoked': 'Invite revoked',
  'invite.deleted': 'Invite deleted',
  'backup.restored': 'Backup restored',
  'settings.changed': 'Settings changed',
};

export const eventLabel = (kind: string) => EVENT_LABEL[kind] ?? kind;

// ---- settings ----

export type SettingSource = 'default' | 'environment' | 'admin';

export interface BoolSetting {
  value: boolean;
  source: SettingSource;
  fallback: boolean;
  fallback_source: SettingSource;
  env_var?: string;
  updated_at?: string;
  updated_by?: string;
}

export interface ServerSettings {
  allow_signup: BoolSetting;
  members_can_invite: BoolSetting;
}

export interface EnvStatus {
  public_url: string;
  trust_proxy: boolean;
  oidc: { configured: boolean; name: string; issuer_host: string; auto_create: boolean; admin_group: string; secret_set: boolean };
  navidrome: { configured: boolean; host: string; user: string };
  tempo: { enabled: boolean; getsongbpm_key: boolean };
  enrich: boolean;
  backups: { enabled: boolean; dir: string; copy_dir: string; time: string };
}

export interface SettingsResponse {
  settings: ServerSettings;
  env: EnvStatus;
}

/** Where a setting's value comes from, in words. */
export function sourceLabel(s: BoolSetting): string {
  const onOff = (b: boolean) => (b ? 'on' : 'off');
  switch (s.source) {
    case 'admin':
      return `Set here${s.updated_by ? ` by ${s.updated_by}` : ''}. Without it: ${onOff(s.fallback)} (${s.fallback_source === 'environment' ? `from ${s.env_var}` : 'default'}).`;
    case 'environment':
      return `From ${s.env_var} in the server's environment.`;
  }
  return 'Default.';
}

// ---- stats ----

export interface CountBy {
  key: string;
  count: number;
}

export interface WeekPoint {
  week: string;
  songs_added: number;
  active_users: number;
}

export interface Stats {
  generated_at: string;
  users: { total: number; admins: number; active_7d: number; active_30d: number; new_30d: number; created_via: CountBy[] };
  songs: { total: number; added_7d: number; by_type: CountBy[]; by_instrument: CountBy[] };
  artists: { total: number; enriched: number; with_image: number };
  setlists: { total: number; upcoming_gigs: number };
  bands: { total: number; members: number };
  band_sessions: { live: number; connected: number; started: number };
  imports: { from_ug_7d: number; failures: number; recent_failed_batches: { batch_id: string; owner: string; failures: number; at: string }[] };
  invites: { active: number; total: number; joined: number };
  storage: {
    db_bytes: number;
    wal_bytes: number;
    images_bytes: number;
    backups_bytes: number;
    free_bytes: number | null;
    /** Notebook recordings (older servers don't send these). */
    audio_bytes?: number;
    audio_clips?: number;
    audio_quota_bytes?: number;
    drafts?: number;
  };
  backups: { enabled: boolean; count: number; last_success: string; next_run: string; consecutive_failures: number; warning: string; error?: string };
  integrations: {
    navidrome: { configured: boolean; ok: boolean; version: string; error: string; matched: number; checked: number };
    /** Optional: older servers don't send it. */
    youtube?: { key_set: boolean; searches_today: number; budget: number; units_today: number; cached: number; videos: number };
    tempo: { enabled: boolean; getsongbpm_key: boolean; with_bpm: number; with_length: number };
    search: { indexed: number; trigrams: number; ok: boolean };
    enrich: boolean;
    oidc: { configured: boolean; name: string };
  };
  weeks: WeekPoint[];
  build: { version: string; commit: string; build_date: string; go_version: string; schema: number; sqlite: string; started_at: string; uptime_sec: number };
}

/** A whole percentage of part in total ("—" without a total). */
export function percent(part: number, total: number): string {
  if (!total) return '—';
  return `${Math.round((part / total) * 100)}%`;
}

/** "3d 4h", "5h 12m", "8m". */
export function formatUptime(sec: number): string {
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  if (d) return `${d}d ${h}h`;
  if (h) return `${h}h ${m}m`;
  return `${Math.max(m, 0)}m`;
}

/** A round axis top at or above the largest value: 1, 2, 5, 10, 20, 50… (at least 1). */
export function niceMax(max: number): number {
  if (!(max > 0)) return 1;
  const p = Math.pow(10, Math.floor(Math.log10(max)));
  for (const m of [1, 2, 5, 10]) if (max <= m * p) return m * p;
  return 10 * p;
}

export interface Bar {
  x: number;
  y: number;
  w: number;
  h: number;
  value: number;
}

/**
 * Bars for a chart width × height: equal slots with a gap, heights scaled to
 * niceMax of the values. Non-zero values get at least 2px so they show.
 */
export function bars(values: number[], width: number, height: number, gap = 4): { bars: Bar[]; max: number } {
  const max = niceMax(Math.max(0, ...values));
  const n = values.length;
  if (!n) return { bars: [], max };
  const slot = width / n;
  const w = Math.max(1, slot - gap);
  return {
    max,
    bars: values.map((v, i) => {
      const h = v > 0 ? Math.max(2, (v / max) * height) : 0;
      return { x: i * slot + (slot - w) / 2, y: height - h, w, h, value: v };
    }),
  };
}

/** "Dec 14" for a week's Monday (YYYY-MM-DD). */
export function weekLabel(week: string): string {
  const d = new Date(week + 'T00:00:00Z');
  if (isNaN(d.getTime())) return week;
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' });
}

/** The admin dashboard's tabs, in order. */
export const ADMIN_TABS = [
  { id: 'overview', label: 'Overview' },
  { id: 'users', label: 'Users' },
  { id: 'invites', label: 'Invites' },
  { id: 'backups', label: 'Backups' },
  { id: 'settings', label: 'Settings' },
  { id: 'activity', label: 'Activity' },
] as const;

export type AdminTab = (typeof ADMIN_TABS)[number]['id'];

/** The tab for /admin, /admin/<tab> (and the old /users and /backups pages); null if not an admin page. */
export function adminTabFrom(path: string): AdminTab | null {
  const p = path.replace(/\/+$/, '') || '/';
  if (p === '/admin') return 'overview';
  if (p === '/users') return 'users';
  if (p === '/backups') return 'backups';
  const m = p.match(/^\/admin\/([a-z]+)$/);
  if (m && ADMIN_TABS.some((t) => t.id === m[1])) return m[1] as AdminTab;
  return null;
}
