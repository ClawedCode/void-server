import React, { useEffect, useRef, useState } from 'react';
import toast from 'react-hot-toast';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import { useWebSocket } from '../../contexts/WebSocketContext';
import { Modal } from '../ui';

// Terminal colours come from the theme variables, not literals.
const cssVar = (name, fallbackVar) =>
  getComputedStyle(document.documentElement).getPropertyValue(name).trim() ||
  getComputedStyle(document.documentElement).getPropertyValue(fallbackVar).trim() ||
  undefined;

// A small xterm over the `terminal:*` socket events, in the kit Modal. Opens one sign-in session for
// a package id, closes it on unmount, and never logs terminal data (it can contain auth codes).
// Escape and Tab belong to the terminal: the Modal does not close on Escape, and xterm consumes the
// keys it handles before the Modal's focus trap sees them. Closing restores focus to the opener.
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
    <Modal
      open
      onClose={onClose}
      title={`Sign in to ${label}`}
      description="Follow the prompts below. Close this window when you are done; closing ends the session."
      size="wide"
      closeOnEscape={false}
      closeOnBackdrop={false}
      testId="signin-terminal"
    >
      <div className="space-y-3">
        <div
          ref={hostRef}
          className="rounded border border-border bg-background p-2 h-80 overflow-hidden"
        />
        {(status === 'exited' || status === 'error') && (
          <p
            className={`text-sm ${status === 'error' ? 'text-error' : 'text-text-secondary'}`}
            data-testid="terminal-message"
          >
            {message}
          </p>
        )}
      </div>
    </Modal>
  );
};

export default SigninTerminalModal;
