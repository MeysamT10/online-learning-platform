import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Camera,
  CheckCircle2,
  Clock,
  Cloud,
  CloudOff,
  HardDrive,
  ImagePlus,
  RefreshCw,
  Send,
  Trash2,
} from 'lucide-react';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { GeometryDiagram } from '../components/GeometryDiagram';
import { MathEditor } from '../components/MathEditor';
import { MathRenderer } from '../components/MathRenderer';
import { ProtectedImage } from '../components/ProtectedImage';
import { QuestionFigureItem, QuestionFigures } from '../components/QuestionFigures';
import { ThemeToggle } from '../components/ThemeToggle';
import { useOnlineStatus } from '../hooks/usePWAInstall';
import { apiFetch, uploadFileWithProgress } from '../utils/api';
import {
  clearExamQuestionIndex,
  clearSubmitIdempotencyKey,
  compressImageFile,
  getCachedExam,
  getCachedQuestionImage,
  getExamQuestionIndex,
  getOfflineDraftsForSession,
  getOrCreateSubmitIdempotencyKey,
  getPendingUploadsForSession,
  OfflinePendingUpload,
  removePendingUpload,
  saveCachedExam,
  saveCachedQuestionImage,
  saveExamQuestionIndex,
  saveOfflineDraft,
  savePendingUpload,
  SyncState,
} from '../utils/offlineDb';
import { QUESTION_TYPE_LABELS, toPersianDigits } from '../utils/persian';

interface StudentQuestion {
  examQuestionId: number;
  questionId: number;
  type: string;
  promptHtml: string;
  imageUrl: string;
  images?: QuestionFigureItem[];
  diagramJson: string;
  points: number;
  options?: Array<{ index: number; label: string }>;
  matchingLefts?: Array<{ index: number; text: string }>;
  matchingRights?: string[];
}

interface UploadedFileMeta {
  id: number;
  examQuestionId: number;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  clientFileId: string;
  url: string;
}

interface SessionResponse {
  session: {
    id: number;
    examId: number;
    title: string;
    grade: number;
    lesson: string;
    versionCode: string;
    isTimed: boolean;
    totalPoints: number;
    status: string;
    effectiveDeadlineAt: string | null;
    serverRemainingSeconds?: number;
    serverNow: string;
    leaveCount: number;
  };
  questions: StudentQuestion[];
  answers: Array<{
    examQuestionId: number;
    clientVersion?: number;
    answerText: string;
    answerJson: Record<string, unknown>;
    updatedAt: string;
  }>;
  files: UploadedFileMeta[];
}

export const StudentExamRoom: React.FC<{
  sessionId: number;
  onExit: () => void;
  onSubmitted: () => void;
}> = ({ sessionId, onExit, onSubmitted }) => {
  const isOnline = useOnlineStatus();

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [sessionMeta, setSessionMeta] = useState<SessionResponse['session'] | null>(null);
  const [questions, setQuestions] = useState<StudentQuestion[]>([]);
  const [currentIdx, setCurrentIdx] = useState(() => {
    const saved = Number(sessionStorage.getItem(`azmoonyar_q_idx_${sessionId}`) || 0);
    return Number.isFinite(saved) && saved >= 0 ? saved : 0;
  });
  const [idxHydrated, setIdxHydrated] = useState(false);

  // Answers state keyed by examQuestionId
  const [answersMap, setAnswersMap] = useState<
    Record<number, { answerText: string; answerJson: Record<string, unknown> }>
  >({});
  const [syncStates, setSyncStates] = useState<Record<number, SyncState>>({});
  const [uploadedFiles, setUploadedFiles] = useState<UploadedFileMeta[]>([]);
  const [pendingUploads, setPendingUploads] = useState<OfflinePendingUpload[]>([]);
  const [uploadProgress, setUploadProgress] = useState<Record<string, number>>({});

  const [remainingSeconds, setRemainingSeconds] = useState<number | null>(null);
  const [leaveWarning, setLeaveWarning] = useState(false);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [exitConfirmOpen, setExitConfirmOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const syncTimerRef = useRef<Record<number, ReturnType<typeof setTimeout>>>({});
  const versionsRef = useRef<Record<number, number>>({});
  const timerAnchorRef = useRef<{ remainingSeconds: number; perfMs: number } | null>(null);
  const uploadingIdsRef = useRef<Set<string>>(new Set());
  const uploadedClientIdsRef = useRef<Set<string>>(new Set());
  const submittingRef = useRef(false);

  useEffect(() => {
    uploadedClientIdsRef.current = new Set(uploadedFiles.map((f) => f.clientFileId));
  }, [uploadedFiles]);

  // Initial load with offline IndexedDB fallback
  useEffect(() => {
    let active = true;
    const init = async () => {
      try {
        const persistedIdx = await getExamQuestionIndex(sessionId).catch(() => null);
        let data: SessionResponse;
        let loadedFromNetwork = false;
        try {
          data = await apiFetch<SessionResponse>(`/api/student/sessions/${sessionId}`);
          loadedFromNetwork = true;
          await saveCachedExam(sessionId, data);
        } catch (netErr) {
          const cached = await getCachedExam(sessionId);
          if (!cached) throw netErr;
          data = cached.payload as SessionResponse;
        }

        if (!active) return;

        if (data.session.status === 'submitted') {
          onSubmitted();
          return;
        }

        const initialRemaining =
          typeof data.session.serverRemainingSeconds === 'number'
            ? data.session.serverRemainingSeconds
            : data.session.effectiveDeadlineAt
            ? Math.max(
                0,
                Math.floor(
                  (new Date(data.session.effectiveDeadlineAt).getTime() -
                    new Date(data.session.serverNow).getTime()) /
                    1000
                )
              )
            : null;
        if (initialRemaining !== null) {
          timerAnchorRef.current = {
            remainingSeconds: initialRemaining,
            perfMs: performance.now(),
          };
          setRemainingSeconds(initialRemaining);
        }

        setSessionMeta(data.session);
        setQuestions(data.questions);

        const maxQIdx = Math.max(0, data.questions.length - 1);
        setCurrentIdx((prev) => {
          const chosen = persistedIdx !== null ? persistedIdx : prev;
          return data.questions.length > 0 ? Math.min(chosen, maxQIdx) : 0;
        });
        setIdxHydrated(true);

        const initialFiles = data.files || [];
        setUploadedFiles(initialFiles);
        uploadedClientIdsRef.current = new Set(initialFiles.map((f) => f.clientFileId));

        // Pre-cache authenticated question images (primary + all figures) for active exam offline use
        if (loadedFromNetwork && navigator.onLine) {
          for (const q of data.questions) {
            const urls = new Set<string>();
            if (q.imageUrl && q.imageUrl.startsWith('/api/question-images/')) urls.add(q.imageUrl);
            if (Array.isArray(q.images)) {
              for (const img of q.images) {
                if (img?.url && img.url.startsWith('/api/question-images/')) urls.add(img.url);
              }
            }
            for (const url of urls) {
              getCachedQuestionImage(sessionId, url)
                .then(async (existing) => {
                  if (existing) return;
                  const res = await fetch(url, {
                    credentials: 'include',
                    headers: { 'X-Requested-With': 'XMLHttpRequest' },
                  });
                  if (res.ok) {
                    const blob = await res.blob();
                    await saveCachedQuestionImage(sessionId, url, blob, blob.type || 'image/png');
                  }
                })
                .catch(() => {});
            }
          }
        }

        const initialAns: Record<number, { answerText: string; answerJson: Record<string, unknown> }> = {};
        const initialSync: Record<number, SyncState> = {};
        const initVersions: Record<number, number> = {};

        for (const a of data.answers) {
          initialAns[a.examQuestionId] = {
            answerText: a.answerText || '',
            answerJson: a.answerJson || {},
          };
          initialSync[a.examQuestionId] = 'synced';
          initVersions[a.examQuestionId] = Number(a.clientVersion || 0);
        }

        // Merge any newer local drafts from IndexedDB
        const localDrafts = await getOfflineDraftsForSession(sessionId);
        for (const d of localDrafts) {
          const srvVer = initVersions[d.examQuestionId] || 0;
          const draftVer = Number(d.clientVersion || 0);
          initVersions[d.examQuestionId] = Math.max(srvVer, draftVer);
          if (d.syncState !== 'synced' && (draftVer === 0 || draftVer >= srvVer)) {
            initialAns[d.examQuestionId] = {
              answerText: d.answerText,
              answerJson: d.answerJson,
            };
            initialSync[d.examQuestionId] = d.syncState;
          }
        }
        versionsRef.current = initVersions;

        // Normalize any stale 'uploading' items left after browser/PWA close back to 'pending'
        const rawLocalUploads = await getPendingUploadsForSession(sessionId);
        const normalizedUploads: OfflinePendingUpload[] = [];
        for (const up of rawLocalUploads) {
          if (uploadedClientIdsRef.current.has(up.clientFileId)) {
            await removePendingUpload(up.clientFileId).catch(() => {});
            continue;
          }
          if (up.status === 'uploading') {
            const resetItem: OfflinePendingUpload = { ...up, status: 'pending' };
            await savePendingUpload(resetItem).catch(() => {});
            normalizedUploads.push(resetItem);
          } else {
            normalizedUploads.push(up);
          }
        }
        setPendingUploads(normalizedUploads);
        setAnswersMap(initialAns);
        setSyncStates(initialSync);
      } catch (err) {
        if (active) {
          setError(err instanceof Error ? err.message : 'خطا در بارگذاری برگه آزمون');
        }
      } finally {
        if (active) setLoading(false);
      }
    };

    init();
    return () => {
      active = false;
    };
  }, [sessionId, onSubmitted]);

  useEffect(() => {
    if (!idxHydrated) return;
    sessionStorage.setItem(`azmoonyar_q_idx_${sessionId}`, String(currentIdx));
    saveExamQuestionIndex(sessionId, currentIdx).catch(() => {});
  }, [sessionId, currentIdx, idxHydrated]);

  // Monotonic Countdown anchored to serverRemainingSeconds & performance.now()
  useEffect(() => {
    if (!sessionMeta?.effectiveDeadlineAt && !timerAnchorRef.current) return;

    const tick = () => {
      if (!timerAnchorRef.current) return;
      const elapsedSec = Math.max(
        0,
        Math.floor((performance.now() - timerAnchorRef.current.perfMs) / 1000)
      );
      setRemainingSeconds(Math.max(0, timerAnchorRef.current.remainingSeconds - elapsedSec));
    };

    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [sessionMeta?.effectiveDeadlineAt]);

  useEffect(() => {
    if (!isOnline || !sessionMeta) return;
    const hb = setInterval(async () => {
      try {
        const res = await apiFetch<{
          status: string;
          expired: boolean;
          effectiveDeadlineAt: string | null;
          serverRemainingSeconds?: number;
          serverNow: string;
        }>(`/api/student/sessions/${sessionId}/heartbeat`, { method: 'POST' });
        if (typeof res.serverRemainingSeconds === 'number') {
          timerAnchorRef.current = {
            remainingSeconds: res.serverRemainingSeconds,
            perfMs: performance.now(),
          };
          setRemainingSeconds(res.serverRemainingSeconds);
        }
        if (res.effectiveDeadlineAt) {
          setSessionMeta((prev) =>
            prev
              ? {
                  ...prev,
                  effectiveDeadlineAt: res.effectiveDeadlineAt,
                  serverRemainingSeconds: res.serverRemainingSeconds,
                }
              : prev
          );
        }
        if (res.status === 'submitted' || res.expired) {
          onSubmitted();
        }
      } catch {
        // Ignore offline heartbeat miss
      }
    }, 15000);
    return () => clearInterval(hb);
  }, [isOnline, sessionId, sessionMeta, onSubmitted]);

  // Page leave / return logging (transparent, non-invasive)
  useEffect(() => {
    const handleVis = () => {
      if (document.hidden) {
        setLeaveWarning(true);
        if (navigator.onLine) {
          apiFetch(`/api/student/sessions/${sessionId}/event`, {
            method: 'POST',
            body: JSON.stringify({ eventType: 'page_leave' }),
          }).catch(() => {});
        }
      } else {
        if (navigator.onLine) {
          apiFetch(`/api/student/sessions/${sessionId}/event`, {
            method: 'POST',
            body: JSON.stringify({ eventType: 'page_return' }),
          }).catch(() => {});
        }
      }
    };

    document.addEventListener('visibilitychange', handleVis);
    return () => document.removeEventListener('visibilitychange', handleVis);
  }, [sessionId]);

  useEffect(() => {
    const hasUnsynced =
      pendingUploads.length > 0 ||
      Object.values(syncStates).some((s) => s === 'device_only' || s === 'pending_sync');
    if (!hasUnsynced) return;

    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [pendingUploads.length, syncStates]);

  // Sync queued answers & uploads when online
  const syncAnswerToServer = useCallback(
    async (
      examQuestionId: number,
      payload: { answerText: string; answerJson: Record<string, unknown> },
      mutationId: string,
      clientVersion: number
    ) => {
      if (!navigator.onLine) {
        setSyncStates((p) => ({ ...p, [examQuestionId]: 'device_only' }));
        return;
      }

      setSyncStates((p) => ({ ...p, [examQuestionId]: 'pending_sync' }));
      try {
        await apiFetch(`/api/student/sessions/${sessionId}/answers`, {
          method: 'PUT',
          body: JSON.stringify({
            items: [
              {
                examQuestionId,
                answerText: payload.answerText,
                answerJson: payload.answerJson,
                clientMutationId: mutationId,
                clientVersion,
              },
            ],
          }),
        });

        // Do not overwrite newer local draft state if user edited while this request was in flight
        if ((versionsRef.current[examQuestionId] || 0) <= clientVersion) {
          await saveOfflineDraft({
            key: `${sessionId}:${examQuestionId}`,
            sessionId,
            examQuestionId,
            answerText: payload.answerText,
            answerJson: payload.answerJson,
            clientMutationId: mutationId,
            clientVersion,
            syncState: 'synced',
            updatedAt: new Date().toISOString(),
          });
          setSyncStates((p) => ({ ...p, [examQuestionId]: 'synced' }));
        }
      } catch {
        if ((versionsRef.current[examQuestionId] || 0) <= clientVersion) {
          setSyncStates((p) => ({ ...p, [examQuestionId]: 'device_only' }));
        }
      }
    },
    [sessionId]
  );

  const uploadQueuedItem = useCallback(
    async (item: OfflinePendingUpload): Promise<boolean> => {
      // Prevent duplicate concurrent or already-completed uploads
      if (uploadedClientIdsRef.current.has(item.clientFileId)) {
        await removePendingUpload(item.clientFileId).catch(() => {});
        setPendingUploads((prev) => prev.filter((p) => p.clientFileId !== item.clientFileId));
        return true;
      }
      if (uploadingIdsRef.current.has(item.clientFileId)) {
        return false;
      }
      if (!navigator.onLine) {
        const queued: OfflinePendingUpload = { ...item, status: 'pending', errorMessage: '' };
        await savePendingUpload(queued).catch(() => {});
        setPendingUploads((prev) =>
          prev.map((p) => (p.clientFileId === item.clientFileId ? queued : p))
        );
        return false;
      }

      uploadingIdsRef.current.add(item.clientFileId);
      setPendingUploads((prev) =>
        prev.map((p) =>
          p.clientFileId === item.clientFileId ? { ...p, status: 'uploading', errorMessage: '' } : p
        )
      );

      const fd = new FormData();
      fd.append('file', item.blob, item.fileName);
      fd.append('examQuestionId', String(item.examQuestionId));
      fd.append('clientFileId', item.clientFileId);

      try {
        const res = await uploadFileWithProgress<{ file: UploadedFileMeta }>(
          `/api/student/sessions/${sessionId}/upload-file`,
          fd,
          (pct) => setUploadProgress((p) => ({ ...p, [item.clientFileId]: pct }))
        );
        uploadedClientIdsRef.current.add(res.file.clientFileId);
        await removePendingUpload(item.clientFileId);
        setPendingUploads((prev) => prev.filter((p) => p.clientFileId !== item.clientFileId));
        setUploadedFiles((prev) => {
          if (prev.some((f) => f.clientFileId === res.file.clientFileId)) return prev;
          return [...prev, res.file];
        });
        return true;
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'خطا در ارسال تصویر';
        const errored: OfflinePendingUpload = {
          ...item,
          status: 'error',
          errorMessage: msg,
          retryCount: (item.retryCount || 0) + 1,
        };
        await savePendingUpload(errored).catch(() => {});
        setPendingUploads((prev) =>
          prev.map((p) => (p.clientFileId === item.clientFileId ? errored : p))
        );
        return false;
      } finally {
        uploadingIdsRef.current.delete(item.clientFileId);
      }
    },
    [sessionId]
  );

  const retryAllPendingUploads = useCallback(async () => {
    if (!navigator.onLine) return;
    const uploads = await getPendingUploadsForSession(sessionId);
    for (const up of uploads) {
      if (!uploadingIdsRef.current.has(up.clientFileId)) {
        await uploadQueuedItem(up);
      }
    }
  }, [sessionId, uploadQueuedItem]);

  // Auto-flush offline drafts & uploads when connectivity returns
  useEffect(() => {
    if (!isOnline) return;

    const flush = async () => {
      const drafts = await getOfflineDraftsForSession(sessionId);
      const dirty = drafts.filter((d) => d.syncState !== 'synced');
      if (dirty.length > 0) {
        try {
          await apiFetch(`/api/student/sessions/${sessionId}/answers`, {
            method: 'PUT',
            body: JSON.stringify({
              items: dirty.map((d) => ({
                examQuestionId: d.examQuestionId,
                answerText: d.answerText,
                answerJson: d.answerJson,
                clientMutationId: d.clientMutationId,
                clientVersion: d.clientVersion ?? 0,
              })),
            }),
          });
          for (const d of dirty) {
            if ((versionsRef.current[d.examQuestionId] || 0) <= (d.clientVersion || 0)) {
              await saveOfflineDraft({ ...d, syncState: 'synced' });
              setSyncStates((p) => ({ ...p, [d.examQuestionId]: 'synced' }));
            }
          }
        } catch {
          // Will retry on next online event
        }
      }

      await retryAllPendingUploads();
    };

    flush();
  }, [isOnline, sessionId, retryAllPendingUploads]);

  const updateAnswer = async (
    examQuestionId: number,
    nextVal: { answerText: string; answerJson: Record<string, unknown> }
  ) => {
    setAnswersMap((prev) => ({ ...prev, [examQuestionId]: nextVal }));
    setSyncStates((prev) => ({ ...prev, [examQuestionId]: 'device_only' }));

    const nextVersion = (versionsRef.current[examQuestionId] || 0) + 1;
    versionsRef.current[examQuestionId] = nextVersion;

    const mutationId = `${Date.now()}_${nextVersion}_${Math.random().toString(36).slice(2, 8)}`;
    await saveOfflineDraft({
      key: `${sessionId}:${examQuestionId}`,
      sessionId,
      examQuestionId,
      answerText: nextVal.answerText,
      answerJson: nextVal.answerJson,
      clientMutationId: mutationId,
      clientVersion: nextVersion,
      syncState: 'pending_sync',
      updatedAt: new Date().toISOString(),
    });

    if (syncTimerRef.current[examQuestionId]) {
      clearTimeout(syncTimerRef.current[examQuestionId]);
    }
    syncTimerRef.current[examQuestionId] = setTimeout(() => {
      syncAnswerToServer(examQuestionId, nextVal, mutationId, nextVersion);
    }, 650);
  };

  const handlePhotoFiles = async (examQuestionId: number, fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    setError('');
    for (const file of Array.from(fileList)) {
      try {
        const { blob, previewDataUrl } = await compressImageFile(file);
        const clientFileId = `img_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
        const rawBaseName = (file.name || 'handwritten').replace(/\.[^/.]+$/, '').trim();
        const normalizedFileName = `${rawBaseName || 'handwritten'}.jpg`;
        const pendingItem: OfflinePendingUpload = {
          clientFileId,
          sessionId,
          examQuestionId,
          fileName: normalizedFileName,
          mimeType: 'image/jpeg',
          blob,
          previewDataUrl,
          status: 'pending',
          createdAt: new Date().toISOString(),
        };
        await savePendingUpload(pendingItem);
        setPendingUploads((prev) => [...prev, pendingItem]);
        if (navigator.onLine) {
          uploadQueuedItem(pendingItem);
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : 'خطا در آماده‌سازی تصویر');
      }
    }
  };

  const deleteUploadedFile = async (fileId: number) => {
    try {
      await apiFetch(`/api/student/sessions/${sessionId}/files/${fileId}`, { method: 'DELETE' });
      setUploadedFiles((prev) => prev.filter((f) => f.id !== fileId));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در حذف تصویر');
    }
  };

  const deletePendingFile = async (clientFileId: string) => {
    await removePendingUpload(clientFileId);
    setPendingUploads((prev) => prev.filter((p) => p.clientFileId !== clientFileId));
  };

  const isQuestionAnswered = (q: StudentQuestion): boolean => {
    const a = answersMap[q.examQuestionId];
    const hasFiles =
      uploadedFiles.some((f) => f.examQuestionId === q.examQuestionId) ||
      pendingUploads.some((p) => p.examQuestionId === q.examQuestionId);
    if (hasFiles) return true;
    if (!a) return false;
    if (a.answerText.trim()) return true;
    if (typeof a.answerJson.selectedIndex === 'number') return true;
    if (a.answerJson.selectedBoolean) return true;
    if (a.answerJson.matching && Object.keys(a.answerJson.matching as object).length > 0) return true;
    return false;
  };

  const handleFinalSubmit = async () => {
    if (submittingRef.current) return;
    if (!navigator.onLine) {
      setError('اینترنت دستگاه قطع است و امکان تحویل نهایی وجود ندارد.');
      return;
    }
    submittingRef.current = true;
    setSubmitting(true);
    setError('');
    try {
      // Strictly block submission until all pending image uploads finish
      const prePending = await getPendingUploadsForSession(sessionId);
      if (prePending.length > 0) {
        if (uploadingIdsRef.current.size > 0) {
          setError('لطفاً تا پایان ارسال تصاویر در حال آپلود صبر کنید.');
          return;
        }
        await retryAllPendingUploads();
        const remainingAfterRetry = await getPendingUploadsForSession(sessionId);
        if (remainingAfterRetry.length > 0) {
          setError(
            `تحویل نهایی تا تکمیل ارسال تمام تصاویر معلق (${toPersianDigits(remainingAfterRetry.length)} تصویر) مجاز نیست. لطفاً مجدداً تلاش کنید.`
          );
          return;
        }
      }

      // Cancel pending debounce timers before synchronous flush & final submit
      for (const eqId of Object.keys(syncTimerRef.current)) {
        clearTimeout(syncTimerRef.current[Number(eqId)]);
        delete syncTimerRef.current[Number(eqId)];
      }

      // Flush any unsynced drafts before submitting
      const drafts = await getOfflineDraftsForSession(sessionId);
      const dirty = drafts.filter((d) => d.syncState !== 'synced');
      if (dirty.length > 0) {
        await apiFetch(`/api/student/sessions/${sessionId}/answers`, {
          method: 'PUT',
          body: JSON.stringify({
            items: dirty.map((d) => ({
              examQuestionId: d.examQuestionId,
              answerText: d.answerText,
              answerJson: d.answerJson,
              clientMutationId: d.clientMutationId,
              clientVersion: d.clientVersion ?? 0,
            })),
          }),
        });
      }

      const idempotencyKey = await getOrCreateSubmitIdempotencyKey(sessionId);
      await apiFetch(`/api/student/sessions/${sessionId}/submit`, {
        method: 'POST',
        body: JSON.stringify({ idempotencyKey }),
      });
      await clearSubmitIdempotencyKey(sessionId).catch(() => {});
      sessionStorage.removeItem(`azmoonyar_q_idx_${sessionId}`);
      await clearExamQuestionIndex(sessionId).catch(() => {});
      onSubmitted();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در تحویل نهایی آزمون');
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  const formatTimer = (secs: number) => {
    const m = Math.floor(secs / 60);
    const s = secs % 60;
    return toPersianDigits(`${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`);
  };

  if (loading) {
    return <div className="p-8 text-center text-sm text-slate-600">در حال آماده‌سازی برگه آزمون...</div>;
  }

  const currentQ = questions[currentIdx];
  const currentAns = currentQ
    ? answersMap[currentQ.examQuestionId] || { answerText: '', answerJson: {} }
    : { answerText: '', answerJson: {} };
  const currentSync = currentQ ? syncStates[currentQ.examQuestionId] || 'synced' : 'synced';
  const qFiles = currentQ ? uploadedFiles.filter((f) => f.examQuestionId === currentQ.examQuestionId) : [];
  const qPending = currentQ ? pendingUploads.filter((p) => p.examQuestionId === currentQ.examQuestionId) : [];

  return (
    <div className="min-h-screen bg-slate-50 pb-24">
      {/* Compact Sticky Exam Top Bar (< 15% mobile height) */}
      <header className="sticky top-0 z-30 border-b border-slate-200 bg-white/95 backdrop-blur-md">
        <div className="mx-auto flex max-w-3xl items-center justify-between gap-3 px-4 py-2.5">
          <div className="min-w-0">
            <h1 className="text-sm font-bold text-slate-900 truncate">{sessionMeta?.title}</h1>
            <div className="text-[11px] text-slate-500 tabular-nums">
              سؤال {toPersianDigits(currentIdx + 1)} از {toPersianDigits(questions.length)} · نسخه {sessionMeta?.versionCode}
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <ThemeToggle compact />
            {remainingSeconds !== null && (
              <div
                className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-bold tabular-nums ${
                  remainingSeconds <= 180
                    ? 'bg-rose-50 text-rose-700 border border-rose-200'
                    : 'bg-blue-50 text-blue-800 border border-blue-200'
                }`}
              >
                <Clock className="h-3.5 w-3.5" />
                <span>{formatTimer(remainingSeconds)}</span>
              </div>
            )}
            <button
              type="button"
              onClick={() => setExitConfirmOpen(true)}
              className="h-9 rounded-lg border border-slate-200 px-2.5 text-xs text-slate-600 hover:bg-slate-100"
            >
              بازگشت
            </button>
          </div>
        </div>
      </header>

      <div className="mx-auto max-w-3xl px-4 py-4 space-y-4">
        {leaveWarning && (
          <div className="flex items-center justify-between rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900">
            <div className="flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 shrink-0 text-amber-700" />
              <span>خروج از صفحه آزمون ثبت شد. لطفاً تا پایان آزمون در این صفحه بمانید.</span>
            </div>
            <button type="button" onClick={() => setLeaveWarning(false)} className="font-semibold underline">
              متوجه شدم
            </button>
          </div>
        )}

        {error && (
          <div className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-800">
            {error}
          </div>
        )}

        {/* Question Stepper Pills */}
        <div className="flex flex-wrap items-center gap-1.5 rounded-xl border border-slate-200 bg-white p-2.5">
          {questions.map((q, idx) => {
            const answered = isQuestionAnswered(q);
            const active = idx === currentIdx;
            return (
              <button
                key={q.examQuestionId}
                type="button"
                onClick={() => setCurrentIdx(idx)}
                className={`h-9 min-w-[36px] rounded-lg px-2 text-xs font-bold tabular-nums transition ${
                  active
                    ? 'bg-blue-700 text-white'
                    : answered
                    ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                    : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                }`}
              >
                {toPersianDigits(idx + 1)}
              </button>
            );
          })}
        </div>

        {/* Active Question Card */}
        {currentQ && (
          <div className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-6 space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
              <span className="text-xs font-semibold text-slate-500">
                {QUESTION_TYPE_LABELS[currentQ.type]} · بارم: {toPersianDigits(currentQ.points)} نمره
              </span>

              {/* Clear Sync State Indicator */}
              <div className="flex items-center gap-1.5 text-xs font-medium">
                {currentSync === 'synced' && (
                  <span className="inline-flex items-center gap-1 text-emerald-700">
                    <Cloud className="h-3.5 w-3.5" />
                    ذخیره در سرور
                  </span>
                )}
                {currentSync === 'pending_sync' && (
                  <span className="inline-flex items-center gap-1 text-blue-700">
                    <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                    در انتظار ارسال...
                  </span>
                )}
                {currentSync === 'device_only' && (
                  <span className="inline-flex items-center gap-1 text-amber-700">
                    <HardDrive className="h-3.5 w-3.5" />
                    ذخیره روی دستگاه
                  </span>
                )}
              </div>
            </div>

            <QuestionFigures
              images={currentQ.images}
              fallbackImageUrl={currentQ.imageUrl}
              placement="before"
              offlineSessionId={sessionId}
              zoomable
              maxHeightClass="max-h-64"
            />

            <div className="text-base leading-8 text-slate-900">
              <MathRenderer content={currentQ.promptHtml} />
            </div>

            <QuestionFigures
              images={currentQ.images}
              fallbackImageUrl={currentQ.imageUrl}
              placement="after"
              offlineSessionId={sessionId}
              zoomable
              maxHeightClass="max-h-64"
            />

            <GeometryDiagram diagramJson={currentQ.diagramJson} />

            {/* Answer Controls per Question Type */}
            {currentQ.type === 'mcq' && currentQ.options && (
              <div className="space-y-2.5">
                {currentQ.options.map((opt) => {
                  const selected = currentAns.answerJson.selectedIndex === opt.index;
                  return (
                    <button
                      key={opt.index}
                      type="button"
                      onClick={() =>
                        updateAnswer(currentQ.examQuestionId, {
                          ...currentAns,
                          answerJson: { ...currentAns.answerJson, selectedIndex: opt.index },
                        })
                      }
                      className={`flex min-h-[48px] w-full items-center gap-3 rounded-xl border p-3.5 text-right text-sm transition ${
                        selected
                          ? 'border-blue-700 bg-blue-50 font-semibold text-blue-950'
                          : 'border-slate-200 bg-white text-slate-800 hover:bg-slate-50'
                      }`}
                    >
                      <span
                        className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full border text-xs ${
                          selected ? 'border-blue-700 bg-blue-700 text-white' : 'border-slate-300'
                        }`}
                      >
                        {toPersianDigits(opt.index + 1)}
                      </span>
                      <MathRenderer content={opt.label} />
                    </button>
                  );
                })}
              </div>
            )}

            {currentQ.type === 'true_false' && (
              <div className="grid grid-cols-2 gap-3">
                {[
                  { val: 'true', label: 'درست' },
                  { val: 'false', label: 'نادرست' },
                ].map((opt) => {
                  const selected = currentAns.answerJson.selectedBoolean === opt.val;
                  return (
                    <button
                      key={opt.val}
                      type="button"
                      onClick={() =>
                        updateAnswer(currentQ.examQuestionId, {
                          ...currentAns,
                          answerJson: { ...currentAns.answerJson, selectedBoolean: opt.val },
                        })
                      }
                      className={`min-h-[48px] rounded-xl border text-sm font-semibold transition ${
                        selected
                          ? 'border-blue-700 bg-blue-50 text-blue-900'
                          : 'border-slate-200 bg-white text-slate-800 hover:bg-slate-50'
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            )}

            {currentQ.type === 'matching' && currentQ.matchingLefts && currentQ.matchingRights && (
              <div className="space-y-3">
                {currentQ.matchingLefts.map((left) => {
                  const mapping = (currentAns.answerJson.matching as Record<string, string>) || {};
                  const val = mapping[String(left.index)] || '';
                  return (
                    <div
                      key={left.index}
                      className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50 p-3"
                    >
                      <span className="text-sm font-semibold text-slate-900">
                        <MathRenderer content={left.text} />
                      </span>
                      <select
                        value={val}
                        onChange={(e) =>
                          updateAnswer(currentQ.examQuestionId, {
                            ...currentAns,
                            answerJson: {
                              ...currentAns.answerJson,
                              matching: { ...mapping, [String(left.index)]: e.target.value },
                            },
                          })
                        }
                        className="h-11 min-w-[180px] rounded-xl border border-slate-300 bg-white px-3 text-xs"
                      >
                        <option value="">انتخاب گزینه متناظر...</option>
                        {currentQ.matchingRights!.map((r, ri) => (
                          <option key={ri} value={r}>
                            {r}
                          </option>
                        ))}
                      </select>
                    </div>
                  );
                })}
              </div>
            )}

            {(currentQ.type === 'fill_blank' ||
              currentQ.type === 'descriptive' ||
              currentQ.type === 'calculation' ||
              currentQ.type === 'diagram') && (
              <div className="space-y-4">
                <div>
                  <label className="mb-1.5 block text-xs font-semibold text-slate-700">
                    پاسخ متنی / فرمول ریاضی (اختیاری در صورت ارسال عکس دست‌نوشته):
                  </label>
                  <MathEditor
                    compact
                    rows={currentQ.type === 'fill_blank' ? 2 : 4}
                    value={currentAns.answerText}
                    onChange={(text) =>
                      updateAnswer(currentQ.examQuestionId, {
                        ...currentAns,
                        answerText: text,
                      })
                    }
                    placeholder="پاسخ خود را تایپ کنید یا از دکمه‌های بالا کسر و توان بسازید..."
                  />
                </div>

                {/* Handwritten Photo Upload */}
                <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-slate-800">
                      ارسال عکس دست‌نوشته راه‌حل (فشرده‌سازی خودکار)
                    </span>
                    <div className="flex flex-wrap items-center gap-2">
                      <label className="inline-flex min-h-[42px] cursor-pointer items-center gap-1.5 rounded-xl bg-blue-700 px-3.5 text-xs font-semibold text-white hover:bg-blue-800">
                        <Camera className="h-4 w-4" />
                        <span>عکس با دوربین</span>
                        <input
                          type="file"
                          accept="image/*"
                          capture="environment"
                          className="hidden"
                          onChange={(e) => handlePhotoFiles(currentQ.examQuestionId, e.target.files)}
                        />
                      </label>
                      <label className="inline-flex min-h-[42px] cursor-pointer items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3.5 text-xs font-semibold text-slate-800 hover:bg-slate-100">
                        <ImagePlus className="h-4 w-4" />
                        <span>انتخاب از گالری</span>
                        <input
                          type="file"
                          accept="image/*"
                          multiple
                          className="hidden"
                          onChange={(e) => handlePhotoFiles(currentQ.examQuestionId, e.target.files)}
                        />
                      </label>
                    </div>
                  </div>

                  {/* Pending/Failed Offline Queue */}
                  {qPending.length > 0 && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      {qPending.map((item) => (
                        <div
                          key={item.clientFileId}
                          className="flex items-center gap-3 rounded-xl border border-amber-200 bg-white p-2.5"
                        >
                          <img
                            src={item.previewDataUrl}
                            alt="پیش‌نمایش"
                            className="h-14 w-14 rounded-lg object-cover border"
                          />
                          <div className="flex-1 min-w-0 text-xs">
                            <p className="truncate font-medium">{item.fileName}</p>
                            {item.status === 'uploading' && (
                              <div className="mt-1">
                                <div className="h-1.5 w-full rounded-full bg-slate-200">
                                  <div
                                    className="h-full rounded-full bg-blue-700"
                                    style={{ width: `${uploadProgress[item.clientFileId] || 15}%` }}
                                  />
                                </div>
                                <span className="text-[11px] text-blue-700 tabular-nums">
                                  {toPersianDigits(uploadProgress[item.clientFileId] || 0)}٪ در حال ارسال
                                </span>
                              </div>
                            )}
                            {item.status === 'pending' && (
                              <span className="inline-flex items-center gap-1 text-[11px] text-amber-700">
                                <CloudOff className="h-3 w-3" />
                                در صف ارسال پس از اتصال
                              </span>
                            )}
                            {item.status === 'error' && (
                              <div className="space-y-1">
                                <span className="text-[11px] text-rose-700 block">
                                  {item.errorMessage}
                                </span>
                                <button
                                  type="button"
                                  onClick={() => uploadQueuedItem(item)}
                                  className="text-[11px] font-semibold text-blue-700 underline"
                                >
                                  تلاش مجدد
                                </button>
                              </div>
                            )}
                          </div>
                          <button
                            type="button"
                            onClick={() => deletePendingFile(item.clientFileId)}
                            className="p-1.5 text-rose-600 hover:bg-rose-50 rounded-lg"
                            title="حذف"
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}

                  {/* Uploaded Files */}
                  {qFiles.length > 0 && (
                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                      {qFiles.map((f) => (
                        <div key={f.id} className="relative rounded-xl border border-slate-200 bg-white p-1.5">
                          <ProtectedImage
                            src={f.url}
                            alt={f.fileName}
                            className="h-28 w-full rounded-lg object-cover"
                          />
                          <div className="mt-1 flex items-center justify-between px-1 text-[11px] text-emerald-700">
                            <span>ذخیره در سرور</span>
                            <button
                              type="button"
                              onClick={() => deleteUploadedFile(f.id)}
                              className="text-rose-600 hover:underline"
                            >
                              حذف
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Fixed Bottom Navigation Thumb Bar */}
      <footer className="fixed bottom-0 left-0 right-0 z-30 border-t border-slate-200 bg-white/95 backdrop-blur-md">
        <div className="mx-auto flex max-w-3xl items-center justify-between gap-2 px-4 py-2.5">
          <button
            type="button"
            disabled={currentIdx === 0}
            onClick={() => setCurrentIdx((i) => Math.max(0, i - 1))}
            className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-4 text-xs font-semibold text-slate-800 disabled:opacity-40"
          >
            <ArrowRight className="h-4 w-4" />
            سؤال قبلی
          </button>

          <button
            type="button"
            onClick={() => setReviewOpen(true)}
            className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl bg-emerald-700 px-4 text-xs font-semibold text-white hover:bg-emerald-800"
          >
            <CheckCircle2 className="h-4 w-4" />
            بازبینی و تحویل آزمون
          </button>

          <button
            type="button"
            disabled={currentIdx >= questions.length - 1}
            onClick={() => setCurrentIdx((i) => Math.min(questions.length - 1, i + 1))}
            className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl bg-blue-700 px-4 text-xs font-semibold text-white hover:bg-blue-800 disabled:opacity-40"
          >
            سؤال بعدی
            <ArrowLeft className="h-4 w-4" />
          </button>
        </div>
      </footer>

      {/* Review & Final Submit Modal */}
      {reviewOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-2xl border border-slate-200 bg-white p-5 shadow-xl space-y-4">
            <h3 className="text-base font-bold text-slate-900">بازبینی نهایی قبل از تحویل آزمون</h3>
            <p className="text-xs text-slate-600">
              وضعیت پاسخ‌گویی به تمام سؤالات را بررسی کنید. پس از تحویل نهایی، امکان ویرایش پاسخ‌ها وجود ندارد.
            </p>

            {pendingUploads.length > 0 && (
              <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold">
                    {toPersianDigits(pendingUploads.length)} تصویر در صف ارسال است و تا تکمیل ارسال، تحویل نهایی قفل خواهد بود:
                  </span>
                  {isOnline && (
                    <button
                      type="button"
                      onClick={retryAllPendingUploads}
                      className="shrink-0 rounded-lg bg-amber-700 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-amber-800"
                    >
                      تلاش مجدد همه
                    </button>
                  )}
                </div>
                <div className="space-y-1">
                  {pendingUploads.map((up) => (
                    <div
                      key={up.clientFileId}
                      className="flex items-center justify-between gap-2 rounded-lg bg-white/80 px-2.5 py-1.5 text-[11px]"
                    >
                      <span className="truncate">{up.fileName}</span>
                      <span className="shrink-0 font-medium">
                        {up.status === 'uploading'
                          ? `در حال ارسال (${toPersianDigits(uploadProgress[up.clientFileId] || 0)}٪)`
                          : up.status === 'error'
                          ? up.errorMessage || 'خطا در ارسال'
                          : 'در صف ارسال'}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
              {questions.map((q, idx) => {
                const answered = isQuestionAnswered(q);
                return (
                  <button
                    key={q.examQuestionId}
                    type="button"
                    onClick={() => {
                      setCurrentIdx(idx);
                      setReviewOpen(false);
                    }}
                    className={`flex items-center justify-between rounded-xl border p-2.5 text-xs font-semibold ${
                      answered
                        ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                        : 'border-amber-200 bg-amber-50 text-amber-900'
                    }`}
                  >
                    <span>سؤال {toPersianDigits(idx + 1)}</span>
                    <span>{answered ? 'پاسخ‌داده' : 'بی‌پاسخ'}</span>
                  </button>
                );
              })}
            </div>

            {!isOnline && (
              <div className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-800">
                اینترنت دستگاه شما قطع است. پاسخ‌ها روی دستگاه ذخیره شده‌اند و به محض اتصال اینترنت دکمه تحویل نهایی را بزنید.
              </div>
            )}

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setReviewOpen(false)}
                className="h-11 rounded-xl border border-slate-300 px-4 text-xs font-semibold"
              >
                بازگشت به سؤالات
              </button>
              <button
                type="button"
                disabled={submitting || !isOnline || pendingUploads.length > 0}
                onClick={handleFinalSubmit}
                className="inline-flex h-11 items-center gap-1.5 rounded-xl bg-emerald-700 px-5 text-xs font-semibold text-white hover:bg-emerald-800 disabled:opacity-50"
              >
                <Send className="h-4 w-4" />
                {submitting
                  ? 'در حال تحویل...'
                  : pendingUploads.length > 0
                  ? 'در انتظار ارسال تصاویر...'
                  : 'تأیید و تحویل نهایی'}
              </button>
            </div>
          </div>
        </div>
      )}
      {/* Exit Confirmation Modal */}
      {exitConfirmOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="w-full max-w-sm rounded-2xl border border-slate-200 bg-white p-5 shadow-xl space-y-4">
            <h3 className="text-base font-bold text-slate-900">خروج از صفحه آزمون</h3>
            <p className="text-xs leading-6 text-slate-600">
              آیا می‌خواهید از محیط آزمون خارج شوید و به فهرست آزمون‌ها برگردید؟ تا پیش از پایان زمان، می‌توانید مجدداً با دکمه «ادامه آزمون» بازگردید.
              {pendingUploads.length > 0 && (
                <span className="mt-1.5 block font-semibold text-amber-800">
                  توجه: هنوز {toPersianDigits(pendingUploads.length)} تصویر در صف ارسال است.
                </span>
              )}
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setExitConfirmOpen(false)}
                className="h-10 rounded-xl border border-slate-300 px-4 text-xs font-semibold text-slate-700"
              >
                ماندن در آزمون
              </button>
              <button
                type="button"
                onClick={() => {
                  setExitConfirmOpen(false);
                  onExit();
                }}
                className="h-10 rounded-xl bg-amber-600 px-4 text-xs font-semibold text-white hover:bg-amber-700"
              >
                خروج موقت
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
