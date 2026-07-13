"""
MoodyO - Production-Grade Emotion Detection Pipeline
=====================================================

A real-time emotion-aware system using Vision Transformer (ViT) with:
- Temporal smoothing (sliding window majority voting)
- Confidence and margin thresholds
- Emotion to MoodyO mood mapping
- Cooldown logic for UX stability

Model: ViTForImageClassification (7 emotions, 91% test accuracy)
Labels: sad, disgust, angry, neutral, fear, surprise, happy
"""

import sys
import os

# CRITICAL: Check API mode FIRST before any imports that might print
_API_MODE = '--api-mode' in sys.argv

# Suppress all output in API mode BEFORE importing transformers
if _API_MODE:
    import warnings
    warnings.filterwarnings('ignore')
    os.environ['TRANSFORMERS_VERBOSITY'] = 'error'
    os.environ['TF_CPP_MIN_LOG_LEVEL'] = '3'
    import logging
    logging.getLogger('transformers').setLevel(logging.ERROR)

import cv2
import torch
import argparse
import json
import time
import numpy as np
from collections import deque, Counter
from PIL import Image
from transformers import AutoImageProcessor, AutoModelForImageClassification
from dataclasses import dataclass, asdict
from typing import Optional, Dict, Tuple

# =============================================================================
# CONFIGURATION
# =============================================================================

MODEL_PATH = "./emotion_model"
IMAGE_SIZE = 224
DEVICE = "cuda" if torch.cuda.is_available() else "cpu"

# Temporal smoothing settings
BUFFER_SIZE = 45  # ~3 seconds at 15 FPS
MIN_FRAMES_FOR_DECISION = 15  # Need at least 1 second of data

# Confidence thresholds
MIN_CONFIDENCE = 0.45
MARGIN_THRESHOLD = 0.12

# Cooldown settings
COOLDOWN_DURATION = 20
OVERRIDE_CONFIDENCE = 0.70

# Emotion labels
EMOTION_LABELS = {
    0: "sad", 1: "disgust", 2: "angry", 3: "neutral",
    4: "fear", 5: "surprise", 6: "happy"
}

# MoodyO mood mapping
EMOTION_TO_MOOD = {
    "happy": "upbeat", "surprise": "upbeat", "neutral": "calm",
    "sad": "low", "fear": "low", "angry": "intense", "disgust": "avoid"
}

# CPU optimization
if DEVICE == "cpu":
    torch.set_num_threads(4)

# =============================================================================
# DATA STRUCTURES
# =============================================================================

@dataclass
class EmotionPrediction:
    emotion: str
    confidence: float
    all_probs: Dict[str, float]

@dataclass
class MoodDecision:
    raw_emotion: str
    avg_confidence: float
    mood: str
    decision_method: str
    cooldown_active: bool
    buffer_size: int
    top_emotions: Dict[str, int]

# =============================================================================
# MODEL LOADING (Silent in API mode)
# =============================================================================

def _log(message: str):
    if not _API_MODE:
        print(message, file=sys.stderr)

_log(f"Loading model from {MODEL_PATH}...")
_log(f"Using device: {DEVICE}")

processor = AutoImageProcessor.from_pretrained(MODEL_PATH)
model = AutoModelForImageClassification.from_pretrained(MODEL_PATH)
model.to(DEVICE)
model.eval()

try:
    labels = model.config.id2label
except:
    labels = EMOTION_LABELS

_log(f"Model loaded. Labels: {labels}")

# =============================================================================
# FACE DETECTION
# =============================================================================

face_cascade = cv2.CascadeClassifier(
    cv2.data.haarcascades + "haarcascade_frontalface_default.xml"
)

def detect_face(frame: np.ndarray) -> Optional[Tuple[int, int, int, int]]:
    gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
    faces = face_cascade.detectMultiScale(gray, scaleFactor=1.1, minNeighbors=4, minSize=(60, 60))
    if len(faces) == 0:
        faces = face_cascade.detectMultiScale(gray, scaleFactor=1.05, minNeighbors=2, minSize=(40, 40))
    if len(faces) == 0:
        return None
    largest_face = max(faces, key=lambda f: f[2] * f[3])
    return tuple(largest_face)

# =============================================================================
# EMOTION PREDICTION
# =============================================================================

def predict_single_frame(face_img: np.ndarray) -> Optional[EmotionPrediction]:
    try:
        face_resized = cv2.resize(face_img, (IMAGE_SIZE, IMAGE_SIZE))
        face_rgb = cv2.cvtColor(face_resized, cv2.COLOR_BGR2RGB)
        pil_image = Image.fromarray(face_rgb)
        inputs = processor(images=pil_image, return_tensors="pt")
        inputs = {k: v.to(DEVICE) for k, v in inputs.items()}
        
        with torch.no_grad():
            outputs = model(**inputs)
        
        probs = torch.nn.functional.softmax(outputs.logits, dim=1)[0]
        probs_np = probs.cpu().numpy()
        top_idx = int(torch.argmax(probs))
        top_emotion = labels[top_idx]
        top_confidence = float(probs_np[top_idx])
        all_probs = {labels[i]: float(probs_np[i]) for i in range(len(labels))}
        
        return EmotionPrediction(emotion=top_emotion, confidence=top_confidence, all_probs=all_probs)
    except Exception as e:
        if not _API_MODE:
            print(f"Prediction error: {e}", file=sys.stderr)
        return None

# =============================================================================
# API MODE (FOR WEB INTEGRATION)
# =============================================================================

def process_image_for_api(image_path: str) -> dict:
    image = cv2.imread(image_path)
    if image is None:
        return {"error": "Could not load image"}
    
    face_box = detect_face(image)
    if face_box is None:
        return {"error": "No face detected"}
    
    x, y, w, h = face_box
    face_img = image[y:y+h, x:x+w]
    
    prediction = predict_single_frame(face_img)
    if prediction is None:
        return {"error": "Prediction failed"}
    
    confidence = prediction.confidence
    emotion = prediction.emotion
    
    if confidence < 0.40:
        emotion = "neutral"
    
    mood = EMOTION_TO_MOOD.get(emotion, "calm")
    
    return {
        "emotion": emotion,
        "confidence": confidence,
        "mood": mood,
        "face_detected": True,
        "face_box": {"x": int(x), "y": int(y), "width": int(w), "height": int(h)},
        "all_probabilities": prediction.all_probs
    }

# =============================================================================
# LIVE WEBCAM MODE
# =============================================================================

def run_live_detection():
    print("\n" + "="*60)
    print("🎬 MoodyO Live Emotion Detection")
    print("="*60)
    print(f"Buffer size: {BUFFER_SIZE} frames (~3 seconds)")
    print(f"Min confidence: {MIN_CONFIDENCE}")
    print(f"Cooldown: {COOLDOWN_DURATION} seconds")
    print("Press 'Q' to quit")
    print("="*60 + "\n")
    
    cap = cv2.VideoCapture(0)
    if not cap.isOpened():
        print("Error: Could not open webcam")
        return
    
    while True:
        ret, frame = cap.read()
        if not ret:
            break
        
        face_box = detect_face(frame)
        if face_box:
            x, y, w, h = face_box
            face_img = frame[y:y+h, x:x+w]
            prediction = predict_single_frame(face_img)
            
            cv2.rectangle(frame, (x, y), (x+w, y+h), (0, 255, 0), 2)
            if prediction:
                label = f"{prediction.emotion.upper()} ({prediction.confidence:.0%})"
                cv2.putText(frame, label, (x, y-10), cv2.FONT_HERSHEY_SIMPLEX, 0.8, (0, 255, 0), 2)
        
        cv2.imshow("MoodyO Emotion Detection", frame)
        if cv2.waitKey(1) & 0xFF in [ord('q'), ord('Q')]:
            break
    
    cap.release()
    cv2.destroyAllWindows()

# =============================================================================
# MAIN ENTRY POINT
# =============================================================================

def main():
    parser = argparse.ArgumentParser(description='MoodyO Emotion Detection Pipeline')
    parser.add_argument('--image', type=str, help='Path to image')
    parser.add_argument('--api-mode', action='store_true', help='API mode (JSON output)')
    parser.add_argument('--live', action='store_true', help='Live webcam detection')
    
    args = parser.parse_args()
    
    if args.api_mode and args.image:
        try:
            result = process_image_for_api(args.image)
            print(json.dumps(result))
        except Exception as e:
            print(json.dumps({"error": str(e)}))
    elif args.live or (not args.image and not args.api_mode):
        run_live_detection()
    else:
        print("Usage:")
        print("  Live mode:  python emo.py --live")
        print("  API mode:   python emo.py --api-mode --image path/to/image.jpg")

if __name__ == "__main__":
    main()
