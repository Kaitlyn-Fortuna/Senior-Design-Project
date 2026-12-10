
import { createRouter, createWebHistory } from 'vue-router';

import LoginView from '../views/LoginView.vue';
import DashboardView from '../views/DashboardView.vue';
import DetailView from '../views/DetailView.vue';
import SetupView from '../views/SetupView.vue';
import ForecastView from '../views/ForecastView.vue';

import { getToken, logout } from '../services/auth';

const API_URL = import.meta.env.VITE_API_URL || '';

const router = createRouter({
  history: createWebHistory(),

  routes: [
    {
      path: '/login',
      component: LoginView,
      meta: { requiresGuest: true },
    },
    {
      path: '/register',
      component: LoginView,
      meta: { requiresGuest: true },
    },
    {
      path: '/',
      component: DashboardView,
      meta: { requiresAuth: true },
    },
    {
      path: '/details',
      component: DetailView,
      meta: { requiresAuth: true },
    },
    {
      path: '/setup',
      component: SetupView,
      meta: { requiresAuth: true },
    },
    {
      path: '/forecast',
      component: ForecastView,
      meta: { requiresAuth: true },
    },
  ],
});

// Cache successful validation for the current token.
let validatedToken = null;

async function validateSession(token) {
  if (!token) return false;

  if (validatedToken === token) {
    return true;
  }

  try {
    const response = await fetch(`${API_URL}/api/auth/me`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
      },
    });

    if (response.status === 401) {
      logout();
      validatedToken = null;
      return false;
    }

    if (!response.ok) {
      return false;
    }

    const data = await response.json();

    if (!data.user) {
      logout();
      validatedToken = null;
      return false;
    }

    validatedToken = token;
    return true;

  } catch (error) {
    console.error('Session validation failed:', error);
    return false;
  }
}

// Check authentication before every navigation.
router.beforeEach(async (to) => {
  const token = getToken();

  // No token: protected pages cannot be accessed.
  if (!token) {
    validatedToken = null;

    if (to.meta.requiresAuth) {
      return '/login';
    }

    return true;
  }

  // Verify that the stored token is actually valid.
  const isValid = await validateSession(token);

  if (!isValid) {
    if (to.meta.requiresAuth) {
      return '/login';
    }

    return true;
  }

  // Valid session: don't show login or registration.
  if (to.meta.requiresGuest) {
    return '/';
  }

  return true;
});

export default router;
