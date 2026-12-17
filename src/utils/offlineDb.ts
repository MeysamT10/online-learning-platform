// IndexedDB offline persistence for active student exam drafts, active session state,
// pending image uploads, and scoped active-exam question images.
// Security invariant: never store session tokens or passwords in IndexedDB.

const DB_NAME = 'azmoonyar_offline_v1';
const DB_VERSION = 3;

export type SyncState = 'device_only' | 'pending_sync' | 'synced';

export interface OfflineAnswerDraft {
  key: string; // `${sessionId}:${examQuestionId}`
  sessionId: number;
  examQuestionId: number;
  answerText: string;
  answerJson: Record<string, unknown>;
  clientMutationId: string;
  clientVersion?: number;
  syncState: SyncState;
  updatedAt: string;
}

export interface OfflinePendingUpload {
  clientFileId: string;
  sessionId: number;
  examQuestionId: number;
  fileName: string;
  mimeType: string;
  blob: Blob;
  previewDataUrl: string;
  status: 'pending' | 'uploading' | 'error';
  errorMessage?: string;
  retryCount?: number;
  createdAt: string;
}

export interface CachedExamPayload {
  sessionId: number;
  payload: unknown;
  cachedAt: string;
}

export interface ActiveExamState {
  sessionId: number;
  profileId: number;
  updatedAt: string;
}

export interface CachedQuestionImage {
  key: string; // `${sessionId}:${url}`
  sessionId: number;
  url: string;
  mimeType: string;
  blob: Blob;
  cachedAt: string;
}

const ACTIVE_EXAM_STATE_KEY = 'active_exam_state';

function openOfflineDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('exam_cache')) {
        db.createObjectStore('exam_cache', { keyPath: 'sessionId' });
      }
      if (!db.objectStoreNames.contains('answer_drafts')) {
        const store = db.createObjectStore('answer_drafts', { keyPath: 'key' });
        store.createIndex('by_session', 'sessionId', { unique: false });
      }
      if (!db.objectStoreNames.contains('pending_uploads')) {
        const store = db.createObjectStore('pending_uploads', { keyPath: 'clientFileId' });
        store.createIndex('by_session', 'sessionId', { unique: false });
      }
      if (!db.objectStoreNames.contains('app_meta')) {
        db.createObjectStore('app_meta', { keyPath: 'key' });
      }
      if (!db.objectStoreNames.contains('question_images')) {
        const store = db.createObjectStore('question_images', { keyPath: 'key' });
        store.createIndex('by_session', 'sessionId', { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function saveCachedExam(sessionId: number, payload: unknown): Promise<void> {
  const db = await openOfflineDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('exam_cache', 'readwrite');
    tx.objectStore('exam_cache').put({
      sessionId,
      payload,
      cachedAt: new Date().toISOString(),
    });
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function getCachedExam(sessionId: number): Promise<CachedExamPayload | null> {
  const db = await openOfflineDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('exam_cache', 'readonly');
    const req = tx.objectStore('exam_cache').get(sessionId);
    req.onsuccess = () => resolve((req.result as CachedExamPayload) || null);
    req.onerror = () => reject(req.error);
  });
}

export async function clearCachedExam(sessionId: number): Promise<void> {
  const db = await openOfflineDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction('exam_cache', 'readwrite');
    tx.objectStore('exam_cache').delete(sessionId);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  await clearCachedQuestionImagesForSession(sessionId);
}

export async function saveOfflineDraft(draft: OfflineAnswerDraft): Promise<void> {
  const db = await openOfflineDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('answer_drafts', 'readwrite');
    tx.objectStore('answer_drafts').put(draft);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function getOfflineDraftsForSession(sessionId: number): Promise<OfflineAnswerDraft[]> {
  const db = await openOfflineDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('answer_drafts', 'readonly');
    const idx = tx.objectStore('answer_drafts').index('by_session');
    const req = idx.getAll(sessionId);
    req.onsuccess = () => resolve((req.result as OfflineAnswerDraft[]) || []);
    req.onerror = () => reject(req.error);
  });
}

export async function savePendingUpload(item: OfflinePendingUpload): Promise<void> {
  const db = await openOfflineDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('pending_uploads', 'readwrite');
    tx.objectStore('pending_uploads').put(item);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function getPendingUploadsForSession(sessionId: number): Promise<OfflinePendingUpload[]> {
  const db = await openOfflineDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('pending_uploads', 'readonly');
    const idx = tx.objectStore('pending_uploads').index('by_session');
    const req = idx.getAll(sessionId);
    req.onsuccess = () => resolve((req.result as OfflinePendingUpload[]) || []);
    req.onerror = () => reject(req.error);
  });
}

export async function removePendingUpload(clientFileId: string): Promise<void> {
  const db = await openOfflineDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('pending_uploads', 'readwrite');
    tx.objectStore('pending_uploads').delete(clientFileId);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function saveCachedQuestionImage(
  sessionId: number,
  url: string,
  blob: Blob,
  mimeType: string
): Promise<void> {
  const db = await openOfflineDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('question_images', 'readwrite');
    const record: CachedQuestionImage = {
      key: `${sessionId}:${url}`,
      sessionId,
      url,
      mimeType,
      blob,
      cachedAt: new Date().toISOString(),
    };
    tx.objectStore('question_images').put(record);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function getCachedQuestionImage(sessionId: number, url: string): Promise<Blob | null> {
  const db = await openOfflineDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('question_images', 'readonly');
    const req = tx.objectStore('question_images').get(`${sessionId}:${url}`);
    req.onsuccess = () => resolve(((req.result as CachedQuestionImage) || null)?.blob ?? null);
    req.onerror = () => reject(req.error);
  });
}

export async function clearCachedQuestionImagesForSession(sessionId: number): Promise<void> {
  const db = await openOfflineDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('question_images', 'readwrite');
    const store = tx.objectStore('question_images');
    const idx = store.index('by_session');
    const req = idx.getAllKeys(sessionId);
    req.onsuccess = () => {
      for (const k of req.result || []) {
        store.delete(k);
      }
    };
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function clearAllCachedQuestionImages(): Promise<void> {
  const db = await openOfflineDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('question_images', 'readwrite');
    tx.objectStore('question_images').clear();
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function compressImageFile(file: File, maxDim = 1600, quality = 0.78): Promise<{
  blob: Blob;
  previewDataUrl: string;
}> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      let { width, height } = img;
      if (width > maxDim || height > maxDim) {
        if (width > height) {
          height = Math.round((height * maxDim) / width);
          width = maxDim;
        } else {
          width = Math.round((width * maxDim) / height);
          height = maxDim;
        }
      }
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        URL.revokeObjectURL(url);
        reject(new Error('عدم پشتیبانی مرورگر از پردازش تصویر'));
        return;
      }
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, width, height);
      ctx.drawImage(img, 0, 0, width, height);
      const previewDataUrl = canvas.toDataURL('image/jpeg', 0.55);
      canvas.toBlob(
        (blob) => {
          URL.revokeObjectURL(url);
          if (!blob) {
            reject(new Error('خطا در فشرده‌سازی تصویر'));
            return;
          }
          resolve({ blob, previewDataUrl });
        },
        'image/jpeg',
        quality
      );
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('فایل تصویر معتبر نیست'));
    };
    img.src = url;
  });
}

export async function saveOfflineMeta(key: string, value: unknown): Promise<void> {
  const db = await openOfflineDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('app_meta', 'readwrite');
    tx.objectStore('app_meta').put({ key, value });
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function getOfflineMeta<T = unknown>(key: string): Promise<T | null> {
  const db = await openOfflineDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('app_meta', 'readonly');
    const req = tx.objectStore('app_meta').get(key);
    req.onsuccess = () => resolve((req.result?.value as T) ?? null);
    req.onerror = () => reject(req.error);
  });
}

export async function removeOfflineMeta(key: string): Promise<void> {
  const db = await openOfflineDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('app_meta', 'readwrite');
    tx.objectStore('app_meta').delete(key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function saveActiveExamState(sessionId: number, profileId: number): Promise<void> {
  const state: ActiveExamState = {
    sessionId,
    profileId,
    updatedAt: new Date().toISOString(),
  };
  await saveOfflineMeta(ACTIVE_EXAM_STATE_KEY, state);
}

export async function getActiveExamState(): Promise<ActiveExamState | null> {
  const val = await getOfflineMeta<ActiveExamState>(ACTIVE_EXAM_STATE_KEY);
  if (!val || typeof val.sessionId !== 'number' || typeof val.profileId !== 'number') {
    return null;
  }
  return val;
}

export async function clearActiveExamState(): Promise<void> {
  await removeOfflineMeta(ACTIVE_EXAM_STATE_KEY);
}

export async function saveExamQuestionIndex(sessionId: number, idx: number): Promise<void> {
  await saveOfflineMeta(`exam_q_idx_${sessionId}`, Math.max(0, Math.floor(idx)));
}

export async function getExamQuestionIndex(sessionId: number): Promise<number | null> {
  const val = await getOfflineMeta<number>(`exam_q_idx_${sessionId}`);
  return typeof val === 'number' && Number.isFinite(val) && val >= 0 ? val : null;
}

export async function clearExamQuestionIndex(sessionId: number): Promise<void> {
  await removeOfflineMeta(`exam_q_idx_${sessionId}`);
}

export async function getOrCreateSubmitIdempotencyKey(sessionId: number): Promise<string> {
  const metaKey = `submit_idem_${sessionId}`;
  const existing = await getOfflineMeta<string>(metaKey).catch(() => null);
  if (existing && typeof existing === 'string' && existing.length >= 8) {
    return existing;
  }
  const fresh =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? `submit_${sessionId}_${crypto.randomUUID()}`
      : `submit_${sessionId}_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
  await saveOfflineMeta(metaKey, fresh).catch(() => {});
  return fresh;
}

export async function clearSubmitIdempotencyKey(sessionId: number): Promise<void> {
  await removeOfflineMeta(`submit_idem_${sessionId}`);
}
