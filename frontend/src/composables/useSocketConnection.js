import { onMounted, onUnmounted, ref } from "vue";
import { connectSocket } from "@/services/socket";

/**
 * Whether the shared socket is connected. Only listens to connect/disconnect,
 * so it can sit beside useLiveReadings without doubling the reading handlers.
 */
export function useSocketConnection() {
  const connected = ref(false);

  const onConnect = () => (connected.value = true);
  const onDisconnect = () => (connected.value = false);

  // Kept locally: logout() clears the shared socket before this unmounts
  let socket = null;

  onMounted(() => {
    socket = connectSocket();
    connected.value = socket.connected;
    socket.on("connect", onConnect);
    socket.on("disconnect", onDisconnect);
  });

  onUnmounted(() => {
    if (!socket) return;
    socket.off("connect", onConnect);
    socket.off("disconnect", onDisconnect);
  });

  return { connected };
}
