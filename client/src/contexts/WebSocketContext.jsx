import React, { createContext, useContext, useState, useEffect, useCallback, useMemo } from 'react';
import { io } from 'socket.io-client';
import { getOwnerKey } from '../utils/owner';
import { serverLogStore } from '../lib/serverLogStore';

const WebSocketContext = createContext(null);

export const useWebSocket = () => {
  const context = useContext(WebSocketContext);
  if (!context) {
    throw new Error('useWebSocket must be used within a WebSocketProvider');
  }
  return context;
};

export const WebSocketProvider = ({ children }) => {
  const [socket, setSocket] = useState(null);
  const [connectionStatus, setConnectionStatus] = useState('connecting');
  const [appInfo, setAppInfo] = useState({ version: null, name: null });
  const [logsExpanded, setLogsExpanded] = useState(false);

  useEffect(() => {
    const socketInstance = io({ auth: cb => cb({ key: getOwnerKey() || undefined }) });

    // Owner key changed (unlock/clear): reconnect so the server re-reads handshake auth
    const reconnect = () => {
      socketInstance.disconnect();
      socketInstance.connect();
    };
    window.addEventListener('void:owner-changed', reconnect);

    socketInstance.on('connect', () => {
      setConnectionStatus('connected');
    });

    socketInstance.on('disconnect', () => {
      setConnectionStatus('disconnected');
    });

    socketInstance.on('connect_error', () => {
      setConnectionStatus('disconnected');
    });

    socketInstance.on('app-info', info => {
      setAppInfo(info);
    });

    socketInstance.on('server-log', serverLogStore.add);

    setSocket(socketInstance);

    return () => {
      window.removeEventListener('void:owner-changed', reconnect);
      socketInstance.disconnect();
    };
  }, []);

  const on = useCallback(
    (event, callback) => {
      if (socket) {
        socket.on(event, callback);
      }
    },
    [socket]
  );

  const off = useCallback(
    (event, callback) => {
      if (socket) {
        socket.off(event, callback);
      }
    },
    [socket]
  );

  const emit = useCallback(
    (event, data) => {
      if (socket) {
        socket.emit(event, data);
      }
    },
    [socket]
  );

  const value = useMemo(
    () => ({ socket, connectionStatus, appInfo, logsExpanded, setLogsExpanded, on, off, emit }),
    [socket, connectionStatus, appInfo, logsExpanded, on, off, emit]
  );

  return <WebSocketContext.Provider value={value}>{children}</WebSocketContext.Provider>;
};

export default WebSocketContext;
