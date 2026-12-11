import { useEffect, useRef } from 'react';
import { useWebSocket } from '../contexts/WebSocketContext';
import { eventKey, subscribe } from '../lib/socketEvents';

/**
 * Runs handler for a socket event (or any of a list of events) while the component is mounted.
 * The handler may change between renders without resubscribing (the latest is called).
 *
 *   useSocketEvent(['jobs:changed', 'connect'], refetch);
 *
 * 'connect' fires on every reconnect: subscribe to it with a refetch to catch up on events missed
 * while the socket was down.
 */
export const useSocketEvent = (events, handler) => {
  const { socket } = useWebSocket();
  const handlerRef = useRef(handler);
  useEffect(() => {
    handlerRef.current = handler;
  });
  const key = eventKey(events);
  useEffect(
    () => subscribe(socket, key.split('\n'), (...args) => handlerRef.current(...args)),
    [socket, key]
  );
};
