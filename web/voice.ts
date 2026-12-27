import { useEffect, useRef, useState } from 'react';

export type VoiceLanguage = 'auto' | 'en-IN' | 'hi-IN';
export type VoiceEngine = 'whisper' | 'browser';
type SpeechResultEvent = {
  resultIndex: number;
  results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }>;
};
type SpeechErrorEvent = { error?: string };
type Recognition = {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((event: SpeechResultEvent) => void) | null;
  onerror: ((event: SpeechErrorEvent) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
};

const speechWindow = window as Window & {
  SpeechRecognition?: new () => Recognition;
  webkitSpeechRecognition?: new () => Recognition;
};
const SpeechRecognition = speechWindow.SpeechRecognition ?? speechWindow.webkitSpeechRecognition;
const synthesis = window.speechSynthesis;

function pickMimeType() {
  if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') return '';
  for (const type of ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus']) {
    if (MediaRecorder.isTypeSupported(type)) return type;
  }
  return '';
}

function micErrorMessage(error: unknown) {
  const name = error instanceof Error ? error.name : '';
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return 'Microphone permission was blocked. Allow mic access in your browser site settings, or type your message.';
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return 'No microphone was found on this device. Connect a mic or type your message.';
  }
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return 'Your microphone is busy in another app or tab. Close it and try again.';
  }
  return 'Could not access the microphone. Check browser permissions or type your message.';
}

export function useVoice() {
  const [language, setLanguage] = useState<VoiceLanguage>('auto');
  const [engine, setEngine] = useState<VoiceEngine>('whisper');
  const [listening, setListening] = useState(false);
  const [recordSeconds, setRecordSeconds] = useState(0);
  const [transcribing, setTranscribing] = useState(false);
  const [interim, setInterim] = useState('');
  const [mode, setMode] = useState<'browser' | 'whisper' | null>(null);
  const [speaking, setSpeaking] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const recognition = useRef<Recognition | null>(null);
  const recorder = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const autoStopTimer = useRef<number | null>(null);
  const meterTimer = useRef<number | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const hadMeterRef = useRef(false);
  const peakLevelRef = useRef(0);
  const discardRecording = useRef(false);
  const mounted = useRef(true);
  const utterance = useRef<SpeechSynthesisUtterance | null>(null);

  function clearTimer() {
    if (autoStopTimer.current != null) {
      window.clearTimeout(autoStopTimer.current);
      autoStopTimer.current = null;
    }
    if (meterTimer.current != null) {
      window.clearInterval(meterTimer.current);
      meterTimer.current = null;
    }
    if (audioCtxRef.current) {
      void audioCtxRef.current.close().catch(() => {});
      audioCtxRef.current = null;
    }
  }

  function releaseStream() {
    streamRef.current?.getTracks().forEach(track => track.stop());
    streamRef.current = null;
  }

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      clearTimer();
      const input = recognition.current;
      recognition.current = null;
      input?.abort();
      if (recorder.current && recorder.current.state !== 'inactive') {
        discardRecording.current = true;
        recorder.current.stop();
      }
      releaseStream();
      if (utterance.current) {
        utterance.current = null;
        synthesis?.cancel();
      }
    };
  }, []);

  function stopReading() {
    if (utterance.current) {
      utterance.current = null;
      synthesis?.cancel();
    }
    if (mounted.current) setSpeaking(null);
  }

  function stopDictating() {
    clearTimer();
    const input = recognition.current;
    recognition.current = null;
    input?.abort();
    if (recorder.current && recorder.current.state !== 'inactive') {
      discardRecording.current = true;
      recorder.current.stop();
    } else {
      releaseStream();
    }
    if (mounted.current) {
      setListening(false);
      setInterim('');
      setMode(null);
    }
  }

  // Fallback to server-side Groq Whisper when browser SpeechRecognition is unavailable or blocked (Brave/Edge/Firefox/Safari).
  async function recordWithWhisper(onTranscript: (transcript: string) => void, reason?: string) {
    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      setNotice('This browser does not support voice input here. Open on HTTPS or use your keyboard’s microphone.');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
      });
      if (!mounted.current) {
        stream.getTracks().forEach(track => track.stop());
        return;
      }
      streamRef.current = stream;
      hadMeterRef.current = false;
      peakLevelRef.current = 0;
      const startedAt = Date.now();
      setRecordSeconds(0);
      try {
        const AudioCtx = window.AudioContext ?? (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (AudioCtx) {
          const ctx = new AudioCtx();
          const source = ctx.createMediaStreamSource(stream);
          const analyser = ctx.createAnalyser();
          analyser.fftSize = 256;
          source.connect(analyser);
          audioCtxRef.current = ctx;
          hadMeterRef.current = true;
          const samples = new Uint8Array(analyser.frequencyBinCount);
          meterTimer.current = window.setInterval(() => {
            if (!mounted.current) return;
            analyser.getByteTimeDomainData(samples);
            let peak = 0;
            for (let i = 0; i < samples.length; i++) {
              const amp = Math.abs(samples[i] - 128) / 128;
              if (amp > peak) peak = amp;
            }
            if (peak > peakLevelRef.current) peakLevelRef.current = peak;
            setRecordSeconds(Math.round((Date.now() - startedAt) / 100) / 10);
          }, 150);
        }
      } catch { /* silence metering is optional */ }
      const chunks: Blob[] = [];
      const mimeType = pickMimeType();
      const rec = mimeType
        ? new MediaRecorder(stream, { mimeType, audioBitsPerSecond: 64_000 })
        : new MediaRecorder(stream);
      recorder.current = rec;
      rec.ondataavailable = event => { if (event.data.size > 0) chunks.push(event.data); };
      rec.onerror = () => {
        clearTimer();
        releaseStream();
        recorder.current = null;
        if (!mounted.current) return;
        setListening(false);
        setMode(null);
        setNotice('Audio recording failed. Please try again or type your message.');
      };
      rec.onstop = async () => {
        clearTimer();
        releaseStream();
        recorder.current = null;
        if (!mounted.current) return;
        setListening(false);
        setMode(null);
        if (discardRecording.current) {
          discardRecording.current = false;
          return;
        }
        const type = rec.mimeType || mimeType || 'audio/webm';
        const blob = new Blob(chunks, { type });
        if (blob.size < 256) {
          setNotice('No audio captured. Hold off stopping for a second while speaking, then try again.');
          return;
        }
        // Client-side peak silence gate avoids wasting Whisper quota and prevents subtitle hallucinations.
        if (hadMeterRef.current && peakLevelRef.current < 0.012) {
          setNotice('Only silence detected. Check your microphone level or switch to Browser voice.');
          return;
        }
        setTranscribing(true);
        setNotice('');
        try {
          const lang = language === 'hi-IN' ? 'hi' : language === 'en-IN' ? 'en' : 'auto';
          const res = await fetch(`/api/voice/transcribe?lang=${lang}`, {
            method: 'POST',
            headers: { 'Content-Type': type },
            body: blob,
          });
          const data = await res.json().catch(() => ({}));
          if (!mounted.current) return;
          if (res.ok && data.ok && typeof data.text === 'string') {
            setNotice('');
            onTranscript(data.text);
          } else if (data.code === 'VOICE_UNAVAILABLE' && SpeechRecognition) {
            setEngine('browser');
            setNotice('Server Whisper unavailable — switched to Browser voice. Click mic again.');
          } else {
            setNotice(data.message || 'Voice transcription is unavailable. Try typing your message.');
          }
        } catch {
          if (mounted.current) setNotice('Voice transcription failed. Check your connection or type your message.');
        } finally {
          if (mounted.current) setTranscribing(false);
        }
      };
      rec.start(250);
      discardRecording.current = false;
      autoStopTimer.current = window.setTimeout(() => {
        if (recorder.current && recorder.current.state === 'recording') recorder.current.stop();
      }, 25_000);
      setMode('whisper');
      setListening(true);
      setInterim('');
      setNotice(reason ?? 'Recording (Whisper v3) — speak clearly, then click mic to stop.');
    } catch (error) {
      releaseStream();
      setMode(null);
      setListening(false);
      setNotice(micErrorMessage(error));
    }
  }

  function dictate(onTranscript: (transcript: string) => void) {
    if (transcribing) return;
    if (recognition.current) {
      recognition.current.stop();
      return;
    }
    if (recorder.current && recorder.current.state === 'recording') {
      recorder.current.stop();
      return;
    }
    setNotice('');
    setInterim('');
    stopReading();
    if (engine === 'whisper' && window.isSecureContext && typeof navigator.mediaDevices?.getUserMedia === 'function' && typeof MediaRecorder !== 'undefined') {
      void recordWithWhisper(onTranscript);
      return;
    }
    if (!SpeechRecognition) {
      void recordWithWhisper(onTranscript);
      return;
    }
    const input = new SpeechRecognition();
    input.lang = language === 'auto' ? 'en-IN' : language;
    input.continuous = false;
    input.interimResults = true;
    input.onresult = event => {
      if (recognition.current !== input || !mounted.current) return;
      let live = '';
      let finalChunk = '';
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const res = event.results[i];
        const text = res[0]?.transcript ?? '';
        if (res.isFinal) finalChunk += text;
        else live += text;
      }
      setInterim(live.trim());
      if (finalChunk.trim()) onTranscript(finalChunk.trim());
    };
    input.onerror = event => {
      if (recognition.current !== input) return;
      recognition.current = null;
      if (!mounted.current) return;
      setListening(false);
      setInterim('');
      setMode(null);
      const code = event?.error ?? '';
      if (code === 'aborted') return;
      if (code === 'not-allowed') {
        setNotice('Microphone permission was blocked. Allow mic access in your browser site settings, or type your message.');
        return;
      }
      if (code === 'audio-capture') {
        setNotice('No microphone was found on this device. Connect a mic or type your message.');
        return;
      }
      if (code === 'no-speech') {
        setNotice('No speech heard. Try speaking closer to the mic and click again.');
        return;
      }
      if (code === 'network' || code === 'service-not-allowed') {
        setEngine('whisper');
        void recordWithWhisper(onTranscript, 'Browser speech service unavailable — switched to Whisper v3. Speak now, then click mic to stop.');
        return;
      }
      void recordWithWhisper(onTranscript, 'Switched to Whisper v3 recording — speak now, then click mic to stop.');
    };
    input.onend = () => {
      if (recognition.current !== input) return;
      recognition.current = null;
      if (!mounted.current) return;
      setListening(false);
      setInterim('');
      setMode(null);
    };
    recognition.current = input;
    try {
      input.start();
      setMode('browser');
      setListening(true);
    } catch {
      recognition.current = null;
      setEngine('whisper');
      void recordWithWhisper(onTranscript);
    }
  }

  function read(id: string, text: string) {
    const wasSpeaking = speaking === id;
    stopReading();
    if (wasSpeaking) return;
    if (!synthesis || typeof SpeechSynthesisUtterance === 'undefined') {
      setNotice('Read-aloud is unavailable in this browser.');
      return;
    }
    stopDictating();
    setNotice('');
    const output = new SpeechSynthesisUtterance(text);
    output.lang = /[\u0900-\u097f]/u.test(text) ? 'hi-IN' : language === 'auto' ? 'en-IN' : language;
    const voices = synthesis.getVoices();
    const matchingVoice = voices.find(voice => voice.lang === output.lang)
      ?? voices.find(voice => voice.lang.toLowerCase().startsWith(output.lang.slice(0, 2)));
    if (matchingVoice) output.voice = matchingVoice;
    output.onend = () => { if (utterance.current === output) stopReading(); };
    output.onerror = () => {
      if (utterance.current !== output) return;
      stopReading();
      setNotice('Read-aloud is unavailable right now. The reply text is still available.');
    };
    utterance.current = output;
    setSpeaking(id);
    synthesis.speak(output);
  }

  function changeLanguage(next: VoiceLanguage) {
    stopDictating();
    stopReading();
    setNotice('');
    setLanguage(next);
  }

  function changeEngine(next: VoiceEngine) {
    stopDictating();
    setNotice('');
    setEngine(next);
  }

  return { language, changeLanguage, engine, changeEngine, recordSeconds, listening, transcribing, interim, mode, speaking, notice, setNotice, dictate, read, stopDictating, stopReading };
}
