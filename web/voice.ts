import { useEffect, useRef, useState } from 'react';

export type VoiceLanguage = 'en-IN' | 'hi-IN';
type SpeechResult = { results: ArrayLike<ArrayLike<{ transcript: string }>> };
type Recognition = {
  lang: string;
  onresult: ((event: SpeechResult) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
};

const speechWindow = window as Window & { SpeechRecognition?: new () => Recognition; webkitSpeechRecognition?: new () => Recognition };
const SpeechRecognition = speechWindow.SpeechRecognition ?? speechWindow.webkitSpeechRecognition;
const synthesis = window.speechSynthesis;

export function useVoice() {
  const [language, setLanguage] = useState<VoiceLanguage>('en-IN');
  const [listening, setListening] = useState(false);
  const [speaking, setSpeaking] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const recognition = useRef<Recognition | null>(null);
  const recorder = useRef<MediaRecorder | null>(null);
  const utterance = useRef<SpeechSynthesisUtterance | null>(null);

  useEffect(() => () => {
    const input = recognition.current;
    recognition.current = null;
    input?.abort();
    if (recorder.current && recorder.current.state !== 'inactive') recorder.current.stop();
    if (utterance.current) {
      utterance.current = null;
      synthesis?.cancel();
    }
  }, []);

  function stopReading() {
    if (utterance.current) {
      utterance.current = null;
      synthesis?.cancel();
    }
    setSpeaking(null);
  }

  function stopDictating() {
    const input = recognition.current;
    recognition.current = null;
    input?.abort();
    if (recorder.current && recorder.current.state !== 'inactive') {
      recorder.current.stop();
    }
    setListening(false);
  }

  // Fallback to server-side Groq Whisper when browser SpeechRecognition is unavailable (e.g. Firefox/Safari).
  async function recordWithWhisper(onTranscript: (transcript: string) => void) {
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      setNotice('This browser does not support voice input. Type your request or use your keyboard’s microphone.');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const chunks: Blob[] = [];
      const rec = new MediaRecorder(stream);
      recorder.current = rec;
      rec.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
      rec.onstop = async () => {
        stream.getTracks().forEach(track => track.stop());
        recorder.current = null;
        setListening(false);
        const blob = new Blob(chunks, { type: rec.mimeType || 'audio/webm' });
        if (!blob.size) return;
        setNotice('Transcribing audio with Whisper…');
        try {
          const lang = language === 'hi-IN' ? 'hi' : 'en';
          const res = await fetch(`/api/voice/transcribe?lang=${lang}`, {
            method: 'POST',
            headers: { 'Content-Type': blob.type || 'audio/webm' },
            body: blob,
          });
          const data = await res.json();
          if (res.ok && data.ok && typeof data.text === 'string') {
            setNotice('');
            onTranscript(data.text);
          } else {
            setNotice(data.message || 'Voice transcription is unavailable. Try typing your message.');
          }
        } catch {
          setNotice('Voice transcription failed. Try typing your message.');
        }
      };
      rec.start();
      setListening(true);
      setNotice('Recording… click mic again when done.');
    } catch {
      setNotice('Microphone permission was denied. You can type your request.');
    }
  }

  function dictate(onTranscript: (transcript: string) => void) {
    if (recognition.current) {
      recognition.current.stop();
      return;
    }
    if (recorder.current && recorder.current.state === 'recording') {
      recorder.current.stop();
      return;
    }
    setNotice('');
    stopReading();
    if (!SpeechRecognition) {
      void recordWithWhisper(onTranscript);
      return;
    }
    const input = new SpeechRecognition();
    input.lang = language;
    input.onresult = event => {
      if (recognition.current === input) onTranscript(event.results[0][0].transcript);
    };
    input.onerror = () => {
      if (recognition.current !== input) return;
      recognition.current = null;
      setListening(false);
      void recordWithWhisper(onTranscript);
    };
    input.onend = () => {
      if (recognition.current !== input) return;
      recognition.current = null;
      setListening(false);
    };
    recognition.current = input;
    try {
      input.start();
      setListening(true);
    } catch {
      recognition.current = null;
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
    output.lang = /[\u0900-\u097f]/u.test(text) ? 'hi-IN' : language;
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

  return { language, changeLanguage, listening, speaking, notice, setNotice, dictate, read, stopDictating, stopReading };
}
