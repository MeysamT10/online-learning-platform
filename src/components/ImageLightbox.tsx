import { Maximize2, Minimize2, RotateCcw, X, ZoomIn, ZoomOut } from 'lucide-react';
import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { toPersianDigits } from '../utils/persian';

interface ImageLightboxProps {
  src: string;
  alt: string;
  caption?: string;
  onClose: () => void;
}

export const ImageLightbox: React.FC<ImageLightboxProps> = ({
  src,
  alt,
  caption,
  onClose,
}) => {
  const [zoom, setZoom] = useState(1);
  const [fitScreen, setFitScreen] = useState(true);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      else if (e.key === '+' || e.key === '=') {
        setFitScreen(false);
        setZoom((z) => Math.min(4, +(z + 0.25).toFixed(2)));
      } else if (e.key === '-') {
        setFitScreen(false);
        setZoom((z) => Math.max(0.5, +(z - 0.25).toFixed(2)));
      } else if (e.key === '0') {
        setZoom(1);
        setFitScreen(true);
      }
    };
    window.addEventListener('keydown', onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = prevOverflow;
    };
  }, [onClose]);

  const content = (
    <div
      className="no-print fixed inset-0 z-[120] flex flex-col bg-slate-950/90 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label={alt || 'بزرگ‌نمایی تصویر'}
      onClick={onClose}
    >
      {/* Top Toolbar */}
      <div
        className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 bg-slate-900/95 px-4 py-3 text-slate-100"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="min-w-0 flex-1 truncate text-xs sm:text-sm font-semibold">
          {caption || alt || 'تصویر سؤال'}
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => {
              setFitScreen(false);
              setZoom((z) => Math.max(0.5, +(z - 0.25).toFixed(2)));
            }}
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-slate-700 bg-slate-800 text-slate-100 hover:bg-slate-700"
            title="کوچک‌نمایی"
          >
            <ZoomOut className="h-4 w-4" />
          </button>
          <span className="min-w-[52px] text-center text-xs font-bold tabular-nums text-slate-200">
            {toPersianDigits(Math.round(zoom * 100))}٪
          </span>
          <button
            type="button"
            onClick={() => {
              setFitScreen(false);
              setZoom((z) => Math.min(4, +(z + 0.25).toFixed(2)));
            }}
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-slate-700 bg-slate-800 text-slate-100 hover:bg-slate-700"
            title="بزرگ‌نمایی"
          >
            <ZoomIn className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => {
              setFitScreen((prev) => !prev);
              setZoom(1);
            }}
            className="inline-flex h-8 items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2.5 text-xs text-slate-100 hover:bg-slate-700"
            title={fitScreen ? 'اندازه واقعی' : 'تطبیق با صفحه'}
          >
            {fitScreen ? <Maximize2 className="h-3.5 w-3.5" /> : <Minimize2 className="h-3.5 w-3.5" />}
            <span className="hidden sm:inline">{fitScreen ? 'اندازه واقعی' : 'تطبیق'}</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setZoom(1);
              setFitScreen(true);
            }}
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-slate-700 bg-slate-800 text-slate-100 hover:bg-slate-700"
            title="بازنشانی"
          >
            <RotateCcw className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={onClose}
            className="mr-1 inline-flex h-8 items-center gap-1 rounded-lg bg-rose-600 px-3 text-xs font-semibold text-white hover:bg-rose-700"
            title="بستن (Esc)"
          >
            <X className="h-4 w-4" />
            <span>بستن</span>
          </button>
        </div>
      </div>

      {/* Scrollable Canvas */}
      <div
        className="flex flex-1 items-center justify-center overflow-auto p-4 sm:p-6"
        onClick={onClose}
      >
        <div
          className="rounded-xl bg-white p-3 shadow-2xl transition-transform"
          onClick={(e) => e.stopPropagation()}
        >
          <img
            src={src}
            alt={alt}
            referrerPolicy="no-referrer"
            style={
              fitScreen && zoom === 1
                ? { maxHeight: '76vh', maxWidth: '88vw', objectFit: 'contain' }
                : { transform: `scale(${zoom})`, transformOrigin: 'center center', maxWidth: 'none' }
            }
            className="block rounded-lg"
          />
        </div>
      </div>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(content, document.body) : content;
};
