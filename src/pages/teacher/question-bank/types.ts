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

export const SOURCE_TYPE_LABELS: Record<string, string> = {
  manual: 'دستی (معلم)',
  pdf_extracted: 'استخراج از PDF',
  ai_generated: 'پیشنهاد هوش مصنوعی',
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
