'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

const PROBLEMS: Record<string, string> = {
  'not-allowed': 'Allow the microphone to use voice.',
  'no-speech': 'I did not hear anything. Press Speak to go on.',
};

/** Speech in and out with the browser's own engine. No audio passes through Twiggy. */
export function useVoice(onText: (text: string) => void) {
  const [supported, setSupported] = useState(true);
  const [listening, setListening] = useState(false);
  const [heard, setHeard] = useState('');
  const [problem, setProblem] = useState('');
  const recognition = useRef<any>(null);
  const speech = useRef<SpeechSynthesisUtterance | null>(null);
  const deliver = useRef(onText);
  deliver.current = onText;

  const hush = useCallback(() => { speech.current = null; window.speechSynthesis?.cancel(); }, []);

  useEffect(() => {
    setSupported('webkitSpeechRecognition' in window || 'SpeechRecognition' in window);
    return () => { recognition.current?.abort(); hush(); };
  }, [hush]);

  const stopListening = useCallback(() => recognition.current?.stop(), []);

  const listen = useCallback((language: string) => {
    if (recognition.current) return;
    hush();
    const Engine = (window as any).SpeechRecognition ?? (window as any).webkitSpeechRecognition;
    const engine = new Engine();
    engine.lang = language;
    engine.interimResults = true;
    let final = '';
    engine.onresult = (event: any) => {
      const results = [...event.results];
      final = results.filter((r: any) => r.isFinal).map((r: any) => r[0].transcript).join(' ');
      setHeard(results.map((r: any) => r[0].transcript).join(' '));
    };
    engine.onerror = (event: any) => {
      if (event.error !== 'aborted') setProblem(PROBLEMS[event.error] ?? 'Voice did not work. Please type instead.');
    };
    engine.onend = () => {
      recognition.current = null;
      setListening(false);
      setHeard('');
      if (final.trim()) deliver.current(final.trim());
    };
    recognition.current = engine;
    setProblem('');
    setListening(true);
    engine.start();
  }, [hush]);

  /** Reads text aloud. `then` runs when it was read to the end, not when it was cut off. */
  const speak = useCallback((text: string, then?: () => void) => {
    if (!window.speechSynthesis || !text || recognition.current) return;
    hush();
    const hindi = /[\u0900-\u097F]/.test(text);
    const utterance = new SpeechSynthesisUtterance(text.replaceAll('**', '').replaceAll('₹', hindi ? 'रुपये ' : 'rupees '));
    utterance.lang = hindi ? 'hi-IN' : 'en-IN';
    utterance.voice = window.speechSynthesis.getVoices().find((v) => v.lang.replace('_', '-') === utterance.lang) ?? null;
    utterance.onend = () => { if (speech.current === utterance) { speech.current = null; then?.(); } };
    speech.current = utterance;
    window.speechSynthesis.speak(utterance);
  }, [hush]);

  return { supported, listening, heard, problem, listen, stopListening, speak, hush };
}
