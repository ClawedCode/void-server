import React, { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import toast from 'react-hot-toast';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import { useWebSocket } from '../../contexts/WebSocketContext';

// Terminal colours come from the theme variables, not literals.
const cssVar = (name, fallbackVar) =>
  getComputedStyle(document.documentElement).getPropertyValue(name).trim() ||
  getComputedStyle(document.documentElement).getPropertyValue(fallbackVar).trim() ||
  undefined;

// A small xterm over the `terminal:*` socket events. Opens one sign-in session for a package id,
// closes it on unmount, and never logs terminal data (it can contain auth codes).
const SigninTerminalModal = ({ packageId, label, onClose, onExit }) => {
  const { socket } = useWebSocket();
  const hostRef = useRef(null);
  const [status, setStatus] = useState('connecting');
  const [message, setMessage] = useState('');

  useEffect(() => {
    if (!socket || !hostRef.current) return undefined;
    const term = new Terminal({
      cursorBlink: true,
      fontSize: 13,
      theme: {
        background: cssVar('--color-background', '--color-surface'),
        foreground: cssVar('--color-text-primary', '--color-text'),
        cursor: cssVar('--color-primary', '--color-text-primary'),
      },
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(hostRef.current);
    fit.fit();

    const onOpened = () => setStatus('open');
    const onOutput = data => term.write(data);
    const onTermExit = ({ code } = {}) => {
      setStatus('exited');
      setMessage(
        code === 0
          ? 'Signed in.'
          : `The sign-in process ended${code == null ? '' : ` (code ${code})`}.`
      );
      if (onExit) onExit(code);
    };
    const onError = ({ message: text } = {}) => {
      setStatus('error');
      setMessage(text || 'Could not open the terminal');
      toast.error(text || 'Could not open the terminal');
    };

    socket.on('terminal:opened', onOpened);
    socket.on('terminal:output', onOutput);
    socket.on('terminal:exit', onTermExit);
    socket.on('terminal:error', onError);
    const input = term.onData(data => socket.emit('terminal:input', data));
    const sendSize = () => {
      fit.fit();
      socket.emit('terminal:resize', { cols: term.cols, rows: term.rows });
    };
    window.addEventListener('resize', sendSize);

    socket.emit('terminal:open', { packageId });
    sendSize();
    term.focus();

    return () => {
      window.removeEventListener('resize', sendSize);
      input.dispose();
      socket.off('terminal:opened', onOpened);
      socket.off('terminal:output', onOutput);
      socket.off('terminal:exit', onTermExit);
      socket.off('terminal:error', onError);
      socket.emit('terminal:close');
      term.dispose();
    };
  }, [socket, packageId, onExit]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-background/75 backdrop-blur-sm"
      data-testid="signin-terminal"
    >
      <div className="card w-full max-w-3xl space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="text-lg font-medium text-[var(--color-text-primary)]">
            Sign in to {label}
          </h3>
          <button
            onClick={onClose}
            aria-label="Close"
            className="text-[var(--color-text-secondary)]"
          >
            <X className="w-5 h-5" />
          </button>
        </div>
        <p className="text-xs text-[var(--color-text-secondary)]">
          Follow the prompts below. Close this window when you are done; closing ends the session.
        </p>
        <div
          ref={hostRef}
          className="rounded border border-[var(--color-border)] bg-[var(--color-background)] p-2 h-80 overflow-hidden"
        />
        {(status === 'exited' || status === 'error') && (
          <p
            className={`text-sm ${
              status === 'error'
                ? 'text-[var(--color-error)]'
                : 'text-[var(--color-text-secondary)]'
            }`}
            data-testid="terminal-message"
          >
            {message}
          </p>
        )}
      </div>
    </div>
  );
};

export default SigninTerminalModal;
