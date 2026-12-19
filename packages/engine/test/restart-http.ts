/**
 * 同进程同端口重启时，服务端 close 完成后，undici 可能还没收到旧连接的断开事件。
 * 从重启前的第一条请求就禁用连接复用，保留 MCP 会话和真实的网络错误。
 */
export function fetchForRestart(url: string | URL, init?: RequestInit): Promise<Response> {
  const headers = new Headers(init?.headers);
  headers.set('connection', 'close');
  return fetch(url, { ...init, headers });
}

/** 只让测试主动发送的请求接回会话，防止 SDK 的后台 SSE 重连提前填回会话池。 */
export const restartTransportOptions = {
  fetch: fetchForRestart,
  reconnectionOptions: {
    maxRetries: 0,
    initialReconnectionDelay: 0,
    maxReconnectionDelay: 0,
    reconnectionDelayGrowFactor: 1,
  },
};
