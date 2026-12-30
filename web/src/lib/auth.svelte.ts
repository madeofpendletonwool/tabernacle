// Who is signed in, and what the server allows. Loaded once at boot.

export interface User {
  id: number;
  username: string;
  display_name: string;
  is_admin: boolean;
  has_password: boolean;
  oidc_linked: boolean;
  created_at: string;
}

export interface AuthState {
  loaded: boolean;
  setup_needed: boolean;
  signup: boolean;
  oidc: { enabled: boolean; name: string };
  user: User | null;
  /** The server confirmed who's signed in (false: started offline from the saved copy). */
  verified: boolean;
  /** Admins: the server's backups are failing. */
  backup_warning?: string;
  /** May make account invite links (admins, or everyone when the server allows it). */
  can_invite?: boolean;
}

export const auth = $state<AuthState>({
  loaded: false,
  setup_needed: false,
  signup: false,
  oidc: { enabled: false, name: '' },
  user: null,
  verified: false,
});

// The last person signed in on this device, so the app can open offline.
const LAST_USER = 'sg.offline.user';
/** Signed out while offline: tell the server once it's reachable. */
export const PENDING_LOGOUT = 'sg.offline.logout';

export function rememberUser(u: User) {
  localStorage.setItem(LAST_USER, JSON.stringify(u));
}
export function forgetUser() {
  localStorage.removeItem(LAST_USER);
}
function rememberedUser(): User | null {
  try {
    return JSON.parse(localStorage.getItem(LAST_USER) || 'null');
  } catch {
    return null;
  }
}

// With a saved copy, don't keep someone waiting on a bad connection.
const OFFLINE_BOOT_MS = 2500;

export async function loadAuth() {
  if (localStorage.getItem(PENDING_LOGOUT)) {
    try {
      const r = await fetch('/api/auth/logout', { method: 'POST', headers: { 'X-Requested-With': 'fetch' } });
      if (r.ok) localStorage.removeItem(PENDING_LOGOUT);
    } catch {}
  }
  const apply = (state: Omit<AuthState, 'loaded' | 'verified'>) => Object.assign(auth, state, { loaded: true, verified: true });
  const request = fetch('/api/auth/state', { cache: 'no-store' }).then(async (res) => {
    if (res.status >= 502 && res.status <= 504) throw new Error("it isn't responding");
    if (!res.ok) throw new Error(`Server error (${res.status})`);
    return res.json();
  });
  const last = rememberedUser();
  if (!last) {
    apply(
      await request.catch((e: Error) => {
        throw e instanceof TypeError ? new Error(navigator.onLine ? "it isn't responding" : "you're offline") : e;
      }),
    );
    return;
  }
  // Someone was signed in here before: if the server doesn't answer quickly,
  // open their saved copy and keep listening for it.
  const timeout = new Promise<'slow'>((r) => setTimeout(() => r('slow'), navigator.onLine ? OFFLINE_BOOT_MS : 0));
  const first = await Promise.race([request.catch(() => 'down' as const), timeout]);
  if (first !== 'slow' && first !== 'down') {
    apply(first);
    return;
  }
  Object.assign(auth, { loaded: true, verified: false, user: last });
  request.then(
    (state) => {
      // Still the same person: carry on. Signed out meanwhile: handled like
      // any expired session (keep reading, sign in to sync).
      if (state.user?.id === last.id) apply(state);
      else Object.assign(auth, { ...state, user: auth.user, loaded: true });
    },
    () => {},
  );
}

/** Where SSO should bring the browser back to. */
export function ssoHref(): string {
  return '/api/auth/oidc/login?next=' + encodeURIComponent(location.pathname + location.search);
}
