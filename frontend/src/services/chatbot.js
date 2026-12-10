
import { authenticatedFetch } from "./auth";

const API_URL = import.meta.env.VITE_API_URL || "";

/**
 * Sends the conversation and streams the assistant's reply.
 *
 * @param {Array} message
 * @param {object} options
 * @returns {Promise<string>}
 */
export async function sendChatMessage(
  message,
  {
    page,
    context,
    onDelta,
    onStatus,
    signal,
  } = {}
) {
  const response = await authenticatedFetch(
    `${API_URL}/api/chat`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        message,
        page,
        context,
      }),
      signal,
    }
  );

  if (!response.ok || !response.body) {
    const data = await response.json().catch(() => ({}));

    throw new Error(
      data.error || "Failed to send chat message"
    );
  }

  const reader = response.body
    .pipeThrough(new TextDecoderStream())
    .getReader();

  let buffer = "";
  let reply = "";
  let finished = false;

  const handle = (line) => {
    if (!line.trim()) return;

    const event = JSON.parse(line);

    if (event.error) {
      throw new Error(event.error);
    }

    if (event.done) {
      finished = true;
    }

    if (event.status) {
      onStatus?.(event.status);
    }

    if (event.delta) {
      reply += event.delta;
      onDelta?.(event.delta);
    }
  };

  for (;;) {
    const { value, done } = await reader.read();

    if (done) break;

    buffer += value;

    const lines = buffer.split("\n");

    buffer = lines.pop();

    lines.forEach(handle);
  }

  handle(buffer);

  if (!finished) {
    throw new Error("The reply was interrupted");
  }

  return reply;
}

/**
 * Short inline summary of one section of a page.
 */
export async function requestSummary(section, data) {
  const response = await authenticatedFetch(
    `${API_URL}/api/chat/summarize`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        section,
        data,
      }),
    }
  );

  const body = await response.json().catch(() => ({}));

  if (!response.ok) {
    throw new Error(body.error || "Failed to summarize");
  }

  return body.summary;
}
