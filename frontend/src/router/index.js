import { createRouter, createWebHistory } from 'vue-router';
import LoginView from '../views/LoginView.vue';
import DashboardView from '../views/DashboardView.vue';
import DetailView from '../views/DetailView.vue';
import SetupView from '../views/SetupView.vue';
import ForecastView from '../views/ForecastView.vue';
import { getToken } from '../services/auth';

const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: '/login', component: LoginView },
    { path: '/register', component: LoginView },
    { path: '/', component: DashboardView, meta: { requiresAuth: true } },
    { path: '/details', component: DetailView, meta: { requiresAuth: true } },
    { path: '/setup', component: SetupView, meta: { requiresAuth: true } },
    { path: '/forecast', component: ForecastView, meta: { requiresAuth: true } },
  ],
});

router.beforeEach((to) => {
  if (to.meta.requiresAuth && !getToken()) {
    return '/login';
  }
  if ((to.path === '/login' || to.path === '/register') && getToken()) {
    return '/';
  }
});

export default router;
