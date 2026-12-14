import { useCallback, useEffect, useRef, useState } from 'react';
import { local } from '../../utils/storage';
import {
  VOICE_STORAGE_KEY,
  VOICE_DEFAULTS,
  normalizeVoiceSettings,
  usableVoices,
  pickVoice,
  splitForSpeech,
  recognitionMode,
  dictationEngine,
} from '../../lib/voice';
import { dictationWav } from '../../lib/dictationAudio';
import { apiJson } from '../../utils/api';
// eslint-disable-next-line no-restricted-imports -- the dictation recording is uploaded as a WAV body, not JSON
import { apiFetch } from '../../utils/api';

// Browser speech APIs, read when used (never at import), so the page renders where they are missing.
const synth = () => (typeof window !== 'undefined' ? window.speechSynthesis : undefined);
const recognitionCtor = () =>
  typeof window !== 'undefined'
    ? window.SpeechRecognition || window.webkitSpeechRecognition
    : undefined;
const language = () => (typeof navigator !== 'undefined' && navigator.language) || 'en-US';

/** Voice settings for this device (local storage), normalised: [settings, update(patch)] */
export function useVoiceSettings() {
  const [settings, setSettings] = useState(() =>
    normalizeVoiceSettings(local.get(VOICE_STORAGE_KEY, VOICE_DEFAULTS))
  );
  const update = useCallback(patch => {
    setSettings(prev => {
      const next = normalizeVoiceSettings({ ...prev, ...patch });
      local.set(VOICE_STORAGE_KEY, next);
      return next;
    });
  }, []);
  return [settings, update];
}

/**
 * Read replies aloud with an on-device voice (network voices only once allowed).
 * { supported, voices (usable), allVoices, voice, speakingId, speak(id, text), stop() }
 */
export function useSpeech(settings) {
  const [allVoices, setAllVoices] = useState([]);
  const [speakingId, setSpeakingId] = useState(null);
  const run = useRef(0);
  const supported = Boolean(synth());

  useEffect(() => {
    const s = synth();
    if (!s) return undefined;
    const load = () => setAllVoices(s.getVoices());
    load();
    s.addEventListener?.('voiceschanged', load);
    return () => {
      s.removeEventListener?.('voiceschanged', load);
      s.cancel();
    };
  }, []);

  const voice = pickVoice(allVoices, settings, language());

  const stop = useCallback(() => {
    run.current += 1;
    synth()?.cancel();
    setSpeakingId(null);
  }, []);

  const speak = useCallback(
    (id, text) => {
      const s = synth();
      if (!s || !voice) return false;
      s.cancel();
      const mine = ++run.current;
      const pieces = splitForSpeech(text);
      if (!pieces.length) return false;
      setSpeakingId(id);
      pieces.forEach((piece, i) => {
        const u = new window.SpeechSynthesisUtterance(piece);
        u.voice = voice;
        u.lang = voice.lang;
        u.rate = settings.rate;
        if (i === pieces.length - 1) {
          u.onend = () => run.current === mine && setSpeakingId(null);
        }
        u.onerror = () => run.current === mine && setSpeakingId(null);
        s.speak(u);
      });
      return true;
    },
    [voice, settings.rate]
  );

  return {
    supported,
    voices: usableVoices(allVoices, settings),
    allVoices,
    voice,
    speakingId,
    speak,
    stop,
  };
}

// The server's dictation engine (GET /api/speech): checking, ready, or unavailable with the reason
function useServerSpeech() {
  const [server, setServer] = useState({ state: 'checking', reason: null, maxSeconds: 180 });
  const refresh = useCallback(async () => {
    const body = await apiJson('/api/speech').catch(err => ({ error: err }));
    if (body.error) {
      setServer({ state: 'unavailable', reason: body.error.message, maxSeconds: 180 });
      return;
    }
    const { speech } = body;
    setServer({
      state: speech.available ? 'ready' : 'unavailable',
      reason: speech.reason,
      model: speech.details?.model,
      mode: speech.details?.mode,
      maxSeconds: speech.limits?.maxSeconds || 180,
    });
  }, []);
  useEffect(() => {
    refresh();
  }, [refresh]);
  return [server, refresh];
}

// Records the mic until stop() (or maxSeconds) -> { stop(): Promise<ArrayBuffer WAV>, cancel() }. The audio stays
// in this tab until it is sent to the owner's server.
async function startRecording(maxSeconds, onLimit) {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
  });
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  const ctx = new AudioCtx();
  const source = ctx.createMediaStreamSource(stream);
  // A ScriptProcessor needs no extra module file; its output is left silent
  const node = ctx.createScriptProcessor(4096, 1, 1);
  const chunks = [];
  node.onaudioprocess = e => chunks.push(new Float32Array(e.inputBuffer.getChannelData(0)));
  source.connect(node);
  node.connect(ctx.destination);
  const timer = setTimeout(onLimit, Math.max(1, maxSeconds - 1) * 1000);
  const release = async () => {
    clearTimeout(timer);
    node.onaudioprocess = null;
    node.disconnect();
    source.disconnect();
    stream.getTracks().forEach(track => track.stop());
    await ctx.close().catch(() => null);
  };
  return {
    stop: async () => {
      const rate = ctx.sampleRate;
      await release();
      return dictationWav(chunks, rate);
    },
    cancel: release,
  };
}

// A finished recording -> the text the server heard; rejects with the server's message (and status)
async function transcribe(recording) {
  const wav = await recording.stop();
  const res = await apiFetch('/api/speech/transcribe', {
    method: 'POST',
    headers: { 'Content-Type': 'audio/wav' },
    body: wav,
  });
  const body = await res.json().catch(() => null);
  if (!res.ok) {
    throw Object.assign(new Error(body?.error || `HTTP ${res.status}`), { status: res.status });
  }
  return body?.text || '';
}

const MIC_ERRORS = {
  NotAllowedError: 'not-allowed',
  SecurityError: 'not-allowed',
  NotFoundError: 'audio-capture',
};

/**
 * Dictation into the message box: whisper.cpp on the owner's server when it is set up (Settings › AI ›
 * Software), else the browser's recognition (on the device, or the vendor's cloud once allowed), as
 * lib/voice.js dictationEngine picks. { mode (the browser's), server, engine, allowed, listening, transcribing,
 * start(onText, onError), stop(), install() }
 */
export function useDictation(settings) {
  const [mode, setMode] = useState(() => (recognitionCtor() ? 'checking' : 'none'));
  const [listening, setListening] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [server, refreshServer] = useServerSpeech();
  const recognition = useRef(null);
  const recorder = useRef(null);
  const engine = dictationEngine({
    serverReady: server.state === 'ready',
    browserMode: mode,
    settings,
  });

  const check = useCallback(async () => {
    const Ctor = recognitionCtor();
    const status =
      Ctor && typeof Ctor.available === 'function'
        ? await Ctor.available({ langs: [language()], processLocally: true }).catch(
            () => 'unavailable'
          )
        : null;
    setMode(recognitionMode(Ctor, status).mode);
  }, []);

  useEffect(() => {
    check();
  }, [check]);

  useEffect(
    () => () => {
      recognition.current?.abort();
      const current = recorder.current;
      // A recording still waiting for the mic is dropped when it opens
      recorder.current = null;
      current?.recording?.cancel();
    },
    []
  );

  // A one-time language model download by the browser; it needs the owner's click (transient activation)
  const install = useCallback(async () => {
    const Ctor = recognitionCtor();
    if (typeof Ctor?.install !== 'function') return false;
    setMode('local-installing');
    const ok = await Ctor.install({ langs: [language()], processLocally: true }).catch(() => false);
    await check();
    return ok;
  }, [check]);

  // Ends a server recording and sends it; the text arrives through the onText given to start(). Never rejects:
  // a failure (the recording, the upload or the server) goes to onError and the mic is free again.
  const finishRecording = useCallback(async () => {
    const current = recorder.current;
    if (!current) return;
    recorder.current = null;
    setListening(false);
    // Stopped while the browser was still asking for the mic: the recording is dropped once it opens
    if (!current.recording) return;
    setTranscribing(true);
    const failed = await transcribe(current.recording).then(
      text => {
        if (text) current.onText(text);
        return null;
      },
      err => err
    );
    setTranscribing(false);
    if (!failed) return;
    current.onError?.(failed.message || 'The recording could not be transcribed');
    if (failed.status === 503) refreshServer();
  }, [refreshServer]);

  const stop = useCallback(() => {
    if (recorder.current) return finishRecording();
    recognition.current?.stop();
    return undefined;
  }, [finishRecording]);

  const startServer = useCallback(
    (onText, onError) => {
      const pending = { onText, onError, recording: null };
      recorder.current = pending;
      setListening(true);
      startRecording(server.maxSeconds, () => finishRecording()).then(
        recording => {
          // Stopped (or the page left) while the browser was asking for the mic
          if (recorder.current !== pending) return recording.cancel();
          pending.recording = recording;
          return undefined;
        },
        err => {
          if (recorder.current === pending) recorder.current = null;
          setListening(false);
          onError?.(MIC_ERRORS[err?.name] || err?.message || 'audio-capture');
        }
      );
      return true;
    },
    [server.maxSeconds, finishRecording]
  );

  const startBrowser = useCallback(
    (onText, onError) => {
      const Ctor = recognitionCtor();
      if (!Ctor) return false;
      recognition.current?.abort();
      const r = new Ctor();
      r.lang = language();
      r.continuous = true;
      r.interimResults = false;
      // On the device only, when the browser can: then no audio leaves the machine
      if (mode === 'local') r.processLocally = true;
      r.onresult = event => {
        for (let i = event.resultIndex; i < event.results.length; i++) {
          if (event.results[i].isFinal) onText(event.results[i][0].transcript);
        }
      };
      r.onerror = event => {
        if (event.error !== 'no-speech' && event.error !== 'aborted') onError?.(event.error);
      };
      r.onend = () => {
        if (recognition.current === r) recognition.current = null;
        setListening(false);
      };
      recognition.current = r;
      r.start();
      setListening(true);
      return true;
    },
    [mode]
  );

  const start = useCallback(
    (onText, onError) => {
      if (engine === 'server') return startServer(onText, onError);
      if (engine === 'browser') return startBrowser(onText, onError);
      return false;
    },
    [engine, startServer, startBrowser]
  );

  return {
    mode,
    server,
    engine,
    allowed: engine !== null,
    listening,
    transcribing,
    start,
    stop,
    install,
  };
}
