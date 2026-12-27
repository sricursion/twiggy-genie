'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

/** Speech in and out with the browser's own engine. No audio passes through Twiggy. */
export function useVoice(onText: (text: string) => void) {
  const [supported, setSupported] = useState(false);
  const [listening, setListening] = useState(false);
  const [heard, setHeard] = useState('');
  const [problem, setProblem] = useState('');
  const recognition = useRef<any>(null);
  const deliver = useRef(onText);
  deliver.current = onText;

  useEffect(() => {
    setSupported('webkitSpeechRecognition' in window || 'SpeechRecognition' in window);
    return () => { recognition.current?.abort(); window.speechSynthesis?.cancel(); };
  }, []);

  const listen = useCallback((language: string) => {
    if (recognition.current) { recognition.current.stop(); return; }
    window.speechSynthesis?.cancel();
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
    engine.onerror = (event: any) => setProblem(event.error === 'not-allowed' ? 'Allow the microphone to use voice.' : event.error === 'no-speech' ? 'I did not hear anything.' : 'Voice did not work. Please type instead.');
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
  }, []);

  const speak = useCallback((text: string) => {
    if (!window.speechSynthesis || !text) return;
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(text.replaceAll('₹', 'rupees '));
    utterance.lang = /[\u0900-\u097F]/.test(text) ? 'hi-IN' : 'en-IN';
    utterance.voice = window.speechSynthesis.getVoices().find((v) => v.lang.replace('_', '-') === utterance.lang) ?? null;
    window.speechSynthesis.speak(utterance);
  }, []);

  return { supported, listening, heard, problem, listen, speak };
}
