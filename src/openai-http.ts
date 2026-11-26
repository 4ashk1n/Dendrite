import { request as http } from "node:http";
import { request as https } from "node:https";

export type Http = (url: string, init: {
  signal: AbortSignal;
  headers?: Record<string, string>;
  body?: string;
}) => Promise<Response>;

export const openAiHttp: Http = (url, { signal, headers, body }) => new Promise((resolve, reject) => {
  const request = new URL(url).protocol === "https:" ? https : http;
  const req = request(url, { method: body === undefined ? "GET" : "POST", headers, signal }, response => {
    const status = response.statusCode ?? 502;
    if (status === 204 || status === 205 || status === 304) {
      response.resume();
      resolve(new Response(null, { status }));
    } else {
      const chunks: AsyncIterator<Buffer> = response[Symbol.asyncIterator]();
      const stream = new ReadableStream<Uint8Array>({
        async pull(controller) {
          const chunk = await chunks.next();
          if (chunk.done) controller.close();
          else controller.enqueue(new Uint8Array(chunk.value));
        },
        cancel() { response.destroy(); },
      });
      resolve(new Response(stream, { status }));
    }
  });
  req.once("error", reject);
  req.end(body);
});
