import React, { useState, useRef, useEffect, useCallback } from 'react';
import { Capacitor } from '@capacitor/core';
import { useNavigate } from 'react-router-dom';
import PageMeta from "../../components/common/PageMeta";
import useAuth from "../../hooks/useAuth";
import constants from '../../constants';
import Toast from '../../components/ui/toast/Toast';
import useLocationTracking from '../../hooks/useLocationTracking';
import useAttendanceCheck from '../../hooks/useAttendanceCheck';
import useBackgroundLocationTracking from '../../hooks/useBackgroundLocationTracking';
import { PulseLoadAnimation } from '../../components/ui/loading';
import ApplyLeaveModal from '../../components/attendance/ApplyLeaveModal';

interface LocationData {
  latitude: number;
  longitude: number;
  accuracy: number;
  timestamp: number;
}

interface AttendanceRecord {
  id: string;
  userId: number;
  userName: string;
  date: string;
  time: string;
  location: LocationData;
  selfieData: string;
  status: 'present' | 'absent';
  source: 'app' | 'web';
}

type Lang = 'en' | 'hi';
type LocState = 'checking' | 'ok' | 'denied' | 'unavailable';

// Re-ask for location this often while it is still missing
const LOCATION_REPROMPT_MS = 2 * 60 * 1000;
const LANG_KEY = 'attendanceLang';

const TEXT = {
  en: {
    pageTitle: 'Mark attendance',
    loading: 'Loading...',
    required: 'Mark your attendance to use the rest of the app',
    stepLocation: 'Location',
    stepSelfie: 'Selfie',
    stepSubmit: 'Submit',
    location: 'Location',
    locOk: 'Detected',
    locChecking: 'Checking...',
    locDenied: 'Not allowed',
    locUnavailable: 'Not found',
    allowShort: 'Allow',
    startCamera: 'Start camera',
    cameraHint: 'Face the camera in good light',
    preparing: 'Starting camera...',
    cameraReady: 'Camera ready',
    capture: 'Capture',
    cancel: 'Cancel',
    retake: 'Retake',
    submit: 'Mark attendance',
    submitting: 'Submitting...',
    needLocation: 'Allow location to mark attendance',
    pastAttendance: 'Past attendance',
    applyLeave: 'Apply for leave',
    doneTitle: 'Attendance marked for today',
    doneBody: 'You have already marked your attendance for today.',
    promptTitleDenied: 'Allow location access',
    promptTitleOff: 'Turn on location',
    promptBody: "Your location is required to mark attendance. We'll ask again every 2 minutes until it's allowed.",
    promptAllow: 'Allow location',
    promptAsking: 'Asking...',
    promptLater: 'Remind me in 2 min',
    promptHelpDenied: 'If no popup appears: open browser/app Settings → Site settings → Location → Allow, then tap "Allow location" again.',
    promptHelpOff: "Turn on your phone's GPS / Location from the quick settings, then tap \"Allow location\" again.",
    // toasts
    tMarked: 'Attendance marked',
    tMarkFailed: 'Failed to mark attendance',
    tSubmitError: 'Error submitting attendance',
    tNeedBoth: 'Capture a selfie and allow location first',
    tCamWait: 'Wait for the camera to be ready before capturing.',
    tVideoNotReady: 'Camera not ready yet. Try again in a moment.',
    tNoDims: 'Camera picture not available. Restart the camera.',
    tCaptureFail: "Couldn't capture the photo. Try again.",
    tCamFail: 'Camera access failed. ',
    tCamDenied: 'Allow camera permission and try again.',
    tCamNotFound: 'No camera found on this device.',
    tCamBusy: 'Camera is being used by another app.',
    tCamUnsupported: 'Camera not supported in this browser.',
    tLocOk: 'Location allowed',
  },
  hi: {
    pageTitle: 'हाज़िरी लगाएँ',
    loading: 'लोड हो रहा है...',
    required: 'ऐप इस्तेमाल करने के लिए पहले हाज़िरी लगाएँ',
    stepLocation: 'लोकेशन',
    stepSelfie: 'सेल्फ़ी',
    stepSubmit: 'जमा करें',
    location: 'लोकेशन',
    locOk: 'मिल गई',
    locChecking: 'जाँच रहे हैं...',
    locDenied: 'अनुमति नहीं',
    locUnavailable: 'नहीं मिली',
    allowShort: 'अनुमति दें',
    startCamera: 'कैमरा चालू करें',
    cameraHint: 'अच्छी रोशनी में कैमरे की ओर देखें',
    preparing: 'कैमरा चालू हो रहा है...',
    cameraReady: 'कैमरा तैयार',
    capture: 'फ़ोटो लें',
    cancel: 'रद्द करें',
    retake: 'दोबारा लें',
    submit: 'हाज़िरी लगाएँ',
    submitting: 'जमा हो रहा है...',
    needLocation: 'हाज़िरी के लिए लोकेशन की अनुमति दें',
    pastAttendance: 'पिछली हाज़िरी',
    applyLeave: 'छुट्टी के लिए आवेदन',
    doneTitle: 'आज की हाज़िरी लग गई',
    doneBody: 'आपने आज की हाज़िरी पहले ही लगा दी है।',
    promptTitleDenied: 'लोकेशन की अनुमति दें',
    promptTitleOff: 'लोकेशन चालू करें',
    promptBody: 'हाज़िरी लगाने के लिए आपकी लोकेशन ज़रूरी है। अनुमति मिलने तक हम हर 2 मिनट में फिर पूछेंगे।',
    promptAllow: 'लोकेशन की अनुमति दें',
    promptAsking: 'पूछ रहे हैं...',
    promptLater: '2 मिनट बाद याद दिलाएँ',
    promptHelpDenied: 'अगर कोई पॉपअप न दिखे: ब्राउज़र/ऐप Settings → Site settings → Location → Allow करें, फिर "लोकेशन की अनुमति दें" दबाएँ।',
    promptHelpOff: 'फ़ोन की GPS / Location चालू करें, फिर "लोकेशन की अनुमति दें" दबाएँ।',
    tMarked: 'हाज़िरी लग गई',
    tMarkFailed: 'हाज़िरी नहीं लग पाई',
    tSubmitError: 'हाज़िरी जमा करने में गड़बड़ी',
    tNeedBoth: 'पहले सेल्फ़ी लें और लोकेशन की अनुमति दें',
    tCamWait: 'फ़ोटो लेने से पहले कैमरा तैयार होने दें।',
    tVideoNotReady: 'कैमरा अभी तैयार नहीं है। थोड़ी देर में फिर कोशिश करें।',
    tNoDims: 'कैमरे की तस्वीर नहीं मिली। कैमरा फिर से चालू करें।',
    tCaptureFail: 'फ़ोटो नहीं ली जा सकी। फिर कोशिश करें।',
    tCamFail: 'कैमरा नहीं खुला। ',
    tCamDenied: 'कैमरे की अनुमति दें और फिर कोशिश करें।',
    tCamNotFound: 'इस डिवाइस में कैमरा नहीं मिला।',
    tCamBusy: 'कैमरा किसी दूसरे ऐप में चल रहा है।',
    tCamUnsupported: 'इस ब्राउज़र में कैमरा सपोर्ट नहीं है।',
    tLocOk: 'लोकेशन मिल गई',
  },
} as const;

const Attendance: React.FC = () => {
  const navigate = useNavigate();
  const { user, isAuthenticated, loading, hasAccess } = useAuth();

  // Redirect to login if not authenticated
  useEffect(() => {
    if (!loading && !isAuthenticated) {
      navigate('/login');
    }
  }, [loading, isAuthenticated, navigate]);

  const [lang, setLang] = useState<Lang>(() =>
    localStorage.getItem(LANG_KEY) === 'hi' ? 'hi' : 'en'
  );
  const t = TEXT[lang];
  const changeLang = (l: Lang) => {
    setLang(l);
    localStorage.setItem(LANG_KEY, l);
  };

  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [isCapturing, setIsCapturing] = useState(false);
  const [capturedImage, setCapturedImage] = useState<string | null>(null);
  const [location, setLocation] = useState<LocationData | null>(null);
  const [locState, setLocState] = useState<LocState>('checking');
  const [showLocPrompt, setShowLocPrompt] = useState(false);
  const [isRequestingLoc, setIsRequestingLoc] = useState(false);
  const [isVideoReady, setIsVideoReady] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [toast, setToast] = useState<{ message: string; type: 'success' | 'error' } | null>(null);
  const [showLeave, setShowLeave] = useState(false);
  const [now, setNow] = useState(new Date());
  const { hasMarkedToday } = useAttendanceCheck();

  const { lastPosition, startTracking, stopTracking } = useLocationTracking();
  // Background tracking auto-enables itself; no UI for it on this page
  useBackgroundLocationTracking();

  // Keep the header clock current
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 30000);
    return () => clearInterval(id);
  }, []);

  // Ask the browser for the location once. A permission prompt shows if the
  // browser still allows one; once "Block" was chosen it fails straight away.
  const requestLocation = useCallback((): Promise<boolean> => {
    return new Promise((resolve) => {
      if (!navigator.geolocation) {
        setLocState('unavailable');
        resolve(false);
        return;
      }
      setIsRequestingLoc(true);
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          setLocation({
            latitude: pos.coords.latitude,
            longitude: pos.coords.longitude,
            accuracy: pos.coords.accuracy,
            timestamp: pos.timestamp,
          });
          setLocState('ok');
          setShowLocPrompt(false);
          setIsRequestingLoc(false);
          // Permission is now granted: start continuous tracking too
          startTracking().catch(() => { /* handled by the hook */ });
          resolve(true);
        },
        (err) => {
          setLocState(err.code === err.PERMISSION_DENIED ? 'denied' : 'unavailable');
          setIsRequestingLoc(false);
          resolve(false);
        },
        { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 }
      );
    });
  }, [startTracking]);

  // Initial location check on page open
  useEffect(() => {
    requestLocation().then((ok) => {
      if (!ok) setShowLocPrompt(true);
    });

    return () => {
      stopTracking();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Stop the camera when leaving the page
  useEffect(() => {
    return () => {
      stream?.getTracks().forEach(track => track.stop());
    };
  }, [stream]);

  // Every 2 minutes, if location is still missing, ask again and show the prompt
  useEffect(() => {
    if (location || hasMarkedToday) return;
    const id = setInterval(() => {
      setShowLocPrompt(true);
      requestLocation();
    }, LOCATION_REPROMPT_MS);
    return () => clearInterval(id);
  }, [location, hasMarkedToday, requestLocation]);

  useEffect(() => {
    if (!loading && isAuthenticated && user?.requireMandatoryDocs && hasMarkedToday) {
      window.location.href = '/mandatory-docs';
    }
  }, [loading, isAuthenticated, user?.requireMandatoryDocs, hasMarkedToday]);

  // Helper function to get current date in Indian Standard Time
  const getIndianDate = () => {
    const d = new Date();
    const istOffset = 5.5 * 60 * 60 * 1000; // IST is UTC+5:30
    const istTime = new Date(d.getTime() + istOffset);
    return istTime.toISOString().split('T')[0];
  };

  // Keep location fresh from the continuous tracker
  useEffect(() => {
    if (lastPosition) {
      setLocation({
        latitude: lastPosition.coords.latitude,
        longitude: lastPosition.coords.longitude,
        accuracy: lastPosition.coords.accuracy,
        timestamp: lastPosition.timestamp
      });
      setLocState('ok');
      setShowLocPrompt(false);
    }
  }, [lastPosition]);

  const allowLocationClicked = async () => {
    const ok = await requestLocation();
    if (ok) setToast({ message: t.tLocOk, type: 'success' });
  };

  const startCamera = async () => {
    try {
      setIsCapturing(true);
      setIsVideoReady(false);

      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        throw new Error('unsupported');
      }

      const mediaStream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: 'user',
          width: { ideal: 640 },
          height: { ideal: 480 }
        },
        audio: false
      });
      setStream(mediaStream);

      if (videoRef.current) {
        videoRef.current.srcObject = mediaStream;

        const videoReadyPromise = new Promise((resolve, reject) => {
          const video = videoRef.current;
          if (!video) {
            reject(new Error('Video element not found'));
            return;
          }

          const handleLoadedMetadata = () => {
            video.removeEventListener('loadedmetadata', handleLoadedMetadata);
            video.removeEventListener('error', handleError);
            resolve(true);
          };

          const handleError = () => {
            video.removeEventListener('loadedmetadata', handleLoadedMetadata);
            video.removeEventListener('error', handleError);
            reject(new Error('Video element failed to load'));
          };

          video.addEventListener('loadedmetadata', handleLoadedMetadata);
          video.addEventListener('error', handleError);

          // Fallback so the spinner never hangs forever
          setTimeout(() => {
            video.removeEventListener('loadedmetadata', handleLoadedMetadata);
            video.removeEventListener('error', handleError);
            resolve(true);
          }, 3000);
        });

        try {
          await videoRef.current.play();
        } catch (playError) {
          console.warn('Video autoplay failed (this is normal):', playError);
        }

        await videoReadyPromise;
        setIsVideoReady(true);
      }
    } catch (error) {
      console.error('Camera initialization failed:', error);
      let errorMessage: string = t.tCamFail;

      if (error instanceof Error) {
        if (error.name === 'NotAllowedError') {
          errorMessage += t.tCamDenied;
        } else if (error.name === 'NotFoundError') {
          errorMessage += t.tCamNotFound;
        } else if (error.name === 'NotReadableError') {
          errorMessage += t.tCamBusy;
        } else if (error.message === 'unsupported') {
          errorMessage = t.tCamUnsupported;
        } else {
          errorMessage += error.message;
        }
      }

      setToast({ message: errorMessage, type: 'error' });
      setIsCapturing(false);
      setIsVideoReady(false);
    }
  };

  const stopCamera = () => {
    if (stream) {
      stream.getTracks().forEach(track => track.stop());
      setStream(null);
    }
    setIsCapturing(false);
    setIsVideoReady(false);
  };

  const capturePhoto = () => {
    if (!isVideoReady) {
      setToast({ message: t.tCamWait, type: 'error' });
      return;
    }

    if (videoRef.current && canvasRef.current) {
      const canvas = canvasRef.current;
      const video = videoRef.current;
      const context = canvas.getContext('2d');

      if (video.readyState !== video.HAVE_ENOUGH_DATA) {
        setToast({ message: t.tVideoNotReady, type: 'error' });
        return;
      }

      if (!video.videoWidth || !video.videoHeight) {
        setToast({ message: t.tNoDims, type: 'error' });
        return;
      }

      if (context) {
        canvas.width = video.videoWidth;
        canvas.height = video.videoHeight;
        context.clearRect(0, 0, canvas.width, canvas.height);
        context.drawImage(video, 0, 0);

        const imageData = canvas.toDataURL('image/jpeg', 0.8);

        if (imageData === 'data:,' || imageData.length < 100) {
          setToast({ message: t.tCaptureFail, type: 'error' });
          return;
        }

        setCapturedImage(imageData);
        stopCamera();
      }
    }
  };

  const retakePhoto = () => {
    setCapturedImage(null);
    startCamera();
  };

  const submitAttendance = async () => {
    if (!capturedImage || !location || !user) {
      setToast({ message: t.tNeedBoth, type: 'error' });
      if (!location) setShowLocPrompt(true);
      return;
    }

    setIsSubmitting(true);

    try {
      const attendanceData: AttendanceRecord = {
        id: `${user.id}_${Date.now()}`,
        userId: user.id,
        userName: user.name,
        date: getIndianDate(),
        time: new Date().toLocaleTimeString(),
        location: location,
        selfieData: capturedImage,
        status: 'present',
        // Android app wraps this same site, so ask Capacitor where we are running
        source: Capacitor.isNativePlatform() ? 'app' : 'web'
      };

      const token = localStorage.getItem('token');
      const response = await fetch(`${constants.baseURL}/api/attendance/mark`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`
        },
        body: JSON.stringify(attendanceData)
      });

      if (response.ok) {
        setToast({ message: t.tMarked, type: 'success' });
        setCapturedImage(null);

        // Dispatch event to instantly update AppLayout state across the app
        window.dispatchEvent(new Event('attendanceMarked'));

        setTimeout(() => {
          // Only auto-navigate if they haven't already clicked elsewhere in the sidebar
          if (window.location.pathname === '/attendance') {
            if (user?.requireMandatoryDocs) {
              window.location.href = '/mandatory-docs';
            } else if (hasAccess('Account Master')) {
              window.location.href = '/account-master';
            } else if (hasAccess('Dashboard')) {
              window.location.href = '/dashboard';
            } else if (hasAccess('Invoicing')) {
              window.location.href = '/invoicing';
            } else {
              window.location.reload();
            }
          }
        }, 3000);
      } else {
        const errorData = await response.json();
        console.error('Attendance marking failed:', errorData);
        setToast({ message: errorData.message || t.tMarkFailed, type: 'error' });
      }
    } catch (error) {
      console.error('Error submitting attendance:', error);
      setToast({ message: t.tSubmitError, type: 'error' });
    } finally {
      setIsSubmitting(false);
    }
  };

  const viewPastAttendance = () => {
    navigate('/attendance/history');
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center min-h-screen">
        <div className="text-center">
          <PulseLoadAnimation size="md" />
          <p className="text-gray-600 dark:text-gray-400 mt-4">{t.loading}</p>
        </div>
      </div>
    );
  }

  if (!isAuthenticated || !user) {
    return null;
  }

  const locale = lang === 'hi' ? 'hi-IN' : 'en-IN';
  const dateLabel = now.toLocaleDateString(locale, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
  const timeLabel = now.toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit' });

  // 0 = location, 1 = selfie, 2 = submit
  const activeStep = !location ? 0 : !capturedImage ? 1 : 2;
  const steps = [t.stepLocation, t.stepSelfie, t.stepSubmit];

  const locBadge = {
    ok: { label: `${t.locOk}${location ? ` · ±${Math.round(location.accuracy)} m` : ''}`, cls: 'bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400' },
    checking: { label: t.locChecking, cls: 'bg-gray-100 text-gray-600 dark:bg-gray-700 dark:text-gray-300' },
    denied: { label: t.locDenied, cls: 'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400' },
    unavailable: { label: t.locUnavailable, cls: 'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400' },
  }[location ? 'ok' : locState];

  return (
    <>
      <PageMeta
        title="Mark Attendance | Ekta Enterprises"
        description="Mark your daily attendance with selfie and location"
      />

      <div className="max-w-md mx-auto px-1 py-2 md:py-6">
        <div className="bg-white dark:bg-gray-800 rounded-2xl shadow-sm border border-gray-200 dark:border-gray-700 p-4">
          {/* Header */}
          <div className="flex items-start justify-between gap-3">
            <div>
              <h1 className="text-xl font-semibold text-gray-900 dark:text-white">{t.pageTitle}</h1>
              <p className="text-xs text-gray-500 dark:text-gray-400 mt-0.5">{dateLabel} · {timeLabel}</p>
            </div>
            <div className="flex shrink-0 rounded-full border border-gray-300 dark:border-gray-600 overflow-hidden text-xs font-medium">
              {(['en', 'hi'] as Lang[]).map(l => (
                <button
                  key={l}
                  onClick={() => changeLang(l)}
                  className={`px-3 py-1.5 transition-colors ${lang === l
                    ? 'bg-gray-900 text-white dark:bg-white dark:text-gray-900'
                    : 'text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700'}`}
                >
                  {l === 'en' ? 'EN' : 'हिं'}
                </button>
              ))}
            </div>
          </div>

          {hasMarkedToday ? (
            <>
              <div className="mt-5 rounded-xl bg-green-50 dark:bg-green-900/20 border border-green-200 dark:border-green-800 p-6 text-center">
                <svg className="w-10 h-10 mx-auto text-green-600 dark:text-green-400" fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24">
                  <circle cx="12" cy="12" r="9" />
                  <path strokeLinecap="round" strokeLinejoin="round" d="M8 12l3 3 5-6" />
                </svg>
                <h3 className="mt-2 font-semibold text-green-800 dark:text-green-300">{t.doneTitle}</h3>
                <p className="text-sm text-green-700 dark:text-green-400 mt-1">{t.doneBody}</p>
              </div>
              <div className="grid grid-cols-2 gap-2 mt-4">
                <button
                  onClick={viewPastAttendance}
                  className="py-2.5 rounded-lg border border-gray-300 dark:border-gray-600 text-sm font-medium text-gray-700 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-gray-700"
                >
                  {t.pastAttendance}
                </button>
                <button
                  onClick={() => setShowLeave(true)}
                  className="py-2.5 rounded-lg border border-gray-300 dark:border-gray-600 text-sm font-medium text-gray-700 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-gray-700"
                >
                  {t.applyLeave}
                </button>
              </div>
            </>
          ) : (
            <>
              {/* Required notice */}
              <div className="mt-4 flex items-center gap-2 rounded-lg bg-amber-50 dark:bg-amber-900/20 px-3 py-2 text-xs text-amber-800 dark:text-amber-300">
                <svg className="h-4 w-4 shrink-0" fill="currentColor" viewBox="0 0 20 20">
                  <path fillRule="evenodd" d="M8.257 3.099c.765-1.36 2.722-1.36 3.486 0l5.58 9.92c.75 1.334-.213 2.98-1.742 2.98H4.42c-1.53 0-2.493-1.646-1.743-2.98l5.58-9.92zM11 13a1 1 0 11-2 0 1 1 0 012 0zm-1-8a1 1 0 00-1 1v3a1 1 0 002 0V6a1 1 0 00-1-1z" clipRule="evenodd" />
                </svg>
                {t.required}
              </div>

              {/* Steps */}
              <div className="mt-3 grid grid-cols-3 gap-1.5">
                {steps.map((label, i) => {
                  const done = i < activeStep;
                  const current = i === activeStep;
                  return (
                    <div
                      key={label}
                      className={`text-center text-xs font-medium py-1.5 rounded-lg ${done
                        ? 'bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400'
                        : current
                          ? 'bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-300'
                          : 'bg-gray-100 text-gray-500 dark:bg-gray-700 dark:text-gray-400'}`}
                    >
                      {done ? '✓ ' : `${i + 1}. `}{label}
                    </div>
                  );
                })}
              </div>

              {/* Location row */}
              <div className="mt-3 flex items-center justify-between gap-2 rounded-xl border border-gray-200 dark:border-gray-700 px-3 py-2.5">
                <span className="flex items-center gap-1.5 text-sm text-gray-700 dark:text-gray-200">
                  <svg className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M12 21s-7-6.2-7-11a7 7 0 1114 0c0 4.8-7 11-7 11z" />
                    <circle cx="12" cy="10" r="2.5" />
                  </svg>
                  {t.location}
                </span>
                <div className="flex items-center gap-2">
                  <span className={`text-xs font-medium px-2.5 py-1 rounded-full ${locBadge.cls}`}>{locBadge.label}</span>
                  {!location && locState !== 'checking' && (
                    <button
                      onClick={() => setShowLocPrompt(true)}
                      className="text-xs font-medium text-blue-600 dark:text-blue-400 underline"
                    >
                      {t.allowShort}
                    </button>
                  )}
                </div>
              </div>

              {/* Camera */}
              <div className="mt-3">
                {!isCapturing && !capturedImage && (
                  <>
                    <div className="aspect-[4/3] rounded-xl bg-gray-100 dark:bg-gray-700 flex flex-col items-center justify-center gap-2 text-gray-500 dark:text-gray-400">
                      <svg className="w-10 h-10" fill="none" stroke="currentColor" strokeWidth={1.5} viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" d="M4 8h3l2-3h6l2 3h3v11H4z" />
                        <circle cx="12" cy="13" r="3.5" />
                      </svg>
                      <span className="text-xs">{t.cameraHint}</span>
                    </div>
                    <button
                      onClick={startCamera}
                      className="mt-3 w-full py-3 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-medium transition-colors"
                    >
                      {t.startCamera}
                    </button>
                  </>
                )}

                {isCapturing && (
                  <>
                    <div className="relative aspect-[4/3] rounded-xl overflow-hidden bg-black">
                      <video
                        ref={videoRef}
                        autoPlay
                        playsInline
                        muted
                        className="w-full h-full object-cover"
                      />
                      {!isVideoReady ? (
                        <div className="absolute inset-0 bg-black/50 flex flex-col items-center justify-center gap-2">
                          <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-white" />
                          <p className="text-white text-sm">{t.preparing}</p>
                        </div>
                      ) : (
                        <span className="absolute top-2 left-2 bg-green-600/90 text-white text-xs px-2.5 py-1 rounded-full">
                          ● {t.cameraReady}
                        </span>
                      )}
                    </div>
                    {/* Buttons sit below the preview so they never cover the face */}
                    <div className="mt-3 grid grid-cols-3 gap-2">
                      <button
                        onClick={stopCamera}
                        className="py-3 rounded-xl border border-gray-300 dark:border-gray-600 text-gray-700 dark:text-gray-200 font-medium hover:bg-gray-50 dark:hover:bg-gray-700"
                      >
                        {t.cancel}
                      </button>
                      <button
                        onClick={capturePhoto}
                        disabled={!isVideoReady}
                        className="col-span-2 py-3 rounded-xl bg-red-600 hover:bg-red-700 disabled:bg-gray-400 disabled:cursor-not-allowed text-white font-medium transition-colors"
                      >
                        📸 {isVideoReady ? t.capture : t.preparing}
                      </button>
                    </div>
                  </>
                )}

                {capturedImage && (
                  <>
                    <img
                      src={capturedImage}
                      alt="Captured selfie"
                      className="w-full aspect-[4/3] object-cover rounded-xl"
                    />
                    <div className="mt-3 grid grid-cols-3 gap-2">
                      <button
                        onClick={retakePhoto}
                        disabled={isSubmitting}
                        className="py-3 rounded-xl border border-gray-300 dark:border-gray-600 text-gray-700 dark:text-gray-200 font-medium hover:bg-gray-50 dark:hover:bg-gray-700"
                      >
                        🔄 {t.retake}
                      </button>
                      <button
                        onClick={location ? submitAttendance : () => setShowLocPrompt(true)}
                        disabled={isSubmitting}
                        className="col-span-2 py-3 rounded-xl bg-green-600 hover:bg-green-700 disabled:bg-gray-400 disabled:cursor-not-allowed text-white font-medium transition-colors"
                      >
                        {isSubmitting ? `⏳ ${t.submitting}` : location ? `✅ ${t.submit}` : t.needLocation}
                      </button>
                    </div>
                  </>
                )}

                <canvas ref={canvasRef} className="hidden" />
              </div>

              {/* Links */}
              <div className="mt-4 flex items-center justify-center gap-3 text-sm">
                <button onClick={viewPastAttendance} className="text-blue-600 dark:text-blue-400 font-medium hover:underline">
                  {t.pastAttendance}
                </button>
                <span className="text-gray-300 dark:text-gray-600">·</span>
                <button onClick={() => setShowLeave(true)} className="text-purple-600 dark:text-purple-400 font-medium hover:underline">
                  🌴 {t.applyLeave}
                </button>
              </div>
            </>
          )}
        </div>
      </div>

      {/* Location permission prompt — reappears every 2 minutes until allowed */}
      {showLocPrompt && !location && !hasMarkedToday && (
        <div className="fixed inset-0 z-[99999] bg-black/50 flex items-center justify-center p-5">
          <div className="w-full max-w-sm rounded-2xl bg-white dark:bg-gray-800 p-5 text-center shadow-xl">
            <div className="w-14 h-14 mx-auto rounded-full bg-red-100 dark:bg-red-900/30 flex items-center justify-center">
              <svg className="w-7 h-7 text-red-600 dark:text-red-400" fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" d="M12 21s-7-6.2-7-11a7 7 0 1114 0c0 4.8-7 11-7 11z" />
                <circle cx="12" cy="10" r="2.5" />
              </svg>
            </div>
            <h3 className="mt-3 text-lg font-semibold text-gray-900 dark:text-white">
              {locState === 'unavailable' ? t.promptTitleOff : t.promptTitleDenied}
            </h3>
            <p className="mt-2 text-sm text-gray-600 dark:text-gray-300 leading-relaxed">{t.promptBody}</p>
            <button
              onClick={allowLocationClicked}
              disabled={isRequestingLoc}
              className="mt-4 w-full py-3 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:bg-blue-400 text-white font-medium"
            >
              {isRequestingLoc ? t.promptAsking : t.promptAllow}
            </button>
            <button
              onClick={() => setShowLocPrompt(false)}
              className="mt-2 w-full py-2.5 rounded-xl border border-gray-300 dark:border-gray-600 text-sm text-gray-700 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-gray-700"
            >
              {t.promptLater}
            </button>
            {locState !== 'checking' && (
              <p className="mt-3 text-xs text-gray-500 dark:text-gray-400 leading-relaxed">
                {locState === 'unavailable' ? t.promptHelpOff : t.promptHelpDenied}
              </p>
            )}
          </div>
        </div>
      )}

      {showLeave && (
        <ApplyLeaveModal
          onClose={() => setShowLeave(false)}
          onToast={(message, type) => setToast({ message, type })}
        />
      )}

      {toast && (
        <Toast
          message={toast.message}
          type={toast.type}
          onClose={() => setToast(null)}
        />
      )}
    </>
  );
};

export default Attendance;
