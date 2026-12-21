import { ZoomIn } from 'lucide-react';
import React, { useEffect, useState } from 'react';
import { fetchAuthorizedBlobUrl } from '../utils/api';
import { getCachedQuestionImage, saveCachedQuestionImage } from '../utils/offlineDb';
import { ImageLightbox } from './ImageLightbox';

interface ProtectedImageProps {
  src: string;
  alt: string;
  className?: string;
  offlineSessionId?: number;
  zoomable?: boolean;
  caption?: string;
  /** Keeps a crisp white canvas behind math diagrams & scanned figures in dark mode */
  paperSurface?: boolean;
}

export const ProtectedImage: React.FC<ProtectedImageProps> = ({
  src,
  alt,
  className = '',
  offlineSessionId,
  zoomable = false,
  caption,
  paperSurface = false,
}) => {
  const [blobUrl, setBlobUrl] = useState<string>('');
  const [error, setError] = useState(false);
  const [lightboxOpen, setLightboxOpen] = useState(false);

  useEffect(() => {
    let active = true;
    let currentBlob = '';
    setError(false);
    if (!src) {
      setBlobUrl('');
      return;
    }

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
      <div className="flex items-center justify-center rounded-lg border border-slate-200 bg-slate-100 px-3 py-4 text-xs text-slate-500">
        تصویر در دسترس نیست
      </div>
    );
  }

  if (!blobUrl) {
    return <div className="h-28 w-44 max-w-full animate-pulse rounded-lg bg-slate-100" />;
  }

  const imgEl = (
    <img
      src={blobUrl}
      alt={alt}
      referrerPolicy="no-referrer"
      className={`${className} ${paperSurface ? 'geometry-canvas rounded-md bg-white p-1' : ''}`}
    />
  );

  if (!zoomable) {
    return imgEl;
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setLightboxOpen(true)}
        className={`group relative inline-block max-w-full cursor-zoom-in overflow-hidden rounded-lg text-right focus:outline-none focus:ring-2 focus:ring-blue-500 ${
          paperSurface ? 'geometry-canvas border border-slate-200 bg-white p-1.5 shadow-xs' : ''
        }`}
        title="برای بزرگ‌نمایی کلیک کنید"
      >
        {imgEl}
        <span className="no-print pointer-events-none absolute bottom-2 left-2 inline-flex items-center gap-1 rounded-md bg-slate-900/75 px-2 py-1 text-[10px] font-semibold text-white opacity-90 transition group-hover:opacity-100">
          <ZoomIn className="h-3 w-3" />
          بزرگ‌نمایی
        </span>
      </button>
      {lightboxOpen && (
        <ImageLightbox
          src={blobUrl}
          alt={alt}
          caption={caption}
          onClose={() => setLightboxOpen(false)}
        />
      )}
    </>
  );
};
