import { useEffect, useRef, useState } from "react";
import { useBoard } from "../context/BoardContext";

interface SpeechResult {
  isFinal: boolean;
  0: { transcript: string };
}

interface SpeechEvent {
  resultIndex: number;
  results: ArrayLike<SpeechResult>;
}

interface SpeechErrorEvent {
  error: string;
}

interface SpeechRecognitionLike {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((event: SpeechEvent) => void) | null;
  onerror: ((event: SpeechErrorEvent) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
}

type SpeechConstructor = new () => SpeechRecognitionLike;

function getSpeechConstructor(): SpeechConstructor | null {
  const speechWindow = window as Window & {
    SpeechRecognition?: SpeechConstructor;
    webkitSpeechRecognition?: SpeechConstructor;
  };
  return speechWindow.SpeechRecognition ?? speechWindow.webkitSpeechRecognition ?? null;
}

export function VoiceNotesDialog({ onClose }: { onClose: () => void }) {
  const { addObjects, objects, showNotification } = useBoard();
  const recognition = useRef<SpeechRecognitionLike | null>(null);
  const [recording, setRecording] = useState(false);
  const [transcript, setTranscript] = useState("");
  const [interim, setInterim] = useState("");
  const [error, setError] = useState("");
  const supported = getSpeechConstructor() !== null;

  useEffect(() => () => {
    const activeRecognition = recognition.current;
    if (!activeRecognition) return;
    activeRecognition.onresult = null;
    activeRecognition.onerror = null;
    activeRecognition.onend = null;
    activeRecognition.stop();
    recognition.current = null;
  }, []);

  function startRecording() {
    const Speech = getSpeechConstructor();
    if (!Speech) {
      setError("Speech recognition is not supported in this browser.");
      return;
    }
    setError("");
    const next = new Speech();
    next.continuous = true;
    next.interimResults = true;
    next.lang = navigator.language || "en-US";
    next.onresult = (event) => {
      let finalText = "";
      let interimText = "";
      for (let index = event.resultIndex; index < event.results.length; index += 1) {
        const result = event.results[index];
        if (result.isFinal) finalText += result[0].transcript;
        else interimText += result[0].transcript;
      }
      if (finalText) setTranscript((current) => `${current}${current.trim() ? "\n" : ""}${finalText.trim()}`);
      setInterim(interimText);
    };
    next.onerror = (event) => {
      setRecording(false);
      setError(event.error === "not-allowed"
        ? "Microphone permission was denied. Allow microphone access and try again."
        : `Speech recognition failed (${event.error}).`);
    };
    next.onend = () => {
      setRecording(false);
      setInterim("");
      if (recognition.current === next) recognition.current = null;
      next.onresult = null;
      next.onerror = null;
      next.onend = null;
    };
    recognition.current = next;
    try {
      next.start();
      setRecording(true);
    } catch (startError) {
      recognition.current = null;
      next.onresult = null;
      next.onerror = null;
      next.onend = null;
      setError(startError instanceof Error ? startError.message : "Unable to start speech recognition.");
    }
  }

  function stopRecording() {
    recognition.current?.stop();
    setRecording(false);
  }

  function createNotes() {
    const lines = transcript.split(/\r?\n|(?<=[.!?])\s+/).map((line) => line.trim()).filter(Boolean);
    if (!lines.length) return;
    if (lines.length > 40) {
      setError("Create up to 40 notes at a time. Split this transcript and confirm in separate batches.");
      return;
    }
    if (lines.some((line) => line.length > 10000)) {
      setError("Each sticky note must be 10,000 characters or fewer. Shorten the transcript and try again.");
      return;
    }
    const right = objects.reduce((value, object) => Math.max(value, object.x + object.w), 20);
    const create = lines.map((text, index) => ({
      id: crypto.randomUUID(),
      type: "sticky" as const,
      x: Math.min(95000, right + 30 + (index % 2) * 195),
      y: 70 + Math.floor(index / 2) * 150,
      w: 180,
      h: 130,
      text,
      color: "#FFF1A8",
    }));
    if (addObjects(create)) {
      showNotification(`${create.length} voice note${create.length === 1 ? "" : "s"} added to the shared board.`);
      onClose();
    }
  }

  return (
    <div className="ai-modal-backdrop" onMouseDown={(event) => {
      if (event.target === event.currentTarget && !recording) onClose();
    }}>
      <section aria-labelledby="voice-notes-title" aria-modal="true" className="ai-modal" role="dialog">
        <header className="ai-modal-header">
          <div>
            <h2 id="voice-notes-title">Voice to sticky notes</h2>
            <p>Review and edit your transcript before adding anything to the shared board.</p>
          </div>
          <button aria-label="Close voice notes" disabled={recording} onClick={onClose} type="button">×</button>
        </header>
        {!supported && <p className="error-message">Speech recognition is unavailable. Try a supported browser such as Chrome.</p>}
        <div className="voice-controls">
          <button className="primary-button" disabled={!supported || recording} onClick={startRecording} type="button">
            {recording ? "Listening…" : "Start recording"}
          </button>
          {recording && <button className="secondary-button" onClick={stopRecording} type="button">Stop recording</button>}
        </div>
        <label htmlFor="voice-transcript">Transcript — one note per line</label>
        <textarea
          id="voice-transcript"
          onChange={(event) => setTranscript(event.target.value)}
          placeholder="Your confirmed speech will appear here. You can edit it before creating notes."
          rows={8}
          value={transcript}
        />
        {interim && <p className="voice-interim" role="status">Listening: {interim}</p>}
        {recording && <p className="ai-job-status" role="status">Recording in progress…</p>}
        {error && <p className="error-message" role="alert">{error}</p>}
        <button className="primary-button" disabled={!transcript.trim() || recording} onClick={createNotes} type="button">
          Create sticky notes
        </button>
      </section>
    </div>
  );
}
