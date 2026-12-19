import katex from 'katex';
import React from 'react';
import { toPersianDigits } from '../utils/persian';

interface MathRendererProps {
  content: string;
  className?: string;
}

function stripWrapperHtml(input: string): string {
  return input
    .replace(/<\s*br\s*\/?\s*>/gi, '\n')
    .replace(/<\/\s*(p|div|li)\s*>/gi, '\n')
    .replace(/<\s*(p|div|li)(\s[^>]*)?>/gi, '')
    .replace(/<\/?(strong|b|em|i|span|u)(\s[^>]*)?>/gi, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export const MathRenderer: React.FC<MathRendererProps> = ({ content, className = '' }) => {
  if (!content) return null;

  const normalized = stripWrapperHtml(content);
  // Split by [[math:...]] tokens
  const parts = normalized.split(/(\[\[math:.*?\]\])/g);

  return (
    <span className={`whitespace-pre-wrap leading-relaxed ${className}`}>
      {parts.map((part, idx) => {
        if (part.startsWith('[[math:') && part.endsWith(']]')) {
          const latex = part.slice(7, -2).trim();
          try {
            const html = katex.renderToString(latex, {
              throwOnError: false,
              displayMode: false,
              strict: false,
            });
            return (
              <span
                key={idx}
                className="math-inline-wrapper rounded bg-slate-100/80 px-1.5 py-0.5 text-slate-900 print:bg-transparent print:px-0.5 print:text-black"
                dangerouslySetInnerHTML={{ __html: html }}
              />
            );
          } catch {
            return (
              <code key={idx} dir="ltr" className="rounded bg-slate-100 px-1 text-xs">
                {latex}
              </code>
            );
          }
        }
        return <React.Fragment key={idx}>{toPersianDigits(part)}</React.Fragment>;
      })}
    </span>
  );
};
