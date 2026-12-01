import { StrictMode } from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  AxiosError,
  type AxiosResponse,
  type InternalAxiosRequestConfig,
} from 'axios';

// Session restore on a page load (#337). The real client, interceptors and
// store run against a fake API that, like the real one, resets the CSRF cookie
// on every token fetch and refuses a request carrying an older token.

vi.unmock('axios');

const SIGN_IN_COPY = 'Use your work email to sign in to FastAPI RBAC.';
const SESSION_HINT_KEY = 'auth_session_active';
const LOAD_TIMEOUT = { timeout: 5000 };

const PERMISSIONS = [
  'user.read',
  'user.create',
  'user.update',
  'role.read',
  'permission.read',
];

const account = {
  id: 'u-admin',
  email: 'admin@fastapi-rbac.example',
  first_name: 'Admin',
  last_name: 'QA',
  is_active: true,
  is_superuser: true,
  is_locked: false,
  locked_until: null,
  needs_to_change_password: false,
  verified: true,
  created_at: '2024-01-01T00:00:00Z',
  updated_at: '2024-01-01T00:00:00Z',
  last_changed_password_date: '2026-11-01T00:00:00Z',
  password_expires_at: '2027-01-30T00:00:00Z',
  contact_phone: null,
  number_of_failed_attempts: 0,
  verification_code: null,
  last_updated_by: null,
  roles: [],
  permissions: PERMISSIONS,
};

/** An unsigned token that expires in an hour. */
function accessToken(name: string) {
  const payload = btoa(
    JSON.stringify({ sub: name, exp: Math.floor(Date.now() / 1000) + 3600 })
  );
  return `e30.${payload}.sig`;
}

interface ApiOptions {
  refreshFails?: boolean;
  currentUserFails?: boolean;
  user?: Partial<typeof account>;
}

function fakeApi({
  refreshFails = false,
  currentUserFails = false,
  user = {},
}: ApiOptions = {}) {
  const calls: string[] = [];
  const csrfRefusals: string[] = [];
  const currentUser = { ...account, ...user };
  let csrfCookie = '';
  let csrfIssued = 0;
  let refreshed = 0;

  const adapter = async (
    config: InternalAxiosRequestConfig
  ): Promise<AxiosResponse> => {
    const method = (config.method ?? 'get').toUpperCase();
    const url = config.url ?? '';
    const call = `${method} ${url}`;
    calls.push(call);
    const sentToken = config.headers['X-CSRF-Token'];
    // Answer later than the caller, so requests overlap as they do on a network.
    await new Promise((resolve) => setTimeout(resolve, 5));

    const reply = (status: number, body: unknown) => {
      const response: AxiosResponse = {
        data: body,
        status,
        statusText: String(status),
        headers: {},
        config,
      };
      if (status >= 400) {
        throw new AxiosError(
          `Request failed with status code ${status}`,
          AxiosError.ERR_BAD_REQUEST,
          config,
          null,
          response
        );
      }
      return response;
    };
    const ok = (data: unknown) =>
      reply(200, { status: 'success', message: 'ok', data });

    if (url === '/auth/csrf-token') {
      csrfIssued += 1;
      csrfCookie = `csrf-${csrfIssued}`;
      return ok({ csrf_token: csrfCookie });
    }
    if (method !== 'GET' && sentToken !== csrfCookie) {
      csrfRefusals.push(call);
      return reply(403, { detail: 'CSRF token validation failed' });
    }
    if (url === '/auth/new_access_token') {
      if (refreshFails) {
        return reply(401, { detail: 'Refresh token is invalid' });
      }
      refreshed += 1;
      return ok({
        access_token: accessToken(`refresh-${refreshed}`),
        token_type: 'bearer',
      });
    }
    if (url === '/auth/login') {
      return ok({
        access_token: accessToken('login'),
        token_type: 'bearer',
        user: currentUser,
      });
    }
    if (url === '/users/me') {
      return currentUserFails
        ? reply(500, { detail: 'Server error' })
        : ok(currentUser);
    }
    return ok({ items: [], total: 0, page: 1, size: 100, pages: 0 });
  };

  return {
    adapter,
    calls,
    csrfRefusals,
    count: (call: string) => calls.filter((entry) => entry === call).length,
  };
}

/**
 * The modules as a new page load gets them: a fresh store, which reads the
 * session hint as it starts, and a client with no cached CSRF token.
 */
async function loadModules(options: ApiOptions & { hint?: boolean } = {}) {
  const { hint = true, ...apiOptions } = options;
  if (hint) {
    window.localStorage.setItem(SESSION_HINT_KEY, '1');
  }
  vi.resetModules();
  const { default: App } = await import('../App');
  const { default: api } = await import('../services/api');
  const { store } = await import('../store');
  const slice = await import('../store/slices/authSlice');
  const server = fakeApi(apiOptions);
  api.defaults.adapter = server.adapter;
  return { App, store, slice, server };
}

/** Records every URL the router writes and whether Sign in ever appeared. */
function watchNavigation() {
  const visited: string[] = [];
  let signInShown = false;
  for (const method of ['pushState', 'replaceState'] as const) {
    const original = window.history[method].bind(window.history);
    vi.spyOn(window.history, method).mockImplementation((data, unused, url) => {
      visited.push(String(url));
      original(data, unused, url);
    });
  }
  const observer = new MutationObserver(() => {
    signInShown ||= document.body.textContent?.includes(SIGN_IN_COPY) ?? false;
  });
  observer.observe(document.body, { childList: true, subtree: true });
  return {
    visited,
    signInShown: () => signInShown,
    stop: () => observer.disconnect(),
  };
}

/** Loads the app at `path`, as `main.tsx` does. */
async function reload(path: string, options: ApiOptions = {}) {
  window.history.pushState({}, '', path);
  const modules = await loadModules(options);
  const navigation = watchNavigation();
  const { App } = modules;
  render(
    <StrictMode>
      <App />
    </StrictMode>
  );
  return { ...modules, navigation };
}

const currentUrl = () =>
  `${window.location.pathname}${window.location.search}${window.location.hash}`;

/** Waits for the restore to settle and its requests to stop. */
async function restored(
  store: Awaited<ReturnType<typeof loadModules>>['store']
) {
  await waitFor(() => {
    expect(store.getState().auth.restoreStatus).toBe('done');
  }, LOAD_TIMEOUT);
  await new Promise((resolve) => setTimeout(resolve, 50));
}

describe('Session restore on page load', () => {
  beforeEach(() => {
    window.localStorage.clear();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('is restoring from the first render only when a session hint exists', async () => {
    const hinted = await loadModules();
    expect(hinted.store.getState().auth.restoreStatus).toBe('restoring');

    window.localStorage.clear();
    const fresh = await loadModules({ hint: false });
    expect(fresh.store.getState().auth.restoreStatus).toBe('idle');
    await fresh.store.dispatch(fresh.slice.restoreSession());
    expect(fresh.server.calls).toEqual([]);
    expect(fresh.store.getState().auth.restoreStatus).toBe('idle');
  });

  it('sends one refresh and one CSRF fetch for a reload in StrictMode', async () => {
    const { store, server } = await reload('/dashboard/profile');

    await restored(store);

    expect(server.count('POST /auth/new_access_token')).toBe(1);
    expect(server.count('GET /auth/csrf-token')).toBeLessThanOrEqual(1);
    expect(server.csrfRefusals).toEqual([]);
  });

  it('resolves concurrent refreshes from one request with one result', async () => {
    const { store, slice, server } = await loadModules();

    const results = await Promise.all(
      [1, 2, 3].map(() => store.dispatch(slice.refreshAccessToken()).unwrap())
    );

    expect(server.count('POST /auth/new_access_token')).toBe(1);
    expect(new Set(results.map((result) => result.access_token)).size).toBe(1);
    expect(store.getState().auth.isAuthenticated).toBe(true);
  });

  it('rejects every concurrent refresh and signs out when the one request fails', async () => {
    const { store, slice, server } = await loadModules({ refreshFails: true });

    const results = await Promise.allSettled(
      [1, 2, 3].map(() => store.dispatch(slice.refreshAccessToken()).unwrap())
    );

    expect(server.count('POST /auth/new_access_token')).toBe(1);
    expect(results.map((result) => result.status)).toEqual([
      'rejected',
      'rejected',
      'rejected',
    ]);
    expect(store.getState().auth.isAuthenticated).toBe(false);
    expect(store.getState().auth.accessToken).toBeNull();
    expect(window.localStorage.getItem(SESSION_HINT_KEY)).toBeNull();
  });

  it('sends a new refresh once the shared one has settled', async () => {
    const { store, slice, server } = await loadModules();

    await store.dispatch(slice.refreshAccessToken()).unwrap();
    await store.dispatch(slice.refreshAccessToken()).unwrap();

    expect(server.count('POST /auth/new_access_token')).toBe(2);
  });

  it.each([
    ['/dashboard/account/profile', '/dashboard/account/profile'],
    // An old address the app itself redirects to the Profile tab.
    ['/dashboard/profile', '/dashboard/account/profile'],
    ['/dashboard/users', '/dashboard/users'],
    [
      '/dashboard/users?status=Expiring#list',
      '/dashboard/users?status=Expiring#list',
    ],
  ])(
    'stays on %s after a successful restore, never showing Sign in',
    async (loaded, expected) => {
      const { store, navigation } = await reload(loaded);

      await restored(store);
      navigation.stop();

      expect(currentUrl()).toBe(expected);
      expect(navigation.signInShown()).toBe(false);
      expect(
        navigation.visited.filter((url) => url.startsWith('/login'))
      ).toEqual([]);
      expect(screen.getByRole('navigation', { name: 'Main' })).toBeVisible();
    }
  );

  it('returns to the loaded route after Sign in when no session can be restored', async () => {
    const loaded = '/dashboard/users?status=Expiring#list';
    const { store, server } = await reload(loaded, { refreshFails: true });

    expect(
      await screen.findByText(SIGN_IN_COPY, {}, LOAD_TIMEOUT)
    ).toBeInTheDocument();
    expect(currentUrl()).toBe('/login');
    expect(window.history.state.usr.from).toMatchObject({
      pathname: '/dashboard/users',
      search: '?status=Expiring',
      hash: '#list',
    });
    expect(server.count('POST /auth/new_access_token')).toBe(1);

    const user = userEvent.setup();
    await user.type(screen.getByLabelText('Email'), account.email);
    await user.type(screen.getByLabelText('Password'), 'CorrectPassword!42');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));

    await waitFor(() => {
      expect(store.getState().auth.isAuthenticated).toBe(true);
      expect(currentUrl()).toBe(loaded);
    });
    expect(
      await screen.findByRole('navigation', { name: 'Main' })
    ).toBeInTheDocument();
  });

  it('sends a user who must change their password to that page', async () => {
    const { store } = await reload('/dashboard/users', {
      user: { needs_to_change_password: true },
    });

    expect(
      await screen.findByRole(
        'heading',
        { name: 'Set a new password' },
        LOAD_TIMEOUT
      )
    ).toBeInTheDocument();
    await restored(store);
    expect(currentUrl()).toBe('/change-password-required');
  });

  it('shows no session-expired alert on a reloaded Security tab', async () => {
    const { store, server } = await reload('/dashboard/account/security');

    await restored(store);

    expect(
      screen.getByRole('button', { name: 'Update password' })
    ).toBeInTheDocument();
    expect(screen.queryByText(/session expired/i)).not.toBeInTheDocument();
    expect(store.getState().auth.error).toBeNull();
    expect(server.csrfRefusals).toEqual([]);
  });

  it('settles on Sign in when the user cannot be read after a good refresh', async () => {
    const { store, navigation } = await reload('/dashboard/users', {
      currentUserFails: true,
    });

    expect(
      await screen.findByText(SIGN_IN_COPY, {}, LOAD_TIMEOUT)
    ).toBeInTheDocument();
    await restored(store);
    const writes = navigation.visited.length;
    await new Promise((resolve) => setTimeout(resolve, 100));
    navigation.stop();

    expect(currentUrl()).toBe('/login');
    // The redirects stop: no loop between Sign in and the dashboard.
    expect(navigation.visited).toHaveLength(writes);
  });
});
