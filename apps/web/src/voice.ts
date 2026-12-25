import { useCallback, useEffect, useRef, useState } from "react";

/**
 * Voice ordering with the browser's Web Speech API: speech in (recognition) and speech out
 * (synthesis). No audio leaves the browser through Twiggy; recognition is the browser's own.
 * Indian English (en-IN) handles Hinglish reasonably well.
 */

interface Recognition {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onresult: ((e: { resultIndex: number; results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void) | null;
  onend: (() => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}
type RecognitionCtor = new () => Recognition;

function recognitionCtor(): RecognitionCtor | null {
  const w = window as unknown as { SpeechRecognition?: RecognitionCtor; webkitSpeechRecognition?: RecognitionCtor };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

export const canListen = () => typeof window !== "undefined" && recognitionCtor() !== null;
export const canSpeak = () => typeof window !== "undefined" && "speechSynthesis" in window;

/** Speech in. `onInterim` shows words as they come; `onFinal` gets the whole utterance. */
export function useSpeechInput(onInterim: (text: string) => void, onFinal: (text: string) => void) {
  const [listening, setListening] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const rec = useRef<Recognition | null>(null);
  const handlers = useRef({ onInterim, onFinal });
  handlers.current = { onInterim, onFinal };

  useEffect(() => () => rec.current?.abort(), []);

  const start = useCallback(() => {
    const Ctor = recognitionCtor();
    if (!Ctor) return;
    window.speechSynthesis?.cancel(); // don't transcribe Genie's own voice
    const r = new Ctor();
    r.lang = "en-IN";
    r.interimResults = true;
    r.continuous = false;
    let finalText = "";
    r.onresult = (e) => {
      let interim = "";
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const res = e.results[i]!;
        if (res.isFinal) finalText += res[0].transcript;
        else interim += res[0].transcript;
      }
      handlers.current.onInterim((finalText + interim).trim());
    };
    r.onerror = (e) => {
      setError(e.error === "not-allowed" ? "Microphone access was blocked. Allow it in the browser to talk to Genie." : e.error === "no-speech" ? null : "Couldn't hear that. Try again.");
    };
    r.onend = () => {
      setListening(false);
      rec.current = null;
      if (finalText.trim()) handlers.current.onFinal(finalText.trim());
    };
    rec.current = r;
    setError(null);
    setListening(true);
    r.start();
  }, []);

  const stop = useCallback(() => rec.current?.stop(), []);
  return { listening, error, start, stop, supported: canListen() };
}

/** Speech out: read a reply aloud, without the markdown. */
export function speak(text: string) {
  if (!canSpeak()) return;
  const plain = text
    .replace(/\*\*|__|`|#+\s/g, "")
    .replace(/^\s*[-*•]\s+/gm, "")
    .replace(/₹\s?(\d)/g, "rupees $1")
    .replace(/\s+/g, " ")
    .trim();
  if (!plain) return;
  const synth = window.speechSynthesis;
  synth.cancel();
  const u = new SpeechSynthesisUtterance(plain.slice(0, 600));
  const voices = synth.getVoices();
  u.voice = voices.find((v) => v.lang === "en-IN") ?? voices.find((v) => v.lang.startsWith("en")) ?? null;
  u.lang = u.voice?.lang ?? "en-IN";
  u.rate = 1.02;
  synth.speak(u);
}

export function stopSpeaking() {
  if (canSpeak()) window.speechSynthesis.cancel();
}
