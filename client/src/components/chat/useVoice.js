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
  canDictate,
} from '../../lib/voice';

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

/**
 * Dictation into the message box. mode: none | local | local-install | local-installing | cloud (lib/voice.js).
 * { mode, allowed, listening, start(onText), stop(), install() }; onText gets each final piece of speech.
 */
export function useDictation(settings) {
  const [mode, setMode] = useState(() => (recognitionCtor() ? 'checking' : 'none'));
  const [listening, setListening] = useState(false);
  const recognition = useRef(null);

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

  useEffect(() => () => recognition.current?.abort(), []);

  // A one-time language model download by the browser; it needs the owner's click (transient activation)
  const install = useCallback(async () => {
    const Ctor = recognitionCtor();
    if (typeof Ctor?.install !== 'function') return false;
    setMode('local-installing');
    const ok = await Ctor.install({ langs: [language()], processLocally: true }).catch(() => false);
    await check();
    return ok;
  }, [check]);

  const stop = useCallback(() => {
    recognition.current?.stop();
  }, []);

  const start = useCallback(
    (onText, onError) => {
      const Ctor = recognitionCtor();
      if (!Ctor || !canDictate(mode, settings)) return false;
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
    [mode, settings]
  );

  return { mode, allowed: canDictate(mode, settings), listening, start, stop, install };
}
