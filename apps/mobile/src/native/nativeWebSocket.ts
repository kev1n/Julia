import * as Layer from "effect/Layer";
import * as Socket from "effect/socket/Socket";

/** React Native's WebSocket, which also takes handshake headers, as its third argument. */
type HeaderWebSocket = new (
  url: string,
  protocols: string | Array<string> | undefined,
  options: { readonly headers: Readonly<Record<string, string>> },
) => WebSocket;

export const layer = Layer.succeed(Socket.WebSocketConstructor, (url, options) => {
  if (options === undefined || typeof options === "string" || Array.isArray(options)) {
    return new globalThis.WebSocket(url, options);
  }
  const NativeSocket = globalThis.WebSocket as unknown as HeaderWebSocket;
  return new NativeSocket(url, options.protocols, { headers: { ...options.headers } });
});
