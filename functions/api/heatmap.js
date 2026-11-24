// Same-origin bridge: the Pages site stays purely static, while the quote
// engine lives in a Durable Object Worker bound as HEATMAP.
export async function onRequest(context) {
  const id = context.env.HEATMAP.idFromName('heatmap');
  const stub = context.env.HEATMAP.get(id);
  return stub.fetch(new Request(context.request.url, context.request));
}
