import { useEffect, useState } from "react";
import { applyAwarenessUpdate, encodeAwarenessUpdate, type Awareness } from "y-protocols/awareness";
import * as Y from "yjs";
import { createSocket, type MirroSocket } from "../services/socket";
import { normalizeSocketBytes } from "../services/socketPayload";
import { REMOTE_UPDATE_ORIGIN } from "../services/crdtDocument";
import type { Collaborator, ConnectionState } from "../types/crdt";

interface UseBoardSocketOptions {
  boardId: string;
  token?: string;
  doc: Y.Doc;
  awareness: Awareness;
  onError: (message: string) => void;
  onSynced: () => void;
  onCollaboratorEvent: (message: string) => void;
}

export function useBoardSocket(options: UseBoardSocketOptions | null) {
  const [connectionState, setConnectionState] = useState<ConnectionState>("connecting");
  const [activeSocket, setActiveSocket] = useState<MirroSocket | null>(null);

  useEffect(() => {
    if (!options) return;
    const { boardId, token, doc, awareness, onError, onSynced, onCollaboratorEvent } = options;
    const socket: MirroSocket = createSocket(token);
    setActiveSocket(socket);
    let joined = false;
    let everConnected = false;
    let offlineTimer: number | undefined;

    const markOfflineAfterDelay = () => {
      if (offlineTimer !== undefined) window.clearTimeout(offlineTimer);
      offlineTimer = window.setTimeout(() => {
        if (!joined) setConnectionState("offline");
      }, 10000);
    };

    const broadcastLocalAwareness = (clients: number[]) => {
      if (joined && clients.length) {
        socket.emit("awareness:update", encodeAwarenessUpdate(awareness, clients));
      }
    };

    const onLocalDocumentUpdate = (update: Uint8Array, origin: unknown) => {
      if (!joined || origin === REMOTE_UPDATE_ORIGIN) return;
      socket.emit("crdt:update", update, (result) => {
        if (!result.ok) onError(result.error || "The server rejected a collaborative update.");
      });
    };

    const onLocalAwarenessUpdate = (
      change: { added: number[]; updated: number[]; removed: number[] },
      origin: unknown,
    ) => {
      if (origin === REMOTE_UPDATE_ORIGIN) return;
      broadcastLocalAwareness([...change.added, ...change.updated, ...change.removed]);
    };

    const onConnection = () => {
      if (offlineTimer !== undefined) window.clearTimeout(offlineTimer);
      offlineTimer = undefined;
      setConnectionState(everConnected ? "reconnecting" : "connecting");
      everConnected = true;
      socket.timeout(10000).emit(
        "crdt:join",
        boardId,
        Y.encodeStateVector(doc),
        (timeoutError, result) => {
          if (timeoutError) {
            joined = false;
            setConnectionState("reconnecting");
            markOfflineAfterDelay();
            onError("Timed out while synchronizing this board.");
            return;
          }
          if (!result.ok || !result.stateVector) {
            joined = false;
            setConnectionState("reconnecting");
            markOfflineAfterDelay();
            onError(result.error || "Unable to join this board.");
            return;
          }

          try {
            if (result.update) {
              Y.applyUpdate(doc, normalizeSocketBytes(result.update), REMOTE_UPDATE_ORIGIN);
            }
            const missingFromServer = Y.encodeStateAsUpdate(
              doc,
              normalizeSocketBytes(result.stateVector),
            );
            if (result.user) {
              awareness.setLocalStateField("user", result.user);
              awareness.setLocalStateField("cursor", null);
              awareness.setLocalStateField("selection", []);
            }
            joined = true;
            if (offlineTimer !== undefined) window.clearTimeout(offlineTimer);
            offlineTimer = undefined;
            setConnectionState("online");
            onSynced();
            socket.emit("crdt:update", missingFromServer, (acknowledgement) => {
              if (!acknowledgement.ok) {
                onError(acknowledgement.error || "Offline edits could not be synchronized.");
              }
            });
            broadcastLocalAwareness([doc.clientID]);
          } catch (error) {
            joined = false;
            setConnectionState("offline");
            onError(error instanceof Error ? error.message : "Unable to apply board synchronization data.");
          }
        },
      );
    };

    const onDisconnect = () => {
      joined = false;
      setConnectionState(everConnected ? "reconnecting" : "offline");
      if (everConnected) markOfflineAfterDelay();
    };

    const onConnectionError = (error: Error) => {
      setConnectionState(everConnected ? "reconnecting" : "offline");
      if (everConnected) markOfflineAfterDelay();
      onError(`Collaboration connection failed: ${error.message}`);
    };

    const onRemoteDocumentUpdate = (update: Uint8Array | ArrayBuffer) => {
      try {
        Y.applyUpdate(doc, normalizeSocketBytes(update), REMOTE_UPDATE_ORIGIN);
      } catch (error) {
        onError(error instanceof Error ? error.message : "Invalid collaborative update received.");
      }
    };

    const onRemoteAwarenessUpdate = (update: Uint8Array | ArrayBuffer) => {
      try {
        applyAwarenessUpdate(awareness, normalizeSocketBytes(update), REMOTE_UPDATE_ORIGIN);
      } catch (error) {
        onError(error instanceof Error ? error.message : "Invalid presence update received.");
      }
    };

    const onCollaboratorJoin = (user: Collaborator) => {
      onCollaboratorEvent(`${user.name} joined the board.`);
    };

    const onCollaboratorLeave = () => {
      onCollaboratorEvent("A collaborator left the board.");
    };

    doc.on("update", onLocalDocumentUpdate);
    awareness.on("update", onLocalAwarenessUpdate);
    socket.on("connect", onConnection);
    socket.on("disconnect", onDisconnect);
    socket.on("connect_error", onConnectionError);
    socket.on("crdt:update", onRemoteDocumentUpdate);
    socket.on("awareness:update", onRemoteAwarenessUpdate);
    socket.on("collaborator:joined", onCollaboratorJoin);
    socket.on("collaborator:left", onCollaboratorLeave);
    socket.connect();

    return () => {
      joined = false;
      if (offlineTimer !== undefined) window.clearTimeout(offlineTimer);
      doc.off("update", onLocalDocumentUpdate);
      awareness.off("update", onLocalAwarenessUpdate);
      setActiveSocket(null);
      socket.disconnect();
    };
  }, [options]);

  return { connectionState, socket: activeSocket };
}
