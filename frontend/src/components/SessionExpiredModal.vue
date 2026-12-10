
<script setup>
import { ref, onMounted, onUnmounted } from "vue";

const visible = ref(false);

function showModal() {
  visible.value = true;
}

function signIn() {
  window.location.replace("/login");
}

onMounted(() => {
  window.addEventListener(
    "auth:session-expired",
    showModal
  );
});

onUnmounted(() => {
  window.removeEventListener(
    "auth:session-expired",
    showModal
  );
});
</script>

<template>
  <div
    v-if="visible"
    class="modal-overlay"
  >
    <div
      class="modal-content"
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="session-title"
    >
      <div class="modal-icon">!</div>

      <h2 id="session-title">
        Session Expired
      </h2>

      <p>
        Your session has expired. For your security,
        please sign in again to continue.
      </p>

      <button @click="signIn">
        Sign In
      </button>
    </div>
  </div>
</template>

<style scoped>
.modal-overlay {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.65);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 99999;
  padding: 20px;
}

.modal-content {
  background: var(--surface, #ffffff);
  color: var(--text, #111827);
  width: 100%;
  max-width: 400px;
  padding: 32px;
  border-radius: 14px;
  text-align: center;
  box-shadow: 0 15px 50px rgba(0, 0, 0, 0.3);
}

.modal-icon {
  width: 48px;
  height: 48px;
  border-radius: 50%;
  background: #fee2e2;
  color: #dc2626;
  font-size: 30px;
  font-weight: bold;
  display: flex;
  align-items: center;
  justify-content: center;
  margin: 0 auto 16px;
}

.modal-content h2 {
  margin: 0 0 12px;
  font-size: 22px;
}

.modal-content p {
  margin-bottom: 24px;
  line-height: 1.5;
  opacity: 0.8;
}

.modal-content button {
  width: 100%;
  padding: 12px;
  background: #2563eb;
  color: white;
  border: none;
  border-radius: 8px;
  font-size: 16px;
  font-weight: 600;
  cursor: pointer;
}

.modal-content button:hover {
  background: #1d4ed8;
}
</style>
