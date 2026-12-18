// Audio pronunciation. Needs TTS_API_KEY (OpenAI-compatible /audio/speech). Without it the bot sends text only.

export async function speak(env, text) {
  if (!env.TTS_API_KEY) return null;
  const r = await fetch((env.TTS_URL || "https://api.openai.com/v1/audio/speech"), {
    method: "POST",
    headers: { Authorization: `Bearer ${env.TTS_API_KEY}`, "content-type": "application/json" },
    body: JSON.stringify({ model: env.TTS_MODEL || "tts-1", voice: env.TTS_VOICE || "alloy", input: text.slice(0, 3800), response_format: "mp3" }),
  });
  if (!r.ok) throw new Error(`Audio service error ${r.status}`);
  return r.arrayBuffer();
}
