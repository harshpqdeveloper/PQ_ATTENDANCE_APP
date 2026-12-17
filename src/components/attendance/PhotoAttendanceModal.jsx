import { useCallback, useEffect, useRef, useState } from 'react';
import { Camera, CameraOff, CheckCircle2, Loader2, RotateCcw, ScanFace, Send, TriangleAlert, UserRoundX } from 'lucide-react';
import { supabase } from '../../lib/supabase';
import { errorMessage } from '../../lib/errors';
import { loadFaceDetector } from '../../lib/faceDetector';
import {
  actionLabel, base64Bytes, faceFraming, failureReasonLabel, GPS_FAILURE_MESSAGE, jpegBase64, meanBrightness, MIN_BRIGHTNESS,
  PENDING_IN_MESSAGE, PHOTO_MAX_BYTES, PHOTO_MIN_BYTES, TOO_CLOSE_MESSAGE,
} from '../../lib/photoAttendance';
import { formatTime } from '../../lib/time';
import { Modal } from '../ui/Modal';
import { Button } from '../ui/Button';
import { Alert } from '../ui/Feedback';

const MAX_SIDE = 1024; // px, longest side of the saved photo
const DETECTOR_WAIT_MS = 8000; // after this, capture is allowed without the face check
const TARGET_BYTES = 600000; // photo size aimed for (the server accepts up to 1.5 MB)

function cameraErrorMessage(err) {
  switch (err?.name) {
    case 'NotAllowedError':
    case 'SecurityError':
      return 'Camera permission was denied. Allow the camera for this website (browser menu → Site settings → Camera), then tap Try again.';
    case 'NotFoundError':
    case 'OverconstrainedError':
      return 'No front camera was found on this device.';
    case 'NotReadableError':
    case 'AbortError':
      return 'The camera is being used by another app. Close that app, then tap Try again.';
    default:
      return err?.message ? `The camera could not be opened: ${err.message}` : 'The camera could not be opened.';
  }
}

const FACE_UI = {
  loading: { tone: 'text-white', icon: Loader2, spin: true, text: 'Preparing the face check…' },
  unavailable: { tone: 'text-white', icon: ScanFace, text: 'Keep your face and the office around you in the photo.' },
  none: { tone: 'text-amber-200', icon: UserRoundX, text: 'No face found — keep your face in the frame.' },
  too_close: { tone: 'text-amber-200', icon: TriangleAlert, text: TOO_CLOSE_MESSAGE },
  ok: { tone: 'text-emerald-200', icon: CheckCircle2, text: 'Face and surroundings visible.' },
};

/**
 * Live front-camera capture for a photo attendance request (GPS failed).
 * Only the live camera is used: there is no file / gallery picker. The photo is
 * sent as a PENDING request; attendance is recorded only if an administrator
 * approves it. Mount it only while it is needed (it opens the camera on mount
 * and always stops it on unmount).
 *
 * flow: { action: 'in'|'out', reason, detail, evidence: {latitude, longitude, accuracy, timestamp} | null }
 */
export function PhotoAttendanceModal({ flow, offsetMs = 0, onClose, onSubmitted, onStale }) {
  const videoRef = useRef(null);
  const streamRef = useRef(null);
  const startToken = useRef(0);
  const detectorRef = useRef(null);
  const mountedRef = useRef(true);

  const [phase, setPhase] = useState('starting'); // starting | live | captured | error
  const [cameraError, setCameraError] = useState(null);
  const [detectorReady, setDetectorReady] = useState(false);
  const [face, setFace] = useState({ status: 'loading' });
  const [notice, setNotice] = useState(null);
  const [shot, setShot] = useState(null);
  const [capturing, setCapturing] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState(null);

  const stopCamera = useCallback(() => {
    startToken.current += 1; // a start still waiting for permission is cancelled
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    if (videoRef.current) videoRef.current.srcObject = null;
  }, []);

  const startCamera = useCallback(async () => {
    stopCamera();
    const token = startToken.current;
    setPhase('starting');
    setCameraError(null);
    setNotice(null);
    if (!navigator.mediaDevices?.getUserMedia) {
      setCameraError(window.isSecureContext === false
        ? 'The camera needs a secure (https://) connection.'
        : 'This browser cannot open the camera. Open the app in Chrome (Android) or Safari (iPhone).');
      setPhase('error');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 720 } },
      });
      if (token !== startToken.current || !mountedRef.current) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      streamRef.current = stream;
      stream.getVideoTracks()[0]?.addEventListener('ended', () => {
        if (streamRef.current !== stream || !mountedRef.current) return;
        setCameraError('The camera stopped. Tap Try again.');
        setPhase('error');
      });
      const video = videoRef.current;
      if (video) {
        video.srcObject = stream;
        await video.play().catch(() => {});
      }
      setPhase('live');
    } catch (err) {
      if (token !== startToken.current || !mountedRef.current) return;
      setCameraError(cameraErrorMessage(err));
      setPhase('error');
    }
  }, [stopCamera]);

  // Camera on while open, always off when closed.
  useEffect(() => {
    mountedRef.current = true;
    startCamera();
    return () => {
      mountedRef.current = false;
      stopCamera();
    };
  }, [startCamera, stopCamera]);

  // Face detector (downloaded on first use); capture is allowed without it if it fails or is slow.
  useEffect(() => {
    let active = true;
    const slow = setTimeout(() => active && setFace((f) => (f.status === 'loading' ? { status: 'unavailable' } : f)), DETECTOR_WAIT_MS);
    loadFaceDetector()
      .then((d) => {
        if (!active) return;
        detectorRef.current = d;
        setDetectorReady(true);
      })
      .catch(() => active && setFace({ status: 'unavailable' }));
    return () => {
      active = false;
      clearTimeout(slow);
    };
  }, []);

  // Live framing guidance while the camera is on.
  useEffect(() => {
    if (phase !== 'live' || !detectorReady) return undefined;
    let cancelled = false;
    let timer;
    const tick = async () => {
      const video = videoRef.current;
      if (cancelled) return;
      if (!video || video.readyState < 2 || !video.videoWidth) {
        timer = setTimeout(tick, 300);
        return;
      }
      try {
        const faces = await detectorRef.current.detect(video);
        if (cancelled) return;
        setFace(faceFraming(faces, video.videoWidth, video.videoHeight));
      } catch {
        if (!cancelled) setFace({ status: 'unavailable' });
        return;
      }
      timer = setTimeout(tick, 350);
    };
    tick();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [phase, detectorReady]);

  const capture = async () => {
    if (capturing) return;
    setCapturing(true);
    try {
      await takePhoto();
    } finally {
      if (mountedRef.current) setCapturing(false);
    }
  };

  const takePhoto = async () => {
    const video = videoRef.current;
    const track = streamRef.current?.getVideoTracks()[0];
    if (!video?.videoWidth || !track || track.readyState !== 'live') {
      setCameraError('The camera stopped. Tap Try again.');
      setPhase('error');
      return;
    }
    setNotice(null);
    setSubmitError(null);
    const scale = Math.min(1, MAX_SIDE / Math.max(video.videoWidth, video.videoHeight));
    const w = Math.round(video.videoWidth * scale);
    const h = Math.round(video.videoHeight * scale);
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(video, 0, 0, w, h);
    const capturedAtMs = Date.now();

    if (meanBrightness(ctx.getImageData(0, 0, w, h).data) < MIN_BRIGHTNESS) {
      setNotice('The photo is too dark. Uncover the camera, turn towards the light and try again.');
      return;
    }
    // Same framing check on the exact frame being saved.
    let framing = { status: 'unavailable', faces: null };
    if (detectorRef.current) {
      try {
        framing = faceFraming(await detectorRef.current.detect(canvas), w, h);
      } catch {
        /* guidance only */
      }
    }
    if (framing.status === 'too_close') {
      setFace(framing);
      setNotice(TOO_CLOSE_MESSAGE);
      return;
    }
    // Usually 100–250 KB; kept under ~600 KB so the request stays small on mobile data.
    let dataUrl = null;
    let b64 = null;
    for (const quality of [0.82, 0.7, 0.55, 0.4]) {
      dataUrl = canvas.toDataURL('image/jpeg', quality);
      b64 = jpegBase64(dataUrl);
      if (!b64 || base64Bytes(b64) <= TARGET_BYTES) break;
    }
    const bytes = base64Bytes(b64);
    if (!b64 || bytes < PHOTO_MIN_BYTES || bytes > PHOTO_MAX_BYTES) {
      setNotice('The photo could not be created. Please try again.');
      return;
    }
    setShot({ dataUrl, base64: b64, width: w, height: h, capturedAtMs, framing });
    setPhase('captured');
    stopCamera(); // camera light off while reviewing
  };

  const retake = () => {
    setShot(null);
    setSubmitError(null);
    startCamera();
  };

  const submit = async () => {
    if (!shot || submitting) return;
    setSubmitting(true);
    setSubmitError(null);
    const ev = flow.evidence;
    const f = shot.framing;
    try {
      const { data, error } = await supabase.rpc('submit_attendance_request', {
        p_action: flow.action,
        p_photo_base64: shot.base64,
        // Capture time, corrected to the server clock (handles wrong phone clocks).
        p_captured_at: new Date(shot.capturedAtMs + offsetMs).toISOString(),
        p_failure_reason: flow.reason,
        p_failure_detail: flow.detail ? String(flow.detail).slice(0, 300) : null,
        p_latitude: ev?.latitude ?? null,
        p_longitude: ev?.longitude ?? null,
        p_accuracy: ev?.accuracy ?? null,
        p_gps_captured_at: ev?.timestamp ? new Date(ev.timestamp + offsetMs).toISOString() : null,
        p_face_check: {
          detector: detectorRef.current ? 'tiny_face_detector' : 'unavailable',
          backend: detectorRef.current?.backend ?? null,
          status: f.status,
          faces: f.faces ?? null,
          face_height_ratio: f.heightRatio ?? null,
          face_width_ratio: f.widthRatio ?? null,
          score: f.score ?? null,
        },
        p_photo_width: shot.width,
        p_photo_height: shot.height,
      });
      if (error) throw error;
      if (data?.ok) {
        onSubmitted?.(data.request, data.message);
        return;
      }
      setSubmitError(data?.message || 'The request could not be sent.');
      if (['DUPLICATE_REQUEST', 'ALREADY_PUNCHED_IN', 'ALREADY_PUNCHED_OUT', 'NOT_PUNCHED_IN'].includes(data?.code)) onStale?.();
    } catch (err) {
      setSubmitError(errorMessage(err));
    } finally {
      if (mountedRef.current) setSubmitting(false);
    }
  };

  const headline = flow.reason === 'PUNCH_IN_PENDING' ? PENDING_IN_MESSAGE : GPS_FAILURE_MESSAGE;
  const acc = flow.evidence?.accuracy;
  const faceUi = FACE_UI[face.status] ?? FACE_UI.unavailable;
  const FaceIcon = faceUi.icon;
  const guideTone = face.status === 'ok' ? 'border-emerald-300' : face.status === 'too_close' ? 'border-amber-300' : 'border-white/70';
  const canCapture = phase === 'live' && !capturing && face.status !== 'loading' && face.status !== 'too_close';

  let footer;
  if (phase === 'captured') {
    footer = (
      <>
        <Button variant="secondary" icon={RotateCcw} onClick={retake} disabled={submitting}>Retake</Button>
        <Button icon={Send} onClick={submit} loading={submitting}>Submit for approval</Button>
      </>
    );
  } else {
    footer = (
      <>
        <Button variant="secondary" onClick={onClose}>Cancel</Button>
        <Button icon={Camera} onClick={capture} disabled={!canCapture} loading={capturing} data-autofocus>Capture photo</Button>
      </>
    );
  }

  return (
    <Modal
      open
      onClose={submitting ? undefined : onClose}
      dismissible={!submitting}
      title={`Live photo · ${actionLabel(flow.action)}`}
      description="Sent to the administrator for approval"
      icon={Camera}
      size="md"
      footer={footer}
    >
      <Alert tone="warning" icon={TriangleAlert} title={headline}>
        Reason: {failureReasonLabel(flow.reason)}
        {Number.isFinite(acc) ? ` (location accuracy ±${Math.round(acc)} m)` : ''}
      </Alert>

      <div className="relative mx-auto mt-4 aspect-[3/4] max-h-[52dvh] w-full overflow-hidden rounded-2xl bg-navy-950">
        <video
          ref={videoRef}
          playsInline
          muted
          autoPlay
          aria-label="Front camera preview"
          className={`size-full object-contain ${phase === 'captured' ? 'hidden' : ''}`}
          style={{ transform: 'scaleX(-1)' }}
        />
        {phase === 'captured' && shot && <img src={shot.dataUrl} alt="Captured photo" className="absolute inset-0 size-full object-contain" />}

        {phase === 'live' && (
          <>
            <div
              className={`pointer-events-none absolute top-[14%] left-1/2 h-[38%] w-[46%] -translate-x-1/2 rounded-[50%] border-2 border-dashed ${guideTone}`}
              aria-hidden="true"
            />
            <p className={`absolute inset-x-3 bottom-3 flex items-center gap-2 rounded-xl bg-navy-950/70 px-3 py-2 text-[13px] font-semibold backdrop-blur ${faceUi.tone}`} role="status" aria-live="polite">
              <FaceIcon className={`size-4 shrink-0 ${faceUi.spin ? 'animate-spin' : ''}`} /> {faceUi.text}
            </p>
          </>
        )}
        {phase === 'starting' && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-sm text-navy-100">
            <Loader2 className="size-7 animate-spin" /> Opening the front camera… Tap “Allow” if asked.
          </div>
        )}
        {phase === 'error' && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 px-6 text-center text-sm text-navy-100">
            <CameraOff className="size-8 text-rose-300" />
            <p>{cameraError}</p>
            <Button size="sm" variant="glass" icon={RotateCcw} onClick={startCamera}>Try again</Button>
          </div>
        )}
      </div>

      {notice && (
        <p className="mt-3 flex items-start gap-2 text-sm font-medium text-amber-700" role="alert">
          <TriangleAlert className="mt-0.5 size-4 shrink-0" /> {notice}
        </p>
      )}
      {phase === 'captured' && shot && (
        <div className="mt-3 space-y-2 text-[13px] text-slate-600">
          <p>Photo taken at <b className="text-navy-950 tabular-nums">{formatTime(new Date(shot.capturedAtMs + offsetMs), { seconds: true })}</b>. Check that your face and the office around you are clear.</p>
          {shot.framing.status === 'none' && (
            <p className="flex items-start gap-2 font-medium text-amber-700">
              <UserRoundX className="mt-0.5 size-4 shrink-0" /> No face was found in this photo. The administrator may reject it — consider retaking.
            </p>
          )}
        </div>
      )}
      {submitError && <Alert tone="error" className="mt-3">{submitError}</Alert>}

      <ul className="mt-4 list-disc space-y-1 pl-5 text-xs leading-relaxed text-slate-500">
        <li>Hold the phone at arm’s length: your face <b>and</b> the office around you (desk, walls, signboard) must be visible.</li>
        <li>Only a live camera photo is accepted — gallery pictures cannot be used.</li>
        <li>Your photo, its time and the location details your phone reported are sent to the administrator. Attendance is recorded only if the administrator approves.</li>
      </ul>
    </Modal>
  );
}
