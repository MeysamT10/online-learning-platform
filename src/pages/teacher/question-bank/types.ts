export interface CurriculumChapter {
  id: number;
  grade: 7 | 8 | 9;
  lesson: string;
  chapterOrder: number;
  title: string;
  topics: string[];
  isArchived: boolean;
}

export interface PdfJobPage {
  id: number;
  pageNumber: number;
  status: 'pending' | 'processing' | 'completed' | 'failed';
  hasDigitalText: boolean;
  usedOcr: boolean;
  extractedCount: number;
  attemptCount: number;
  errorMessage: string;
  imageUrl: string;
  updatedAt: string;
}

export interface PdfImportJob {
  id: number;
  sourceDocumentId: number;
  documentTitle: string;
  originalName: string;
  grade: 7 | 8 | 9;
  lesson: string;
  chapter: string;
  topic: string;
  docKind: string;
  status: 'queued' | 'processing' | 'completed' | 'completed_with_errors' | 'failed' | 'paused';
  totalPages: number;
  processedPages: number;
  failedPages: number;
  extractedCount: number;
  duplicateCount: number;
  progressPercent: number;
  lastError: string;
  isRunning: boolean;
  pages: PdfJobPage[];
}

export interface SourceDocumentItem {
  id: number;
  title: string;
  originalName: string;
  sizeBytes: number;
  pageCount: number;
  grade: 7 | 8 | 9;
  lesson: string;
  chapter: string;
  topic: string;
  docKind: string;
  isArchived: boolean;
  sha256Short: string;
  totalQuestions: number;
  pendingQuestions: number;
  approvedQuestions: number;
  createdAt: string;
  latestJob: PdfImportJob | null;
}

export interface BankStats {
  approved: number;
  pending: number;
  rejected: number;
  archived: number;
  flagged: number;
  sourceDocsCount: number;
  activeJobsCount: number;
}

export interface DuplicateMatchItem {
  questionId: number;
  similarity: number;
  promptHtml: string;
  chapter: string;
  approvalStatus: string;
  sourceType: string;
  reasons: string[];
}

export interface QuestionRevisionItem {
  id: number;
  action: string;
  summary: string;
  created_at: string;
  actor_name: string | null;
}

export interface QuestionMediaItem {
  url: string;
  description?: string;
  placement?: 'before' | 'after' | 'inline';
  confidence?: number;
  bbox?: { x: number; y: number; w: number; h: number } | null;
  width?: number;
  height?: number;
  suspiciousBlank?: boolean;
}

export interface QuestionChapterMeta {
  grade?: 7 | 8 | 9;
  chapter?: string;
  topic?: string;
  confidence?: number;
  source?:
    | 'auto_ai'
    | 'auto_hybrid'
    | 'auto_lexicon'
    | 'teacher_manual'
    | 'ai_plus_lexicon'
    | 'lexicon_only'
    | 'ai_only'
    | 'teacher_override'
    | 'fallback';
  needsReview?: boolean;
  reason?: string;
  secondaryChapters?: Array<{ grade: 7 | 8 | 9; chapter: string; score: number }>;
}

export const SOURCE_TYPE_LABELS: Record<string, string> = {
  manual: 'دستی (معلم)',
  pdf_extracted: 'استخراج از PDF',
  ai_generated: 'پیشنهاد هوش مصنوعی',
};

export const CHAPTER_SOURCE_LABELS: Record<string, string> = {
  auto_hybrid: 'هوش مصنوعی + تطبیق واژگان کتاب',
  auto_ai: 'تشخیص هوش مصنوعی',
  auto_lexicon: 'تطبیق واژگان و فرمول کتاب',
  teacher_manual: 'تنظیم‌شده توسط معلم',
  ai_plus_lexicon: 'هوش مصنوعی + تطبیق واژگان کتاب',
  lexicon_only: 'تطبیق واژگان و فرمول کتاب',
  ai_only: 'تشخیص هوش مصنوعی',
  teacher_override: 'انتخاب دستی هنگام آپلود',
  fallback: 'پیش‌فرض (نیازمند بررسی)',
};

export const APPROVAL_STATUS_LABELS: Record<string, string> = {
  approved: 'تأییدشده',
  pending_review: 'در انتظار تأیید',
  rejected: 'ردشده',
};

export const DOC_KIND_LABELS: Record<string, string> = {
  text: 'متنی دیجیتال',
  scanned: 'اسکن‌شده (OCR)',
  mixed: 'ترکیبی (متن + اسکن)',
  unknown: 'در حال تشخیص',
};

export const JOB_STATUS_LABELS: Record<string, string> = {
  queued: 'در صف پردازش',
  processing: 'در حال پردازش',
  completed: 'تکمیل‌شده',
  completed_with_errors: 'تکمیل با خطای برخی صفحات',
  failed: 'ناموفق',
  paused: 'متوقف‌شده',
};
