
import { disconnectSocket } from "./socket";

const TOKEN_KEY = "em_token";
const USER_KEY = "em_user";
const OAUTH_ERROR_KEY = "em_oauth_error";

const API_URL = import.meta.env.VITE_API_URL || "";

const OAUTH_ERRORS = {
  google: "Google sign-in failed or was cancelled. Please try again.",
  google_not_configured: "Google sign-in is not configured on the server.",
};

// Prevent repeated expiration events.
let sessionExpired = false;

export function getToken() {
  return localStorage.getItem(TOKEN_KEY);
}

export function getUser() {
  try {
    return JSON.parse(localStorage.getItem(USER_KEY) || "null");
  } catch {
    return null;
  }
}

export async function login(username, password) {
  const response = await fetch(`${API_URL}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username, password }),
  });

  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    throw new Error(data.error || "Login failed");
  }

  sessionExpired = false;

  localStorage.setItem(TOKEN_KEY, data.token);
  localStorage.setItem(USER_KEY, JSON.stringify(data.user));

  return data.user;
}

export function logout() {
  disconnectSocket();

  localStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(USER_KEY);
}

/**
 * Handle an expired or invalid authenticated session.
 */
export function handleSessionExpired() {
  if (sessionExpired || !getToken()) return;

  sessionExpired = true;

  logout();

  window.dispatchEvent(
    new Event("auth:session-expired")
  );
}

/**
 * Centralized fetch for protected API endpoints.
 * Automatically handles HTTP 401 responses.
 */
export async function authenticatedFetch(url, options = {}) {
  const headers = new Headers(options.headers || {});
  const token = getToken();

  if (token) {
    headers.set("Authorization", `Bearer ${token}`);
  }

  const response = await fetch(url, {
    ...options,
    headers,
  });

  if (response.status === 401) {
    handleSessionExpired();
  }

  return response;
}

/**
 * Register a new user account.
 */
export async function register(username, email, password) {
  const response = await fetch(`${API_URL}/api/auth/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username, email, password }),
  });

  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    throw new Error(
      data.error ||
        "Registration failed. Backend endpoint POST /api/auth/register is not yet implemented."
    );
  }

  if (data.token) {
    sessionExpired = false;

    localStorage.setItem(TOKEN_KEY, data.token);
    localStorage.setItem(USER_KEY, JSON.stringify(data.user));
  }

  return data.user;
}

/**
 * Start Google OAuth.
 */
export function loginWithGoogle() {
  window.location.href = `${API_URL}/api/auth/google`;
}

/**
 * Retrieve and clear Google OAuth errors.
 */
export function consumeOAuthError() {
  const message = sessionStorage.getItem(OAUTH_ERROR_KEY);

  sessionStorage.removeItem(OAUTH_ERROR_KEY);

  return message;
}

/**
 * Complete Google OAuth login.
 */
export async function completeOAuthLogin() {
  const params = new URLSearchParams(window.location.search);

  const token = params.get("token");
  const error = params.get("error");

  if (!token && !error) return;

  window.history.replaceState(
    {},
    "",
    window.location.pathname
  );

  if (error) {
    sessionStorage.setItem(
      OAUTH_ERROR_KEY,
      OAUTH_ERRORS[error] || "Sign-in failed."
    );

    return;
  }

  try {
    const response = await fetch(`${API_URL}/api/auth/me`, {
      headers: {
        Authorization: `Bearer ${token}`,
      },
    });

    const data = await response.json();

    if (!response.ok || !data.user) {
      throw new Error("Bad response");
    }

    sessionExpired = false;

    localStorage.setItem(TOKEN_KEY, token);
    localStorage.setItem(USER_KEY, JSON.stringify(data.user));

    window.location.replace("/");
  } catch {
    sessionStorage.setItem(
      OAUTH_ERROR_KEY,
      "Could not complete Google sign-in."
    );
  }
}
