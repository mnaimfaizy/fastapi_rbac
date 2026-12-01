import axios, { AxiosError } from 'axios';
import {
  hasAuthSessionHint,
  getStoredAccessToken,
  setStoredAccessToken,
} from '../lib/tokenStorage';
import { store } from '../store';
import {
  refreshAccessToken,
  logout,
  markPasswordChangeRequired,
} from '../store/slices/authSlice';
import csrfService from './csrfService';

// Define error response interface to match backend format
export interface ErrorDetail {
  field?: string;
  code?: string;
  message: string;
}

interface ErrorResponseData {
  status?: string;
  message?: string;
  errors?: ErrorDetail[];
  detail?:
    | {
        field_name?: string;
        message?: string;
      }
    | string;
  [key: string]: unknown;
}

/** A 400 from any password-setting path: the summary plus the policy rules that failed. */
interface PasswordComplexityDetail {
  message: string;
  errors: string[];
}

const isPasswordComplexityDetail = (
  detail: unknown
): detail is PasswordComplexityDetail => {
  if (typeof detail !== 'object' || detail === null) return false;
  const candidate = detail as { message?: unknown; errors?: unknown };
  return (
    typeof candidate.message === 'string' &&
    Array.isArray(candidate.errors) &&
    candidate.errors.every((entry) => typeof entry === 'string')
  );
};

/** 403 detail code for a user holding a temporary password (#273, ADR 0014). */
export const PASSWORD_CHANGE_REQUIRED_CODE = 'password_change_required';

const isPasswordChangeRequired = (
  error: AxiosError<ErrorResponseData>
): boolean => {
  if (error.response?.status !== 403) return false;
  const detail: unknown = error.response.data?.detail;
  return (
    typeof detail === 'object' &&
    detail !== null &&
    (detail as { code?: unknown }).code === PASSWORD_CHANGE_REQUIRED_CODE
  );
};

export interface SuccessResponse<T> {
  status: string;
  message: string;
  data: T;
  meta?: Record<string, unknown>;
}

/** Cookie-based refresh endpoint; excluded from the 401 refresh retry flow. */
const REFRESH_ENDPOINT = '/auth/new_access_token';

const GENERIC_ERROR_MESSAGE = 'An unexpected error occurred';

const visibleMessage = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() ? value.trim() : null;

const api = axios.create({
  baseURL: import.meta.env.VITE_API_BASE_URL || 'http://localhost:8000/api/v1',
  headers: {
    'Content-Type': 'application/json',
  },
  withCredentials: true, // Essential for CSRF cookies to be sent
});

/** The CSRF token fetch in flight, shared by every request waiting on it. */
let csrfInFlight: Promise<string> | null = null;

// Each fetch resets the CSRF cookie, so parallel fetches leave all but one
// request sending a token that no longer matches it (#337).
const sharedCsrfToken = (): Promise<string> => {
  csrfInFlight ??= csrfService.getOrFetchCsrfToken().finally(() => {
    csrfInFlight = null;
  });
  return csrfInFlight;
};

// Request interceptor
api.interceptors.request.use(
  async (config) => {
    const token = getStoredAccessToken();
    if (token) {
      config.headers.Authorization = `Bearer ${token}`;
    }

    // Add CSRF token for state-changing operations
    if (
      ['post', 'put', 'patch', 'delete'].includes(
        config.method?.toLowerCase() || ''
      )
    ) {
      try {
        const csrfToken = await sharedCsrfToken();
        config.headers['X-CSRF-Token'] = csrfToken;
      } catch (error) {
        console.error('Failed to get CSRF token:', error);
        // Continue with request without CSRF token
        // Backend will return 403 if CSRF is required
      }
    }

    return config;
  },
  (error) => Promise.reject(error)
);

// Response interceptor
api.interceptors.response.use(
  (response) => response,
  async (error: AxiosError<ErrorResponseData>) => {
    const originalRequest = error.config as typeof error.config & {
      _retry?: boolean;
    };

    // Read before the body is normalised below, which drops `code`.
    const passwordChangeRequired = isPasswordChangeRequired(error);

    // Transform error response to our standardized format
    if (error.response?.data) {
      const responseData = error.response.data as ErrorResponseData;

      // If it's already in our format, keep it
      if (
        responseData.status === 'error' &&
        visibleMessage(responseData.message)
      ) {
        // Keep as is
      }
      // Handle structured error format from backend
      else if (responseData.detail) {
        let errorMessage = '';
        const fieldMessage =
          typeof responseData.detail === 'object'
            ? visibleMessage(responseData.detail.message)
            : null;
        if (
          typeof responseData.detail === 'object' &&
          responseData.detail.field_name &&
          fieldMessage
        ) {
          // Handle field-specific errors
          errorMessage = fieldMessage;
          error.response.data = {
            status: 'error',
            message: errorMessage,
            errors: [
              {
                field: responseData.detail.field_name,
                message: errorMessage,
              },
            ],
          };
        } else if (isPasswordComplexityDetail(responseData.detail)) {
          // Password-complexity rejections: {message, errors[]}. Without this
          // branch they fell through to the generic handler and the user was
          // told "An unexpected error occurred" instead of which rule failed.
          errorMessage =
            visibleMessage(responseData.detail.message) ||
            GENERIC_ERROR_MESSAGE;
          error.response.data = {
            status: 'error',
            message: errorMessage,
            errors: responseData.detail.errors.map((message) => ({ message })),
          };
        } else if (typeof responseData.detail === 'string') {
          // Handle string error messages
          errorMessage =
            visibleMessage(responseData.detail) || GENERIC_ERROR_MESSAGE;
          error.response.data = {
            status: 'error',
            message: errorMessage,
            errors: [
              {
                message: errorMessage,
              },
            ],
          };
        } else {
          // Totality: keep a specific message when the unrecognised object
          // still carries one. Never nest the original payload under `detail`.
          const detailRecord =
            typeof responseData.detail === 'object' &&
            responseData.detail !== null &&
            !Array.isArray(responseData.detail)
              ? (responseData.detail as { message?: unknown })
              : null;
          errorMessage =
            visibleMessage(detailRecord?.message) || GENERIC_ERROR_MESSAGE;
          error.response.data = {
            status: 'error',
            message: errorMessage,
          };
        }
      }
    }

    // Handle 401 (Unauthorized) - Token refresh flow.
    // The refresh endpoint itself must never re-enter this branch: it returns 401
    // for a missing/expired refresh cookie, and each retry carries a fresh config
    // (so `_retry` cannot stop it), which would recurse indefinitely.
    const isRefreshRequest = (originalRequest?.url ?? '').includes(
      REFRESH_ENDPOINT
    );
    if (
      error.response?.status === 401 &&
      !originalRequest?._retry &&
      !isRefreshRequest
    ) {
      if (originalRequest) {
        originalRequest._retry = true;

        try {
          // Only attempt cookie refresh when a prior login set the session hint
          if (!hasAuthSessionHint()) {
            store.dispatch(logout());
            return Promise.reject(error);
          }

          const response = await store.dispatch(refreshAccessToken()).unwrap();
          if (response && response.access_token) {
            setStoredAccessToken(response.access_token);
            if (originalRequest?.headers) {
              originalRequest.headers.Authorization = `Bearer ${response.access_token}`;
              return api(originalRequest);
            }
          }

          store.dispatch(logout());
          return Promise.reject(error);
        } catch (refreshError) {
          console.error('Token refresh failed:', refreshError);
          store.dispatch(logout());
          return Promise.reject(error);
        }
      }
    }

    // A temporary password (ADR 0014): keep the session, flag the user, and let
    // the route guard send them to the change-password-required page.
    if (passwordChangeRequired) {
      store.dispatch(markPasswordChangeRequired());
      return Promise.reject(error);
    }

    // Handle 403 (Forbidden) - CSRF and Authorization errors
    if (error.response?.status === 403) {
      const responseData = error.response.data as ErrorResponseData;

      // Check if it's a CSRF token error
      const errorMessage = responseData?.message || responseData?.detail;
      const isCSRFError =
        typeof errorMessage === 'string' &&
        (errorMessage.toLowerCase().includes('csrf') ||
          errorMessage.toLowerCase().includes('token invalid'));

      if (isCSRFError && !originalRequest?._retry) {
        // Clear cached CSRF token and retry with new one
        originalRequest._retry = true;
        csrfService.clearCsrfToken();

        try {
          const newCSRFToken = await sharedCsrfToken();
          if (originalRequest?.headers) {
            originalRequest.headers['X-CSRF-Token'] = newCSRFToken;
            return api(originalRequest);
          }
        } catch (csrfError) {
          console.error('CSRF token refresh failed:', csrfError);
          return Promise.reject(error);
        }
      }

      // Check for auth token errors
      if (
        (typeof responseData === 'object' &&
          responseData?.message?.toLowerCase().includes('token')) ||
        (responseData?.detail &&
          typeof responseData.detail === 'object' &&
          responseData.detail?.message?.toLowerCase().includes('token'))
      ) {
        store.dispatch(logout());
      }
    }

    return Promise.reject(error);
  }
);

export default api;
