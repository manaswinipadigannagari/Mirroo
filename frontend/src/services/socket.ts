import { io, type Socket } from "socket.io-client";
import type { ClientToServerEvents, ServerToClientEvents } from "../types/socket";

export type MirroSocket = Socket<ServerToClientEvents, ClientToServerEvents>;

export function createSocket(token?: string): MirroSocket {
  const url = import.meta.env.VITE_SOCKET_URL || undefined;
  return io(url, {
    autoConnect: false,
    withCredentials: true,
    ...(token ? { auth: { token } } : {}),
  });
}
