/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const { mockAxiosInstance } = vi.hoisted(() => ({
  mockAxiosInstance: {
    interceptors: {
      request: { use: vi.fn() },
      response: { use: vi.fn() },
    },
    get: vi.fn(),
    post: vi.fn(),
    put: vi.fn(),
    patch: vi.fn(),
    delete: vi.fn(),
    request: vi.fn(),
  },
}));

vi.mock('axios', () => ({
  default: { create: vi.fn(() => mockAxiosInstance) },
  create: vi.fn(() => mockAxiosInstance),
}));

vi.mock('../../lib/tokenStorage', () => ({
  hasAuthSessionHint: vi.fn(() => true),
  getStoredAccessToken: vi.fn(() => null),
  setStoredAccessToken: vi.fn(),
}));

vi.mock('../../store', () => ({
  store: {
    dispatch: vi.fn((action: any) => ({
      ...action,
      unwrap: () => Promise.reject(new Error('refresh failed')),
    })),
  },
}));

vi.mock('../../store/slices/authSlice', () => ({
  refreshAccessToken: vi.fn(() => ({ type: 'auth/refreshToken' })),
  logout: vi.fn(() => ({ type: 'auth/logout' })),
  markPasswordChangeRequired: vi.fn(() => ({
    type: 'auth/markPasswordChangeRequired',
  })),
}));

vi.mock('../../services/csrfService', () => ({
  default: {
    getOrFetchCsrfToken: vi.fn(),
    getCsrfToken: vi.fn(),
    clearCsrfToken: vi.fn(),
  },
}));

// Importing the module registers the interceptors on the mocked instance.
import '../../services/api';
import { store } from '../../store';
import {
  logout,
  markPasswordChangeRequired,
  refreshAccessToken,
} from '../../store/slices/authSlice';
import csrfService from '../../services/csrfService';

const requestHandler =
  mockAxiosInstance.interceptors.request.use.mock.calls[0][0];
const responseErrorHandler =
  mockAxiosInstance.interceptors.response.use.mock.calls[0][1];

const unauthorized = (url: string) => ({
  response: { status: 401, data: {} },
  config: { url, headers: {} },
});

describe('api 401 interceptor', () => {
  beforeEach(() => {
    vi.mocked(refreshAccessToken).mockClear();
  });

  it('does not re-enter the refresh flow when the refresh call itself 401s', async () => {
    await expect(
      responseErrorHandler(unauthorized('/auth/new_access_token'))
    ).rejects.toBeDefined();

    expect(refreshAccessToken).not.toHaveBeenCalled();
  });

  it('still attempts a refresh when another endpoint 401s', async () => {
    await expect(
      responseErrorHandler(unauthorized('/users/me'))
    ).rejects.toBeDefined();

    expect(refreshAccessToken).toHaveBeenCalled();
  });
});

describe('api error body normalisation', () => {
  const complexityRejection = (errors: string[]) => ({
    response: {
      status: 400,
      data: {
        detail: {
          message: 'Password does not meet complexity requirements.',
          errors,
        },
      },
    },
    config: { url: '/auth/register', headers: {} },
  });

  it('keeps a field_name body as a field-specific error', async () => {
    const error = {
      response: {
        status: 400,
        data: {
          detail: {
            field_name: 'email',
            message: 'Email address is malformed',
          },
        },
      },
      config: { url: '/auth/register', headers: {} },
    };

    await expect(responseErrorHandler(error)).rejects.toBeDefined();

    expect(error.response.data).toEqual({
      status: 'error',
      message: 'Email address is malformed',
      errors: [{ field: 'email', message: 'Email address is malformed' }],
    });
  });

  it('surfaces the policy rules that failed instead of a generic message', async () => {
    const error = complexityRejection([
      'Password must be at least 12 characters long',
      'Password must contain at least one digit',
    ]);

    await expect(responseErrorHandler(error)).rejects.toBeDefined();

    expect(error.response.data).toEqual({
      status: 'error',
      message: 'Password does not meet complexity requirements.',
      errors: [
        { message: 'Password must be at least 12 characters long' },
        { message: 'Password must contain at least one digit' },
      ],
    });
  });

  it('keeps a string detail as the error message', async () => {
    const error = {
      response: {
        status: 404,
        data: { detail: 'Reset token is invalid or has expired' },
      },
      config: { url: '/auth/reset-password', headers: {} },
    };

    await expect(responseErrorHandler(error)).rejects.toBeDefined();

    expect(error.response.data).toEqual({
      status: 'error',
      message: 'Reset token is invalid or has expired',
      errors: [{ message: 'Reset token is invalid or has expired' }],
    });
  });

  it('keeps a structured message when the body has no field_name', async () => {
    const error = {
      response: {
        status: 400,
        data: { detail: { message: 'Account locked until 12:00' } },
      },
      config: { url: '/auth/login', headers: {} },
    };

    await expect(responseErrorHandler(error)).rejects.toBeDefined();

    expect(error.response.data).toEqual({
      status: 'error',
      message: 'Account locked until 12:00',
    });
  });

  it('yields a visible generic message for an unrecognised shape without nesting the original payload', async () => {
    const error = {
      response: { status: 400, data: { detail: { something: 'else' } } },
      config: { url: '/auth/register', headers: {} },
    };

    await expect(responseErrorHandler(error)).rejects.toBeDefined();

    expect(error.response.data).toEqual({
      status: 'error',
      message: 'An unexpected error occurred',
    });
  });

  it('leaves an already-normalised error body unchanged', async () => {
    const error = {
      response: {
        status: 400,
        data: {
          status: 'error',
          message: 'Invalid Current Password',
          errors: [{ message: 'Invalid Current Password' }],
        },
      },
      config: { url: '/auth/change-password', headers: {} },
    };

    await expect(responseErrorHandler(error)).rejects.toBeDefined();

    expect(error.response.data).toEqual({
      status: 'error',
      message: 'Invalid Current Password',
      errors: [{ message: 'Invalid Current Password' }],
    });
  });

  it('uses the generic message when a complexity body has only whitespace as its summary', async () => {
    const error = {
      response: {
        status: 400,
        data: {
          detail: {
            message: '   ',
            errors: ['Password must contain at least one digit'],
          },
        },
      },
      config: { url: '/auth/register', headers: {} },
    };

    await expect(responseErrorHandler(error)).rejects.toBeDefined();

    expect(error.response.data).toEqual({
      status: 'error',
      message: 'An unexpected error occurred',
      errors: [{ message: 'Password must contain at least one digit' }],
    });
  });

  it('yields a visible generic message for an array detail without nesting it', async () => {
    const error = {
      response: {
        status: 422,
        data: {
          detail: [{ loc: ['body', 'password'], msg: 'field required' }],
        },
      },
      config: { url: '/auth/register', headers: {} },
    };

    await expect(responseErrorHandler(error)).rejects.toBeDefined();

    expect(error.response.data).toEqual({
      status: 'error',
      message: 'An unexpected error occurred',
    });
  });

  it('rewrites a whitespace-only string detail to a visible generic message', async () => {
    const error = {
      response: { status: 400, data: { detail: '   ' } },
      config: { url: '/auth/register', headers: {} },
    };

    await expect(responseErrorHandler(error)).rejects.toBeDefined();

    expect(error.response.data).toEqual({
      status: 'error',
      message: 'An unexpected error occurred',
      errors: [{ message: 'An unexpected error occurred' }],
    });
  });
});

describe('api 403 password_change_required', () => {
  beforeEach(() => {
    vi.mocked(store.dispatch).mockClear();
  });

  it('marks the user as flagged and does not log them out', async () => {
    const error = {
      response: {
        status: 403,
        data: {
          detail: {
            code: 'password_change_required',
            message: 'Password change required.',
          },
        },
      },
      config: { url: '/dashboard', headers: {} },
    };

    await expect(responseErrorHandler(error)).rejects.toBeDefined();

    expect(store.dispatch).toHaveBeenCalledWith(markPasswordChangeRequired());
    expect(store.dispatch).not.toHaveBeenCalledWith(logout());
  });
});

// The backend answers every failed password login with one 422 body (ADR 0015).
// Only a correct password learns more: unverified (422) or inactive (403).
const LOGIN_REFUSED_MESSAGE =
  'Email or password is incorrect, or the account is temporarily locked. ' +
  'Try again later or reset your password.';

const loginRejection = (status: number, message: string) => ({
  response: {
    status,
    data: { detail: { field_name: 'email', message } },
  },
  config: { url: '/auth/login', headers: {} },
});

describe('api login refusals', () => {
  beforeEach(() => {
    vi.mocked(store.dispatch).mockClear();
    vi.mocked(refreshAccessToken).mockClear();
  });

  it.each([
    ['the uniform refusal', 422, LOGIN_REFUSED_MESSAGE],
    ['an unverified account', 422, 'Email is not verified.'],
    ['an inactive account', 403, 'Inactive user'],
  ])(
    'surfaces %s as the form error without a refresh or a logout',
    async (_label, status, message) => {
      const error = loginRejection(status, message);

      await expect(responseErrorHandler(error)).rejects.toBeDefined();

      expect(error.response.data).toEqual({
        status: 'error',
        message,
        errors: [{ field: 'email', message }],
      });
      expect(refreshAccessToken).not.toHaveBeenCalled();
      expect(store.dispatch).not.toHaveBeenCalled();
    }
  );
});

// Each CSRF fetch resets the cookie, so concurrent requests must share one
// (#337).
describe('api CSRF token fetch', () => {
  const post = (url: string) => ({
    method: 'post',
    url,
    headers: {} as Record<string, string>,
  });

  /** A token fetch that stays pending until the test resolves it. */
  const pendingFetch = () => {
    let resolve: (token: string) => void = () => {};
    const promise = new Promise<string>((done) => {
      resolve = done;
    });
    return { promise, resolve };
  };

  beforeEach(() => {
    vi.mocked(csrfService.getOrFetchCsrfToken).mockReset();
    vi.mocked(csrfService.clearCsrfToken).mockClear();
  });

  it('is one fetch for two concurrent POSTs with no cached token', async () => {
    const fetch = pendingFetch();
    vi.mocked(csrfService.getOrFetchCsrfToken).mockReturnValue(fetch.promise);

    const requests = [
      requestHandler(post('/auth/new_access_token')),
      requestHandler(post('/auth/logout')),
    ];
    fetch.resolve('shared-token');
    const configs = await Promise.all(requests);

    expect(csrfService.getOrFetchCsrfToken).toHaveBeenCalledTimes(1);
    expect(configs.map((config) => config.headers['X-CSRF-Token'])).toEqual([
      'shared-token',
      'shared-token',
    ]);
  });

  it('is fetched again once the shared one has settled', async () => {
    vi.mocked(csrfService.getOrFetchCsrfToken).mockResolvedValue('token');

    await requestHandler(post('/auth/logout'));
    await requestHandler(post('/auth/logout'));

    expect(csrfService.getOrFetchCsrfToken).toHaveBeenCalledTimes(2);
  });

  it('is one fetch for two concurrent retries after a CSRF refusal', async () => {
    const fetch = pendingFetch();
    vi.mocked(csrfService.getOrFetchCsrfToken).mockReturnValue(fetch.promise);
    const refusal = () => ({
      response: {
        status: 403,
        data: { detail: 'CSRF token validation failed' },
      },
      config: post('/users'),
    });
    const refusals = [refusal(), refusal()];

    // The mocked instance cannot be called to replay the request, so each
    // retry rejects after setting its header.
    const retries = refusals.map((error) =>
      expect(responseErrorHandler(error)).rejects.toBeDefined()
    );
    fetch.resolve('new-token');
    await Promise.all(retries);

    expect(csrfService.clearCsrfToken).toHaveBeenCalledTimes(2);
    expect(csrfService.getOrFetchCsrfToken).toHaveBeenCalledTimes(1);
    expect(
      refusals.map((error) => error.config.headers['X-CSRF-Token'])
    ).toEqual(['new-token', 'new-token']);
  });
});
