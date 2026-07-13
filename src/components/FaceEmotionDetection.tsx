'use client';

import React, { useRef, useEffect, useState, useCallback } from 'react';
import Webcam from 'react-webcam';
import { useRouter } from 'next/navigation';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Camera, CameraOff, Volume2, VolumeX, Loader2, RefreshCw } from 'lucide-react';
import { useToast } from '@/hooks/use-toast';
import { useAppContext } from '@/context/AppContext';

/* ---------------- EMOTION & MOOD SYSTEM ---------------- */

// Raw emotions from the model
const EMOTIONS: Record<string, { emoji: string; color: string; label: string }> = {
  sad: { emoji: '😢', color: '#3b82f6', label: 'Sad' },
  disgust: { emoji: '🤢', color: '#ef4444', label: 'Disgust' },
  angry: { emoji: '😠', color: '#dc2626', label: 'Angry' },
  neutral: { emoji: '😐', color: '#6b7280', label: 'Neutral' },
  fear: { emoji: '😨', color: '#7c3aed', label: 'Fear' },
  surprise: { emoji: '😲', color: '#f59e0b', label: 'Surprise' },
  happy: { emoji: '😊', color: '#10b981', label: 'Happy' },
};

// MoodyO mood mapping (matches backend)
const MOOD_INFO: Record<string, { emoji: string; color: string; label: string; route: string }> = {
  upbeat: { emoji: '🎉', color: '#10b981', label: 'Upbeat', route: 'happy' },
  calm: { emoji: '😌', color: '#6b7280', label: 'Calm', route: 'calm' },
  low: { emoji: '😔', color: '#3b82f6', label: 'Low Energy', route: 'sad' },
  intense: { emoji: '🔥', color: '#dc2626', label: 'Intense', route: 'angry' },
  avoid: { emoji: '🚫', color: '#9ca3af', label: 'Neutral', route: '' },
};

// Emotion to mood mapping (client-side fallback)
const EMOTION_TO_MOOD: Record<string, string> = {
  happy: 'upbeat',
  surprise: 'upbeat',
  neutral: 'calm',
  sad: 'low',
  fear: 'low',
  angry: 'intense',
  disgust: 'avoid',
};

interface FaceEmotionDetectionProps {
  onEmotionDetected?: (emotion: string) => void;
  autoPlay?: boolean;
}

interface EmotionBuffer {
  emotion: string;
  confidence: number;
  timestamp: number;
}

/* ---------------- COMPONENT ---------------- */

export default function FaceEmotionDetection({
  onEmotionDetected,
  autoPlay = true,
}: FaceEmotionDetectionProps) {
  const webcamRef = useRef<Webcam>(null);
  const router = useRouter();

  // Detection state
  const [isRecording, setIsRecording] = useState(true);
  const [detectedEmotion, setDetectedEmotion] = useState<string | null>(null);
  const [detectedMood, setDetectedMood] = useState<string | null>(null);
  const [confidence, setConfidence] = useState(0);
  const [isLoading, setIsLoading] = useState(false);
  const [isAudioEnabled, setIsAudioEnabled] = useState(true);
  const [lastDetectionTime, setLastDetectionTime] = useState(0);

  // Temporal smoothing buffer (client-side)
  const [emotionBuffer, setEmotionBuffer] = useState<EmotionBuffer[]>([]);
  const [bufferDecision, setBufferDecision] = useState<{ emotion: string; mood: string; confidence: number } | null>(null);

  // UI state
  const [showEmotionDisplay, setShowEmotionDisplay] = useState(false);
  const [emotionDisplayText, setEmotionDisplayText] = useState('');
  const [isNavigating, setIsNavigating] = useState(false);
  const [detectionCount, setDetectionCount] = useState(0);

  // Cooldown state
  const [cooldownActive, setCooldownActive] = useState(false);
  const [cooldownRemaining, setCooldownRemaining] = useState(0);

  const { playlist, setNowPlayingId } = useAppContext();
  const { toast } = useToast();

  // Buffer settings
  const BUFFER_SIZE = 10; // Store last 10 predictions
  const MIN_BUFFER_FOR_DECISION = 3; // Need at least 3 predictions
  const COOLDOWN_DURATION = 20; // 20 seconds cooldown

  /* ---------------- CAMERA HANDLERS ---------------- */

  const handleUserMedia = () => {
    console.log('Camera ready');
  };

  const handleUserMediaError = () => {
    toast({
      title: 'Camera Access Required',
      description: 'Please allow camera access for emotion detection.',
      variant: 'destructive',
    });
  };

  /* ---------------- TEMPORAL SMOOTHING (CLIENT-SIDE) ---------------- */

  const addToBuffer = useCallback((emotion: string, conf: number) => {
    const newEntry: EmotionBuffer = {
      emotion,
      confidence: conf,
      timestamp: Date.now(),
    };

    setEmotionBuffer((prev) => {
      const updated = [...prev, newEntry].slice(-BUFFER_SIZE);
      return updated;
    });
  }, []);

  const getBufferDecision = useCallback(() => {
    if (emotionBuffer.length < MIN_BUFFER_FOR_DECISION) {
      return null;
    }

    // Count emotion occurrences (majority voting)
    const counts: Record<string, number> = {};
    let totalConfidence: Record<string, number> = {};

    emotionBuffer.forEach((entry) => {
      counts[entry.emotion] = (counts[entry.emotion] || 0) + 1;
      totalConfidence[entry.emotion] = (totalConfidence[entry.emotion] || 0) + entry.confidence;
    });

    // Find top emotion
    const sorted = Object.entries(counts).sort((a, b) => b[1] - a[1]);
    if (sorted.length === 0) return null;

    const topEmotion = sorted[0][0];
    const topCount = sorted[0][1];
    const secondCount = sorted.length > 1 ? sorted[1][1] : 0;

    // Calculate margin
    const total = emotionBuffer.length;
    const margin = (topCount - secondCount) / total;

    // Calculate average confidence
    const avgConfidence = totalConfidence[topEmotion] / topCount;

    // Decision thresholds
    if (avgConfidence < 0.40 || margin < 0.10) {
      return { emotion: 'neutral', mood: 'calm', confidence: avgConfidence };
    }

    const mood = EMOTION_TO_MOOD[topEmotion] || 'calm';
    return { emotion: topEmotion, mood, confidence: avgConfidence };
  }, [emotionBuffer]);

  /* ---------------- MUSIC & NAVIGATION ---------------- */

  const playMusicForMood = useCallback(
    (mood: string) => {
      if (!playlist.length) return;

      const moodInfo = MOOD_INFO[mood];
      const targetMood = moodInfo?.route || mood;

      let track;

      if (mood === 'calm' || mood === 'avoid') {
        // For calm/avoid mood, play a random song
        track = playlist[Math.floor(Math.random() * playlist.length)];
      } else {
        // Find songs matching the mood
        const matches = playlist.filter((song: any) =>
          (song.emotions || [song.mood]).includes(targetMood)
        );

        track = matches.length
          ? matches[Math.floor(Math.random() * matches.length)]
          : playlist[Math.floor(Math.random() * playlist.length)];
      }

      if (track && track.id) {
        setNowPlayingId(track.id);
      }
    },
    [playlist, setNowPlayingId]
  );

  const handleFinalDecision = useCallback((emotion: string, mood: string, conf: number) => {
    const emotionInfo = EMOTIONS[emotion] || EMOTIONS['neutral'];
    const moodInfo = MOOD_INFO[mood] || MOOD_INFO['calm'];

    // Show emotion display for 4 seconds
    setShowEmotionDisplay(true);
    setEmotionDisplayText(`${emotionInfo.emoji} ${emotionInfo.label}`);
    setDetectedEmotion(emotion);
    setDetectedMood(mood);
    setConfidence(conf);
    setDetectionCount((c) => c + 1);

    onEmotionDetected?.(mood);

    // Start cooldown
    setCooldownActive(true);
    setCooldownRemaining(COOLDOWN_DURATION);

    // After 4 seconds, navigate and play music
    setTimeout(() => {
      setShowEmotionDisplay(false);
      setIsNavigating(true);

      toast({
        title: `${moodInfo.emoji} ${moodInfo.label} Mood Detected`,
        description: `Playing ${mood === 'avoid' ? 'random' : moodInfo.label.toLowerCase()} music (${Math.round(conf * 100)}% confidence)`,
        duration: 4000,
      });

      if (isAudioEnabled && autoPlay) {
        playMusicForMood(mood);
      }

      // Navigate to mood page (skip for calm/avoid)
      if (moodInfo.route && mood !== 'calm' && mood !== 'avoid') {
        router.push(`/${moodInfo.route}`);
      }

      setIsNavigating(false);
    }, 4000);
  }, [isAudioEnabled, autoPlay, playMusicForMood, onEmotionDetected, toast, router]);

  /* ---------------- COOLDOWN TIMER ---------------- */

  useEffect(() => {
    let interval: NodeJS.Timeout;
    
    if (cooldownActive && cooldownRemaining > 0) {
      interval = setInterval(() => {
        setCooldownRemaining((prev) => {
          if (prev <= 1) {
            setCooldownActive(false);
            return 0;
          }
          return prev - 1;
        });
      }, 1000);
    }

    return () => clearInterval(interval);
  }, [cooldownActive, cooldownRemaining]);

  /* ---------------- ANALYSIS ---------------- */

  const captureAndAnalyze = useCallback(async () => {
    if (!webcamRef.current || !isRecording || isLoading || isNavigating || cooldownActive) return;

    const now = Date.now();
    // Detection interval: 2 seconds for faster response
    if (now - lastDetectionTime < 2000) return;

    try {
      setIsLoading(true);
      setLastDetectionTime(now);

      const imageSrc = webcamRef.current.getScreenshot();
      if (!imageSrc) {
        setIsLoading(false);
        return;
      }

      const blob = await (await fetch(imageSrc)).blob();
      const formData = new FormData();
      formData.append('image', blob);

      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 8000); // 8s timeout

      const res = await fetch('/api/emotion-detect', {
        method: 'POST',
        body: formData,
        signal: controller.signal,
      });

      clearTimeout(timeoutId);

      if (!res.ok) throw new Error('Detection failed');

      const data = await res.json();

      if (data.emotion && data.confidence > 0.30) {
        // Add to client-side buffer
        addToBuffer(data.emotion.toLowerCase(), data.confidence);

        // Check if we have enough data for a decision
        const decision = getBufferDecision();
        if (decision && decision.confidence >= 0.40) {
          setBufferDecision(decision);
          handleFinalDecision(decision.emotion, decision.mood, decision.confidence);
          setIsRecording(false); // Stop after successful detection
          setEmotionBuffer([]); // Clear buffer
        }
      } else if (data.error) {
        console.log('Detection issue:', data.error);
      }
    } catch (e: any) {
      if (e.name === 'AbortError') {
        console.log('Detection timed out, retrying...');
      } else {
        console.error('Detection error:', e);
      }
    } finally {
      setIsLoading(false);
    }
  }, [isRecording, isLoading, isNavigating, cooldownActive, lastDetectionTime, addToBuffer, getBufferDecision, handleFinalDecision]);

  /* ---------------- AUTO LOOP ---------------- */

  useEffect(() => {
    let interval: ReturnType<typeof setInterval>;

    if (isRecording && !isNavigating && !cooldownActive) {
      // Initial detection after 500ms to let camera warm up
      const initialTimeout = setTimeout(() => {
        captureAndAnalyze();
      }, 500);

      // Then every 2 seconds
      interval = setInterval(captureAndAnalyze, 2000);

      return () => {
        clearTimeout(initialTimeout);
        clearInterval(interval);
      };
    }

    return () => clearInterval(interval);
  }, [isRecording, isNavigating, cooldownActive, captureAndAnalyze]);

  /* ---------------- RESET HANDLER ---------------- */

  const handleReset = () => {
    setIsRecording(true);
    setDetectedEmotion(null);
    setDetectedMood(null);
    setConfidence(0);
    setEmotionBuffer([]);
    setBufferDecision(null);
    setLastDetectionTime(0);
    setCooldownActive(false);
    setCooldownRemaining(0);
  };

  /* ---------------- UI ---------------- */

  return (
    <Card className="p-4 space-y-4">
      <div className="relative aspect-video bg-black rounded-lg overflow-hidden">
        {isRecording ? (
          <Webcam
            ref={webcamRef}
            audio={false}
            screenshotFormat="image/jpeg"
            screenshotQuality={0.8}
            onUserMedia={handleUserMedia}
            onUserMediaError={handleUserMediaError}
            className="w-full h-full object-cover"
            videoConstraints={{
              width: 640,
              height: 480,
              facingMode: 'user',
            }}
          />
        ) : (
          <div className="flex items-center justify-center h-full text-white bg-gradient-to-br from-gray-800 to-gray-900">
            {detectedEmotion && detectedMood ? (
              <div className="text-center space-y-3">
                <span className="text-7xl block">
                  {EMOTIONS[detectedEmotion]?.emoji || '😐'}
                </span>
                <p className="text-2xl font-semibold">{EMOTIONS[detectedEmotion]?.label || 'Unknown'}</p>
                <div className="flex items-center justify-center gap-2">
                  <Badge style={{ backgroundColor: MOOD_INFO[detectedMood]?.color || '#6b7280' }}>
                    {MOOD_INFO[detectedMood]?.emoji} {MOOD_INFO[detectedMood]?.label} Mood
                  </Badge>
                </div>
              </div>
            ) : (
              'Camera Off'
            )}
          </div>
        )}

        {/* Loading overlay */}
        {isLoading && (
          <div className="absolute inset-0 bg-black/60 flex flex-col items-center justify-center text-white">
            <Loader2 className="w-12 h-12 animate-spin mb-2" />
            <p className="text-lg">Analyzing emotion...</p>
            <p className="text-sm text-white/60">Buffer: {emotionBuffer.length}/{MIN_BUFFER_FOR_DECISION}+</p>
          </div>
        )}

        {/* Emotion display overlay - shown for 4 seconds */}
        {showEmotionDisplay && (
          <div className="absolute inset-0 bg-gradient-to-t from-black/90 to-black/40 flex items-center justify-center">
            <div className="text-center space-y-4">
              <span className="text-9xl block animate-bounce">
                {EMOTIONS[detectedEmotion || 'neutral']?.emoji}
              </span>
              <p className="text-5xl font-bold text-white">
                {emotionDisplayText}
              </p>
              <p className="text-2xl text-white/80">
                Confidence: {Math.round(confidence * 100)}%
              </p>
              {detectedMood && (
                <Badge 
                  className="text-lg px-4 py-2"
                  style={{ backgroundColor: MOOD_INFO[detectedMood]?.color || '#6b7280' }}
                >
                  {MOOD_INFO[detectedMood]?.emoji} {MOOD_INFO[detectedMood]?.label} Mood
                </Badge>
              )}
              <p className="text-white/60 text-sm mt-4">
                Playing matching music in a moment...
              </p>
            </div>
          </div>
        )}

        {/* Cooldown indicator */}
        {cooldownActive && !showEmotionDisplay && (
          <div className="absolute bottom-4 left-4 right-4">
            <div className="bg-black/70 rounded-lg p-3 text-white text-center">
              <p className="text-sm">Mood locked for stability</p>
              <p className="text-lg font-bold">{cooldownRemaining}s remaining</p>
            </div>
          </div>
        )}

        {/* Status indicator */}
        <div className="absolute top-4 right-4">
          {isRecording && !cooldownActive && (
            <div className="flex items-center gap-2 bg-black/60 px-3 py-2 rounded-full">
              <span className="w-3 h-3 bg-red-500 rounded-full animate-pulse"></span>
              <span className="text-white text-sm">Scanning...</span>
            </div>
          )}
          {cooldownActive && !showEmotionDisplay && (
            <div className="flex items-center gap-2 bg-orange-500/80 px-3 py-2 rounded-full">
              <span className="text-white text-sm">⏸️ Cooldown</span>
            </div>
          )}
        </div>

        {/* Buffer progress */}
        {isRecording && emotionBuffer.length > 0 && !cooldownActive && (
          <div className="absolute bottom-4 left-4">
            <div className="bg-black/60 px-3 py-2 rounded-lg">
              <p className="text-white text-xs">
                Buffer: {emotionBuffer.length}/{MIN_BUFFER_FOR_DECISION}+ frames
              </p>
            </div>
          </div>
        )}
      </div>

      <div className="flex justify-between items-center gap-2">
        <Button
          onClick={() => {
            if (cooldownActive) {
              handleReset();
            } else {
              setIsRecording((r) => !r);
              if (!isRecording) {
                setDetectedEmotion(null);
                setDetectedMood(null);
                setLastDetectionTime(0);
                setEmotionBuffer([]);
              }
            }
          }}
          variant={isRecording ? 'destructive' : 'default'}
          className="flex items-center gap-2"
        >
          {cooldownActive ? (
            <>
              <RefreshCw className="w-4 h-4" />
              Reset & Detect Again
            </>
          ) : isRecording ? (
            <>
              <CameraOff className="w-4 h-4" />
              Stop Detection
            </>
          ) : (
            <>
              <Camera className="w-4 h-4" />
              Start Detection
            </>
          )}
        </Button>

        <Button
          onClick={() => setIsAudioEnabled((a) => !a)}
          variant={isAudioEnabled ? 'default' : 'outline'}
          size="icon"
          title={isAudioEnabled ? 'Music enabled' : 'Music disabled'}
        >
          {isAudioEnabled ? <Volume2 className="w-4 h-4" /> : <VolumeX className="w-4 h-4" />}
        </Button>
      </div>

      <div className="text-sm text-muted-foreground flex gap-4 flex-wrap">
        <span>Detections: {detectionCount}</span>
        <span>Buffer: {emotionBuffer.length}</span>
        {detectedMood && (
          <span>Mood: {MOOD_INFO[detectedMood]?.label}</span>
        )}
      </div>

      <div className="bg-blue-50 dark:bg-blue-950 p-3 rounded text-sm">
        <p className="font-medium mb-1">🎭 How MoodyO Emotion Detection Works:</p>
        <ol className="list-decimal list-inside space-y-1 text-muted-foreground">
          <li>Look at the camera with a clear facial expression</li>
          <li>Multiple frames are analyzed for stability (temporal smoothing)</li>
          <li>Your emotion is detected and displayed for 4 seconds</li>
          <li>Songs matching your mood start playing automatically</li>
          <li>20-second cooldown prevents rapid music changes</li>
        </ol>
      </div>
    </Card>
  );
}
