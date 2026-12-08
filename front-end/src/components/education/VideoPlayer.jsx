/* eslint-disable react/prop-types */
import { useEffect, useRef, useState } from 'react';
import { educationApi } from '../../utils/education';
import { useProgressSaver } from './useProgressSaver';

const SAVE_INTERVAL_MS = 15_000;
const MAX_QUICK_ERRORS = 2;
const QUICK_ERROR_MS = 30_000;

// Mount with key={item.id}; the starting position is only read once.
function VideoPlayer({ item, onSaved, onEnded }) {
  const video = useRef(null);
  const resumeAt = useRef(item.position < item.total * 0.95 ? item.position : 0);
  const resumePlaying = useRef(false);
  const quickErrors = useRef({ count: 0, at: 0 });
  const [link, setLink] = useState(null);
  const [attempt, setAttempt] = useState(0);
  const [error, setError] = useState('');
  const save = useProgressSaver(item.id, onSaved);

  useEffect(() => {
    let cancelled = false;
    educationApi(`/items/${item.id}/open`)
      .then(({ url }) => { if (!cancelled) setLink(url); })
      .catch((openError) => { if (!cancelled) setError(openError.message); });
    return () => { cancelled = true; };
  }, [item.id, attempt]);

  useEffect(() => {
    const element = video.current;
    let hasPlayed = false;
    const saveNow = () => { if (hasPlayed) void save(Math.round(element.currentTime), element.duration); };
    const handlePlay = () => { hasPlayed = true; saveNow(); };
    const handleVisibility = () => { if (document.visibilityState === 'hidden') saveNow(); };
    const timer = setInterval(() => { if (!element.paused) saveNow(); }, SAVE_INTERVAL_MS);
    element.addEventListener('play', handlePlay);
    element.addEventListener('pause', saveNow);
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      saveNow();
      clearInterval(timer);
      element.removeEventListener('play', handlePlay);
      element.removeEventListener('pause', saveNow);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [save]);

  // Usually an expired link after a long pause: get a new one and carry on.
  const handleError = () => {
    const now = Date.now();
    const recent = now - quickErrors.current.at < QUICK_ERROR_MS;
    quickErrors.current = { count: recent ? quickErrors.current.count + 1 : 1, at: now };
    if (quickErrors.current.count > MAX_QUICK_ERRORS) {
      setError('This video cannot be played. Check your connection or try another browser.');
      return;
    }
    const element = video.current;
    if (element.currentTime > 0) {
      resumeAt.current = element.currentTime;
      resumePlaying.current = !element.paused;
    }
    setAttempt((current) => current + 1);
  };

  const handleLoaded = () => {
    if (resumeAt.current > 0) video.current.currentTime = resumeAt.current;
    if (resumePlaying.current) void video.current.play().catch(() => {});
    resumePlaying.current = false;
  };

  return (
    <div className="education-player">
      <video
        ref={video}
        src={link || undefined}
        controls
        playsInline
        preload="metadata"
        aria-label={item.title}
        onLoadedMetadata={handleLoaded}
        onError={handleError}
        onEnded={onEnded}
      />
      {error && <p className="education-player-error" role="alert">{error}</p>}
    </div>
  );
}

export default VideoPlayer;
