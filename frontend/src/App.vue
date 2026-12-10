
<script setup>
import { watch } from "vue";
import { useRoute } from "vue-router";

import { getToken } from "./services/auth";
import { connectSocket } from "./services/socket";

import ChatWidget from "./components/ChatWidget.vue";
import NavBar from "./components/NavBar.vue";
import SessionExpiredModal from "./components/SessionExpiredModal.vue";

const route = useRoute();

watch(
  () => route.meta.requiresAuth,
  (requiresAuth) => {
    if (requiresAuth && getToken()) {
      connectSocket();
    }
  },
  { immediate: true }
);
</script>

<template>
  <NavBar v-if="route.meta.requiresAuth" />

  <router-view />

  <ChatWidget v-if="route.meta.requiresAuth" />

  <SessionExpiredModal />
</template>
