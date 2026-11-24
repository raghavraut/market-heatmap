// Pages Function -> deployed Durable Object Worker over HTTPS.
// Using the Worker's public URL avoids relying on a Pages binding being
// injected by the Git integration.
const ENGINE = 'https://heatmap-engine.raghavraut29.workers.dev';

export async function onRequest(context) {
  const url = new URL(context.request.url);
  return fetch(new Request(ENGINE + url.pathname + url.search, context.request));
}
