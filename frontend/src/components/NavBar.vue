<script setup>
import { RouterLink, useRouter } from "vue-router";
import {
  LayoutDashboardIcon,
  ChartLineIcon,
  LogOutIcon,
  SettingsIcon,
  TrendingUpIcon,
  ZapIcon,
} from "@lucide/vue";
import { getUser, logout } from "@/services/auth";
import { useSocketConnection } from "@/composables/useSocketConnection";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";

const router = useRouter();
const user = getUser();
const { connected } = useSocketConnection();

const tabs = [
  { to: "/", label: "Dashboard", icon: LayoutDashboardIcon },
  { to: "/details", label: "Details", icon: ChartLineIcon },
  { to: "/forecast", label: "Forecast", icon: TrendingUpIcon },
  { to: "/setup", label: "Setup", icon: SettingsIcon },
];

function onLogout() {
  logout();
  router.push("/login");
}
</script>

<template>
  <header
    class="sticky top-0 z-40 border-b border-border bg-background/85 backdrop-blur supports-backdrop-filter:bg-background/70"
  >
    <div
      class="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 flex flex-wrap items-center gap-x-6 gap-y-2 py-2.5 lg:flex-nowrap"
    >
      <!-- App name -->
      <RouterLink
        to="/"
        class="flex items-center gap-2 shrink-0 text-foreground font-bold tracking-tight rounded-md outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
      >
        <span class="flex size-7 items-center justify-center rounded-lg bg-primary text-primary-foreground">
          <ZapIcon class="size-4" />
        </span>
        Energy Monitor
      </RouterLink>

      <!-- Tabs: own full-width row on mobile (scrolls sideways), inline from lg up -->
      <nav
        aria-label="Pages"
        class="order-last w-full lg:order-none lg:w-auto lg:flex-1 -mx-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        <ul class="flex items-center gap-1 px-1 m-0 list-none">
          <li v-for="tab in tabs" :key="tab.to" class="flex-1 shrink-0 sm:flex-none">
            <RouterLink
              :to="tab.to"
              class="flex sm:inline-flex h-8 items-center justify-center gap-1.5 rounded-lg px-2 sm:px-3 text-sm font-medium whitespace-nowrap text-muted-foreground transition-colors hover:bg-muted hover:text-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
              exact-active-class="bg-muted text-foreground! shadow-[inset_0_-2px_0_var(--primary)]"
            >
              <component :is="tab.icon" class="hidden sm:block size-4" />
              {{ tab.label }}
            </RouterLink>
          </li>
        </ul>
      </nav>

      <!-- Status, user, log out -->
      <div class="ml-auto flex items-center gap-3 shrink-0">
        <Badge :variant="connected ? 'connected' : 'disconnected'">
          {{ connected ? "Connected" : "Disconnected" }}
        </Badge>
        <span v-if="user" class="hidden sm:inline text-sm text-muted-foreground truncate max-w-40">
          {{ user.username }}
        </span>
        <Button variant="outline" size="sm" @click="onLogout" aria-label="Log out">
          <LogOutIcon data-icon="inline-start" />
          <span class="hidden sm:inline">Log out</span>
        </Button>
      </div>
    </div>
  </header>
</template>
