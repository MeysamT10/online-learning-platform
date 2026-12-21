import { AlertTriangle } from 'lucide-react';
import React from 'react';
import { toPersianDigits } from '../utils/persian';
import { ProtectedImage } from './ProtectedImage';

export interface QuestionFigureItem {
  url: string;
  description?: string;
  placement?: 'before' | 'after' | 'inline';
  confidence?: number;
  suspiciousBlank?: boolean;
  width?: number;
  height?: number;
  bbox?: { x: number; y: number; w: number; h: number } | null;
}

export function normalizeQuestionFigures(
  images?: QuestionFigureItem[] | null,
  fallbackImageUrl?: string | null
): QuestionFigureItem[] {
  const valid = Array.isArray(images)
    ? images.filter((img) => img && typeof img.url === 'string' && img.url.trim().length > 0)
    : [];
  if (valid.length > 0) return valid;
  if (fallbackImageUrl && fallbackImageUrl.trim()) {
    return [{ url: fallbackImageUrl.trim(), placement: 'after' }];
  }
  return [];
}

interface QuestionFiguresProps {
  images?: QuestionFigureItem[] | null;
  fallbackImageUrl?: string | null;
  placement?: 'before' | 'after' | 'all';
  offlineSessionId?: number;
  zoomable?: boolean;
  printMode?: boolean;
  showMetaBadges?: boolean;
  maxHeightClass?: string;
  className?: string;
}

export const QuestionFigures: React.FC<QuestionFiguresProps> = ({
  images,
  fallbackImageUrl,
  placement = 'all',
  offlineSessionId,
  zoomable = true,
  printMode = false,
  showMetaBadges = false,
  maxHeightClass = 'max-h-60',
  className = '',
}) => {
  const all = normalizeQuestionFigures(images, fallbackImageUrl);
  const filtered = all.filter((img) => {
    const p = img.placement || 'after';
    if (placement === 'all') return true;
    if (placement === 'before') return p === 'before';
    return p === 'after' || p === 'inline';
  });

  if (filtered.length === 0) return null;

  return (
    <div
      className={`my-2.5 flex flex-wrap items-start gap-3 ${
        printMode ? 'justify-center' : ''
      } ${className}`}
    >
      {filtered.map((fig, idx) => {
        const lowConf =
          typeof fig.confidence === 'number' && fig.confidence > 0 && fig.confidence < 75;
        const caption =
          fig.description?.trim() || `شکل ${toPersianDigits(idx + 1)} سؤال`;

        return (
          <figure
            key={`${fig.url}-${idx}`}
            className={`max-w-full ${printMode ? 'text-center' : 'space-y-1'}`}
          >
            <ProtectedImage
              src={fig.url}
              alt={caption}
              caption={caption}
              offlineSessionId={offlineSessionId}
              zoomable={printMode ? false : zoomable}
              paperSurface={!printMode}
              className={`${maxHeightClass} w-auto max-w-full object-contain ${
                printMode ? 'mx-auto border border-slate-300 bg-white' : ''
              }`}
            />

            {!printMode && (fig.description || (showMetaBadges && (lowConf || fig.suspiciousBlank))) && (
              <figcaption className="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-600">
                {fig.description && <span>{fig.description}</span>}
                {showMetaBadges && typeof fig.confidence === 'number' && (
                  <span
                    className={`rounded-md border px-1.5 py-0.5 text-[10px] font-semibold tabular-nums ${
                      lowConf
                        ? 'border-amber-300 bg-amber-50 text-amber-800'
                        : 'border-emerald-200 bg-emerald-50 text-emerald-700'
                    }`}
                  >
                    اطمینان شکل: {toPersianDigits(Math.round(fig.confidence))}٪
                  </span>
                )}
                {showMetaBadges && (fig.suspiciousBlank || lowConf) && (
                  <span className="inline-flex items-center gap-1 rounded-md border border-amber-300 bg-amber-50 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800">
                    <AlertTriangle className="h-3 w-3" />
                    {fig.suspiciousBlank ? 'مشکوک به برش خالی — بازبینی کنید' : 'نیازمند بررسی برش'}
                  </span>
                )}
              </figcaption>
            )}
          </figure>
        );
      })}
    </div>
  );
};
