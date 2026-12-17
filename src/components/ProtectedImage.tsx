import React, { useEffect, useState } from 'react';
import { fetchAuthorizedBlobUrl } from '../utils/api';
import { getCachedQuestionImage, saveCachedQuestionImage } from '../utils/offlineDb';

interface ProtectedImageProps {
  src: string;
  alt: string;
  className?: string;
  offlineSessionId?: number;
}

export const ProtectedImage: React.FC<ProtectedImageProps> = ({
  src,
  alt,
  className = '',
  offlineSessionId,
}) => {
  const [blobUrl, setBlobUrl] = useState<string>('');
  const [error, setError] = useState(false);

  useEffect(() => {
    let active = true;
    let currentBlob = '';
    if (!src) return;

    if (src.startsWith('data:') || src.startsWith('blob:')) {
      setBlobUrl(src);
      return;
    }

    const load = async () => {
      if (offlineSessionId && src.startsWith('/api/question-images/')) {
        try {
          const cachedBlob = await getCachedQuestionImage(offlineSessionId, src);
          if (cachedBlob && active) {
            currentBlob = URL.createObjectURL(cachedBlob);
            setBlobUrl(currentBlob);
            setError(false);
            return;
          }
        } catch {
          // Fallback to network fetch
        }
      }

      try {
        const res = await fetch(src, {
          credentials: 'include',
          headers: { 'X-Requested-With': 'XMLHttpRequest' },
        });
        if (!res.ok) throw new Error('عدم دسترسی به تصویر');
        const blob = await res.blob();
        if (offlineSessionId && src.startsWith('/api/question-images/')) {
          await saveCachedQuestionImage(offlineSessionId, src, blob, blob.type || 'image/png').catch(() => {});
        }
        const url = URL.createObjectURL(blob);
        if (active) {
          currentBlob = url;
          setBlobUrl(url);
          setError(false);
        } else {
          URL.revokeObjectURL(url);
        }
      } catch {
        // Retry once via standard helper if not already handled
        try {
          const url = await fetchAuthorizedBlobUrl(src);
          if (active) {
            currentBlob = url;
            setBlobUrl(url);
            setError(false);
          } else {
            URL.revokeObjectURL(url);
          }
        } catch {
          if (active) setError(true);
        }
      }
    };

    load();

    return () => {
      active = false;
      if (currentBlob) URL.revokeObjectURL(currentBlob);
    };
  }, [src, offlineSessionId]);

  if (error) {
    return (
      <div className="flex items-center justify-center rounded-lg border border-slate-200 bg-slate-100 p-4 text-xs text-slate-500">
        تصویر در دسترس نیست
      </div>
    );
  }

  if (!blobUrl) {
    return <div className="h-32 animate-pulse rounded-lg bg-slate-100" />;
  }

  return (
    <img
      src={blobUrl}
      alt={alt}
      referrerPolicy="no-referrer"
      className={className}
    />
  );
};
