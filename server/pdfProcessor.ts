import { execFile } from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { promisify } from 'util';
import { extractQuestionsFromPdfPage } from './ai.ts';
import {
  buildCurriculumCatalogPrompt,
  loadActiveCurriculumChapters,
  resolvePerQuestionChapter,
} from './chapterClassifier.ts';
import { db, UPLOAD_DIR } from './db.ts';
import { findDuplicateMatches } from './duplicateDetection.ts';

const execFileAsync = promisify(execFile);

export const PDFS_DIR = path.join(UPLOAD_DIR, 'pdfs');
export const SOURCE_PAGES_DIR = path.join(UPLOAD_DIR, 'source_pages');
export const QUESTION_IMAGES_DIR = path.join(UPLOAD_DIR, 'questions');

fs.mkdirSync(PDFS_DIR, { recursive: true });
fs.mkdirSync(SOURCE_PAGES_DIR, { recursive: true });
fs.mkdirSync(QUESTION_IMAGES_DIR, { recursive: true });

const activeJobs = new Set<number>();

export function isValidPdfFile(absPath: string): boolean {
  try {
    const fd = fs.openSync(absPath, 'r');
    const buf = Buffer.alloc(5);
    const bytesRead = fs.readSync(fd, buf, 0, 5, 0);
    fs.closeSync(fd);
    return bytesRead === 5 && buf.toString('ascii') === '%PDF-';
  } catch {
    return false;
  }
}

export function computeFileSha256(absPath: string): string {
  const hash = crypto.createHash('sha256');
  const buf = fs.readFileSync(absPath);
  hash.update(buf);
  return hash.digest('hex');
}

export function assertInsideUploadDir(absPath: string, subDir: string): string {
  const base = path.resolve(UPLOAD_DIR, subDir);
  const resolved = path.resolve(absPath);
  if (!resolved.startsWith(base + path.sep)) {
    throw new Error('مسیر فایل خارج از محدوده مجاز سرور است.');
  }
  return resolved;
}

export async function getPdfPageCount(pdfAbsPath: string): Promise<number> {
  const safePath = assertInsideUploadDir(pdfAbsPath, 'pdfs');
  const escapedForPs = safePath.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
  const { stdout } = await execFileAsync(
    'gs',
    [
      '-q',
      '-dSAFER',
      '-dBATCH',
      '-dNOPAUSE',
      '-dNODISPLAY',
      `--permit-file-read=${safePath}`,
      '-c',
      `(${escapedForPs}) (r) file runpdfbegin pdfpagecount = quit`,
    ],
    { timeout: 25000, maxBuffer: 2 * 1024 * 1024 }
  );
  const match = stdout.trim().match(/(\d+)/);
  const count = match ? Number(match[1]) : 0;
  if (!Number.isInteger(count) || count <= 0) {
    throw new Error('تعداد صفحات فایل PDF قابل تشخیص نیست. ممکن است فایل رمزگذاری‌شده یا آسیب‌دیده باشد.');
  }
  return count;
}

export async function extractPdfPageText(pdfAbsPath: string, pageNumber: number): Promise<string> {
  const safePath = assertInsideUploadDir(pdfAbsPath, 'pdfs');
  const tmpTxt = path.join(
    SOURCE_PAGES_DIR,
    `.tmp_txt_${Date.now()}_${pageNumber}_${crypto.randomBytes(4).toString('hex')}.txt`
  );
  try {
    await execFileAsync(
      'gs',
      [
        '-q',
        '-dSAFER',
        '-dBATCH',
        '-dNOPAUSE',
        '-sDEVICE=txtwrite',
        `-dFirstPage=${pageNumber}`,
        `-dLastPage=${pageNumber}`,
        `-sOutputFile=${tmpTxt}`,
        safePath,
      ],
      { timeout: 25000, maxBuffer: 4 * 1024 * 1024 }
    );
    if (!fs.existsSync(tmpTxt)) return '';
    return fs.readFileSync(tmpTxt, 'utf8').trim();
  } catch {
    return '';
  } finally {
    try {
      if (fs.existsSync(tmpTxt)) fs.unlinkSync(tmpTxt);
    } catch {
      // ignore temp cleanup failure
    }
  }
}

export async function renderPdfPageToPng(
  pdfAbsPath: string,
  pageNumber: number,
  outPngPath: string,
  dpi = 220
): Promise<string> {
  const safePdf = assertInsideUploadDir(pdfAbsPath, 'pdfs');
  const safeOut = assertInsideUploadDir(outPngPath, 'source_pages');
  fs.mkdirSync(path.dirname(safeOut), { recursive: true });
  await execFileAsync(
    'gs',
    [
      '-q',
      '-dSAFER',
      '-dBATCH',
      '-dNOPAUSE',
      '-sDEVICE=png16m',
      `-r${dpi}`,
      '-dTextAlphaBits=4',
      '-dGraphicsAlphaBits=4',
      `-dFirstPage=${pageNumber}`,
      `-dLastPage=${pageNumber}`,
      `-sOutputFile=${safeOut}`,
      safePdf,
    ],
    { timeout: 45000, maxBuffer: 4 * 1024 * 1024 }
  );
  if (!fs.existsSync(safeOut) || fs.statSync(safeOut).size === 0) {
    throw new Error(`تبدیل صفحه ${pageNumber} به تصویر با خطا مواجه شد.`);
  }
  return safeOut;
}

export interface CroppedFigureResult {
  url: string;
  fileName: string;
  description: string;
  placement: 'before' | 'after' | 'inline';
  confidence: number;
  bbox: { x: number; y: number; w: number; h: number };
  width: number;
  height: number;
  suspiciousBlank: boolean;
}

async function getPngDimensions(pngAbsPath: string): Promise<{ width: number; height: number }> {
  const { stdout } = await execFileAsync(
    'convert',
    [pngAbsPath, '-format', '%w %h', 'info:'],
    { timeout: 15000 }
  );
  const [wStr, hStr] = stdout.trim().split(/\s+/);
  const width = Number(wStr);
  const height = Number(hStr);
  if (!Number.isFinite(width) || !Number.isFinite(height) || width < 10 || height < 10) {
    throw new Error('ابعاد تصویر صفحه قابل خواندن نیست.');
  }
  return { width, height };
}

export async function cropFigureFromPagePng(params: {
  sourcePngAbsPath: string;
  bbox: { x: number; y: number; w: number; h: number }; // normalized 0..1000
  sourceDocumentId: number;
  pageNumber: number;
  questionIndex: number;
  figureIndex: number;
  description: string;
  placement: 'before' | 'after' | 'inline';
  confidence: number;
  padRatio?: number;
}): Promise<CroppedFigureResult> {
  const safeSrc = assertInsideUploadDir(params.sourcePngAbsPath, 'source_pages');
  const { width: imgW, height: imgH } = await getPngDimensions(safeSrc);

  const pad = params.padRatio ?? 0.018;
  const x0Norm = Math.max(0, params.bbox.x / 1000 - pad);
  const y0Norm = Math.max(0, params.bbox.y / 1000 - pad);
  const x1Norm = Math.min(1, (params.bbox.x + params.bbox.w) / 1000 + pad);
  const y1Norm = Math.min(1, (params.bbox.y + params.bbox.h) / 1000 + pad);

  const cropX = Math.max(0, Math.floor(x0Norm * imgW));
  const cropY = Math.max(0, Math.floor(y0Norm * imgH));
  const cropW = Math.max(32, Math.min(imgW - cropX, Math.ceil((x1Norm - x0Norm) * imgW)));
  const cropH = Math.max(32, Math.min(imgH - cropY, Math.ceil((y1Norm - y0Norm) * imgH)));

  fs.mkdirSync(QUESTION_IMAGES_DIR, { recursive: true });
  const fileName = `fig_d${params.sourceDocumentId}_p${params.pageNumber}_q${params.questionIndex}_${params.figureIndex}_${crypto.randomBytes(4).toString('hex')}.png`;
  const outAbsPath = assertInsideUploadDir(path.join(QUESTION_IMAGES_DIR, fileName), 'questions');

  // Crop cleanly, flatten onto crisp white background, preserve sharpness for math labels & print
  await execFileAsync(
    'convert',
    [
      safeSrc,
      '-crop',
      `${cropW}x${cropH}+${cropX}+${cropY}`,
      '+repage',
      '-background',
      'white',
      '-alpha',
      'remove',
      '-alpha',
      'off',
      '-strip',
      outAbsPath,
    ],
    { timeout: 25000 }
  );

  if (!fs.existsSync(outAbsPath) || fs.statSync(outAbsPath).size === 0) {
    throw new Error('برش تصویر شکل ناموفق بود.');
  }

  // Verify the crop is not an empty white rectangle
  let suspiciousBlank = false;
  try {
    const { stdout } = await execFileAsync(
      'convert',
      [outAbsPath, '-colorspace', 'Gray', '-format', '%[fx:standard_deviation]', 'info:'],
      { timeout: 10000 }
    );
    const stdDev = Number(stdout.trim());
    if (Number.isFinite(stdDev) && stdDev < 0.012) {
      suspiciousBlank = true;
    }
  } catch {
    // Non-fatal check
  }

  return {
    url: `/api/question-images/${fileName}`,
    fileName,
    description: params.description,
    placement: params.placement,
    confidence: params.confidence,
    bbox: params.bbox,
    width: cropW,
    height: cropH,
    suspiciousBlank,
  };
}

export async function cropRegionFromSourcePage(params: {
  sourceDocumentId: number;
  pageNumber: number;
  bbox: { x: number; y: number; w: number; h: number };
  description?: string;
  placement?: 'before' | 'after' | 'inline';
}): Promise<CroppedFigureResult> {
  const pngPath = assertInsideUploadDir(
    path.join(SOURCE_PAGES_DIR, `doc_${params.sourceDocumentId}`, `page_${params.pageNumber}.png`),
    'source_pages'
  );
  if (!fs.existsSync(pngPath)) {
    const doc = db
      .prepare(`SELECT stored_path FROM source_documents WHERE id = ?`)
      .get(params.sourceDocumentId) as { stored_path: string } | undefined;
    if (!doc) throw new Error('فایل منبع PDF یافت نشد.');
    const pdfAbsPath = assertInsideUploadDir(path.resolve(UPLOAD_DIR, doc.stored_path), 'pdfs');
    await renderPdfPageToPng(pdfAbsPath, params.pageNumber, pngPath, 220);
  }
  return cropFigureFromPagePng({
    sourcePngAbsPath: pngPath,
    bbox: params.bbox,
    sourceDocumentId: params.sourceDocumentId,
    pageNumber: params.pageNumber,
    questionIndex: 0,
    figureIndex: 0,
    description: String(params.description || 'شکل برش‌داده‌شده از صفحه منبع').trim(),
    placement: params.placement || 'after',
    confidence: 100,
    padRatio: 0.005,
  });
}

function updateJobRollup(jobId: number): void {
  const job = db
    .prepare(`SELECT total_pages FROM pdf_import_jobs WHERE id = ?`)
    .get(jobId) as { total_pages: number } | undefined;
  if (!job) return;

  const stats = db
    .prepare(
      `SELECT
         SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) AS completed_pages,
         SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed_pages,
         SUM(CASE WHEN status = 'pending' OR status = 'processing' THEN 1 ELSE 0 END) AS remaining_pages,
         COALESCE(SUM(extracted_count), 0) AS total_extracted
       FROM pdf_import_job_pages
       WHERE job_id = ?`
    )
    .get(jobId) as {
    completed_pages: number;
    failed_pages: number;
    remaining_pages: number;
    total_extracted: number;
  };

  const completed = Number(stats.completed_pages || 0);
  const failed = Number(stats.failed_pages || 0);
  const remaining = Number(stats.remaining_pages || 0);
  const total = Math.max(1, Number(job.total_pages || 1));
  const doneCount = completed + failed;
  const percent = Math.min(100, Math.round((doneCount / total) * 100));

  let status: string = 'processing';
  let finishedAt: string | null = null;
  if (remaining === 0) {
    finishedAt = new Date().toISOString();
    if (failed === 0) status = 'completed';
    else if (completed > 0) status = 'completed_with_errors';
    else status = 'failed';
  }

  db.prepare(
    `UPDATE pdf_import_jobs
     SET processed_pages = ?,
         failed_pages = ?,
         extracted_count = ?,
         progress_percent = ?,
         status = ?,
         finished_at = COALESCE(?, finished_at),
         updated_at = datetime('now')
     WHERE id = ?`
  ).run(completed, failed, Number(stats.total_extracted || 0), percent, status, finishedAt, jobId);
}

function updateSourceDocKind(sourceDocumentId: number): void {
  const rows = db
    .prepare(`SELECT has_digital_text, used_ocr FROM pdf_import_job_pages WHERE source_document_id = ? AND status = 'completed'`)
    .all(sourceDocumentId) as Array<{ has_digital_text: number; used_ocr: number }>;
  if (rows.length === 0) return;
  const digitalCount = rows.filter((r) => r.has_digital_text === 1).length;
  const ocrCount = rows.filter((r) => r.used_ocr === 1).length;
  let docKind = 'unknown';
  if (digitalCount > 0 && ocrCount === 0) docKind = 'text';
  else if (ocrCount > 0 && digitalCount === 0) docKind = 'scanned';
  else if (digitalCount > 0 && ocrCount > 0) docKind = 'mixed';

  db.prepare(`UPDATE source_documents SET doc_kind = ?, updated_at = datetime('now') WHERE id = ?`).run(
    docKind,
    sourceDocumentId
  );
}

export async function runPdfImportJob(jobId: number): Promise<void> {
  if (activeJobs.has(jobId)) return;
  activeJobs.add(jobId);

  try {
    const job = db
      .prepare(
        `SELECT j.*, d.stored_path, d.grade, d.lesson, d.chapter, d.topic, d.title AS doc_title
         FROM pdf_import_jobs j
         JOIN source_documents d ON d.id = j.source_document_id
         WHERE j.id = ?`
      )
      .get(jobId) as
      | {
          id: number;
          source_document_id: number;
          created_by_profile_id: number | null;
          stored_path: string;
          grade: 7 | 8 | 9;
          lesson: string;
          chapter: string;
          topic: string;
          doc_title: string;
        }
      | undefined;

    if (!job) return;

    const pdfAbsPath = assertInsideUploadDir(path.resolve(UPLOAD_DIR, job.stored_path), 'pdfs');
    if (!fs.existsSync(pdfAbsPath)) {
      db.prepare(
        `UPDATE pdf_import_jobs SET status = 'failed', last_error = ?, finished_at = datetime('now'), updated_at = datetime('now') WHERE id = ?`
      ).run('فایل PDF روی سرور یافت نشد.', jobId);
      return;
    }

    db.prepare(
      `UPDATE pdf_import_jobs SET status = 'processing', started_at = COALESCE(started_at, datetime('now')), last_error = '', updated_at = datetime('now') WHERE id = ?`
    ).run(jobId);

    const pendingPages = db
      .prepare(
        `SELECT id, page_number, attempt_count
         FROM pdf_import_job_pages
         WHERE job_id = ? AND status IN ('pending', 'failed')
         ORDER BY page_number ASC`
      )
      .all(jobId) as Array<{ id: number; page_number: number; attempt_count: number }>;

    const docPageDir = path.join(SOURCE_PAGES_DIR, `doc_${job.source_document_id}`);
    fs.mkdirSync(docPageDir, { recursive: true });

    let duplicateTotal = Number(
      (db.prepare(`SELECT duplicate_count FROM pdf_import_jobs WHERE id = ?`).get(jobId) as { duplicate_count?: number } | undefined)
        ?.duplicate_count || 0
    );

    const activeChapters = loadActiveCurriculumChapters(db);
    const hasExplicitChapter = Boolean(String(job.chapter || '').trim());
    const preferredGrade: 7 | 8 | 9 = job.grade;
    const curriculumCatalogPrompt = buildCurriculumCatalogPrompt(activeChapters, preferredGrade);

    for (const page of pendingPages) {
      db.prepare(
        `UPDATE pdf_import_job_pages SET status = 'processing', attempt_count = attempt_count + 1, error_message = '', updated_at = datetime('now') WHERE id = ?`
      ).run(page.id);

      try {
        const pngFileName = `page_${page.page_number}.png`;
        const pngAbsPath = path.join(docPageDir, pngFileName);
        const relPngPath = path.relative(UPLOAD_DIR, pngAbsPath);

        if (!fs.existsSync(pngAbsPath)) {
          await renderPdfPageToPng(pdfAbsPath, page.page_number, pngAbsPath, 220);
        }

        const digitalText = await extractPdfPageText(pdfAbsPath, page.page_number);
        const hasDigitalText = digitalText.trim().length >= 30;
        const pageImageBuffer = fs.readFileSync(pngAbsPath);

        db.prepare(
          `UPDATE pdf_import_job_pages
           SET page_image_path = ?,
               has_digital_text = ?,
               used_ocr = ?,
               updated_at = datetime('now')
           WHERE id = ?`
        ).run(relPngPath, hasDigitalText ? 1 : 0, hasDigitalText ? 0 : 1, page.id);

        const extraction = await extractQuestionsFromPdfPage({
          pageNumber: page.page_number,
          pageImageBuffer,
          digitalText,
          grade: job.grade,
          autoGrade: !hasExplicitChapter,
          lesson: job.lesson || 'ریاضی',
          chapter: hasExplicitChapter ? job.chapter : '',
          topic: job.topic || '',
          curriculumCatalogPrompt,
        });

        // Pre-crop all figures asynchronously BEFORE entering synchronous SQLite transaction
        const croppedByQuestion: Array<{
          primaryUrl: string;
          media: Array<{
            url: string;
            description: string;
            placement: 'before' | 'after' | 'inline';
            confidence: number;
            bbox: { x: number; y: number; w: number; h: number } | null;
            width?: number;
            height?: number;
            suspiciousBlank?: boolean;
          }>;
          figureNeedsReview: boolean;
          figureReasons: string[];
        }> = [];

        for (let qIdx = 0; qIdx < extraction.questions.length; qIdx++) {
          const draft = extraction.questions[qIdx];
          const mediaList: Array<{
            url: string;
            description: string;
            placement: 'before' | 'after' | 'inline';
            confidence: number;
            bbox: { x: number; y: number; w: number; h: number } | null;
            width?: number;
            height?: number;
            suspiciousBlank?: boolean;
          }> = [];
          const figReasons: string[] = [];
          let figNeedsReview = false;

          const figDefs =
            draft.figures && draft.figures.length > 0
              ? draft.figures
              : draft.hasFigure
              ? [
                  {
                    description: draft.figureDescription,
                    placement: 'after' as const,
                    confidence: draft.figureBbox ? 70 : 30,
                    bbox: draft.figureBbox,
                  },
                ]
              : [];

          for (let fIdx = 0; fIdx < figDefs.length; fIdx++) {
            const fig = figDefs[fIdx];
            if (!fig.bbox) {
              figNeedsReview = true;
              figReasons.push(
                `شکل «${fig.description || `تصویر ${fIdx + 1}`}» شناسایی شد اما ناحیه دقیق آن تشخیص داده نشد؛ لطفاً از تصویر صفحه منبع برش دستی بزنید.`
              );
              continue;
            }
            try {
              const cropped = await cropFigureFromPagePng({
                sourcePngAbsPath: pngAbsPath,
                bbox: fig.bbox,
                sourceDocumentId: job.source_document_id,
                pageNumber: page.page_number,
                questionIndex: qIdx + 1,
                figureIndex: fIdx + 1,
                description: fig.description || `شکل سؤال ${qIdx + 1}`,
                placement: fig.placement || 'after',
                confidence: fig.confidence,
              });
              mediaList.push({
                url: cropped.url,
                description: cropped.description,
                placement: cropped.placement,
                confidence: cropped.confidence,
                bbox: cropped.bbox,
                width: cropped.width,
                height: cropped.height,
                suspiciousBlank: cropped.suspiciousBlank,
              });
              if (cropped.suspiciousBlank) {
                figNeedsReview = true;
                figReasons.push('تصویر برش‌خورده تقریباً سفید/خالی است؛ لطفاً با صفحه منبع مقایسه و اصلاح کنید.');
              } else if (fig.confidence < 65) {
                figNeedsReview = true;
                figReasons.push(`اطمینان تشخیص کادر شکل «${fig.description || `تصویر ${fIdx + 1}`}» متوسط/پایین است (${fig.confidence}٪).`);
              }
            } catch (cropErr) {
              figNeedsReview = true;
              const cm = cropErr instanceof Error ? cropErr.message : String(cropErr);
              figReasons.push(`برش خودکار شکل با خطا مواجه شد (${cm.slice(0, 120)})؛ تصویر صفحه منبع حفظ شده است.`);
            }
          }

          // Order preserved: primary image is the first valid cropped figure
          croppedByQuestion.push({
            primaryUrl: mediaList[0]?.url || '',
            media: mediaList,
            figureNeedsReview: figNeedsReview,
            figureReasons: figReasons,
          });
        }

        let insertedCount = 0;
        const sourcePageImageUrl = `/api/teacher/bank/source-documents/${job.source_document_id}/pages/${page.page_number}/image`;

        db.transaction(() => {
          const insertQuestion = db.prepare(
            `INSERT INTO questions (
               grade, chapter, lesson, topic, type, difficulty, prompt_html, image_url, diagram_json,
               correct_answer_json, grading_rubric, solution_explanation, default_points,
               approval_status, source_type, source_document_id, source_page_number, source_page_image_url,
               needs_review, uncertain_reason, content_hash, normalized_text, math_signature,
               duplicate_of_id, duplicate_similarity, review_note
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, '', ?, ?, ?, ?, 'pending_review', 'pdf_extracted', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '')`
          );
          const insertOption = db.prepare(
            `INSERT INTO question_options (question_id, option_order, label, is_correct) VALUES (?, ?, ?, ?)`
          );
          const insertRevision = db.prepare(
            `INSERT INTO question_revisions (question_id, actor_profile_id, action, summary, snapshot_json)
             VALUES (?, ?, 'pdf_extracted', ?, ?)`
          );

          for (let qIdx = 0; qIdx < extraction.questions.length; qIdx++) {
            const draft = extraction.questions[qIdx];
            const cropInfo = croppedByQuestion[qIdx];

            // Independent per-question chapter classification grounded in REAL DB chapters
            const chapterResult = resolvePerQuestionChapter({
              chapters: activeChapters,
              promptText: draft.promptHtml,
              optionsText: (draft.options || []).map((o) => o.label).join(' '),
              figureDescription: [
                draft.figureDescription,
                ...cropInfo.media.map((m) => m.description),
              ]
                .filter(Boolean)
                .join(' '),
              preferredGrade,
              fallbackChapter: hasExplicitChapter ? job.chapter : undefined,
              aiDetectedGrade: draft.detectedGrade,
              aiDetectedChapter: draft.chapter,
              aiTopic: draft.topic,
              aiConfidence: draft.chapterConfidence,
              aiSecondaryChapters: draft.secondaryChapters,
              aiChapterReason: draft.chapterReason,
              aiNeedsChapterReview: draft.needsChapterReview,
            });

            const dupCheck = findDuplicateMatches(db, {
              grade: chapterResult.grade,
              promptHtml: draft.promptHtml,
              options: draft.options,
            });

            const isLikelyDup = Boolean(dupCheck.bestMatch && dupCheck.bestMatch.similarity >= 0.72);
            if (isLikelyDup) duplicateTotal++;

            const reasons: string[] = [];
            if (draft.uncertainReason) reasons.push(draft.uncertainReason);
            if (cropInfo.figureReasons.length > 0) reasons.push(...cropInfo.figureReasons);
            if (chapterResult.needsReview && chapterResult.reason) {
              reasons.push(`تشخیص فصل: ${chapterResult.reason}`);
            }
            if (isLikelyDup && dupCheck.bestMatch) {
              const pct = Math.round(dupCheck.bestMatch.similarity * 100);
              reasons.push(`احتمال تشابه ${pct}٪ با سؤال #${dupCheck.bestMatch.questionId}`);
            }

            const dedupedReasons = Array.from(new Set(reasons.filter(Boolean)));
            const needsReview =
              draft.needsReview ||
              cropInfo.figureNeedsReview ||
              chapterResult.needsReview ||
              (draft.hasFigure && !cropInfo.primaryUrl) ||
              isLikelyDup
                ? 1
                : 0;

            const correctAnswerObj: Record<string, unknown> = {
              text: draft.correctAnswerText || '',
              media: cropInfo.media,
              chapterMeta: {
                grade: chapterResult.grade,
                chapter: chapterResult.chapter,
                topic: chapterResult.topic || draft.topic || job.topic || '',
                confidence: chapterResult.confidence,
                source: chapterResult.source,
                needsReview: chapterResult.needsReview,
                reason: chapterResult.reason,
                secondaryChapters: chapterResult.secondaryChapters,
              },
              pdfMeta: {
                hasFigure: draft.hasFigure,
                figureDescription: draft.figureDescription,
                figureBbox: draft.figureBbox,
                figureCount: cropInfo.media.length,
                figureNeedsReview: cropInfo.figureNeedsReview,
                answerExtractedFromSource: draft.answerExtractedFromSource,
                sourceDocTitle: job.doc_title,
                pageNumber: page.page_number,
                usedOcr: extraction.usedOcr,
                modelUsed: extraction.modelUsed,
              },
            };

            if (draft.type === 'true_false') {
              const ans = (draft.correctAnswerText || '').toLowerCase();
              if (ans.includes('true') || ans.includes('درست') || ans.includes('صحیح')) {
                correctAnswerObj.trueFalseValue = true;
              } else if (ans.includes('false') || ans.includes('نادرست') || ans.includes('غلط')) {
                correctAnswerObj.trueFalseValue = false;
              }
            }

            const res = insertQuestion.run(
              chapterResult.grade,
              chapterResult.chapter,
              job.lesson || 'ریاضی',
              chapterResult.topic || draft.topic || job.topic || '',
              draft.type,
              draft.difficulty,
              draft.promptHtml,
              cropInfo.primaryUrl,
              JSON.stringify(correctAnswerObj),
              draft.gradingRubric || '',
              draft.solutionExplanation || '',
              draft.defaultPoints || 2,
              job.source_document_id,
              page.page_number,
              sourcePageImageUrl,
              needsReview,
              dedupedReasons.join(' | '),
              dupCheck.contentHash,
              dupCheck.normalizedText,
              dupCheck.mathSignature,
              dupCheck.bestMatch ? dupCheck.bestMatch.questionId : null,
              dupCheck.bestMatch ? dupCheck.bestMatch.similarity : 0
            );

            const qId = Number(res.lastInsertRowid);
            if (draft.options && draft.options.length > 0) {
              draft.options.forEach((opt, idx) => {
                insertOption.run(qId, idx, opt.label, opt.isCorrect ? 1 : 0);
              });
            }
            insertRevision.run(
              qId,
              job.created_by_profile_id,
              `استخراج از صفحه ${page.page_number} فایل «${job.doc_title}» (${chapterResult.chapter} · اطمینان ${chapterResult.confidence}٪)`,
              JSON.stringify({
                grade: chapterResult.grade,
                chapter: chapterResult.chapter,
                chapterConfidence: chapterResult.confidence,
                type: draft.type,
                difficulty: draft.difficulty,
                imageCount: cropInfo.media.length,
                promptHtml: draft.promptHtml,
                pageNumber: page.page_number,
              })
            );
            insertedCount++;
          }

          db.prepare(
            `UPDATE pdf_import_job_pages
             SET status = 'completed',
                 has_digital_text = ?,
                 used_ocr = ?,
                 page_image_path = ?,
                 extracted_count = ?,
                 error_message = '',
                 updated_at = datetime('now')
             WHERE id = ?`
          ).run(hasDigitalText ? 1 : 0, extraction.usedOcr ? 1 : 0, relPngPath, insertedCount, page.id);

          db.prepare(`UPDATE pdf_import_jobs SET duplicate_count = ?, updated_at = datetime('now') WHERE id = ?`).run(
            duplicateTotal,
            jobId
          );
        })();

        updateJobRollup(jobId);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        db.prepare(
          `UPDATE pdf_import_job_pages
           SET status = 'failed',
               error_message = ?,
               updated_at = datetime('now')
           WHERE id = ?`
        ).run(msg.slice(0, 600), page.id);

        db.prepare(`UPDATE pdf_import_jobs SET last_error = ?, updated_at = datetime('now') WHERE id = ?`).run(
          `صفحه ${page.page_number}: ${msg.slice(0, 400)}`,
          jobId
        );
        updateJobRollup(jobId);
      }
    }

    updateSourceDocKind(job.source_document_id);
    updateJobRollup(jobId);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    db.prepare(
      `UPDATE pdf_import_jobs SET status = 'failed', last_error = ?, finished_at = datetime('now'), updated_at = datetime('now') WHERE id = ?`
    ).run(msg.slice(0, 600), jobId);
  } finally {
    activeJobs.delete(jobId);
  }
}

export function startPdfImportJobAsync(jobId: number): void {
  setImmediate(() => {
    runPdfImportJob(jobId).catch((err) => {
      console.error(`PDF import job ${jobId} failed:`, err);
    });
  });
}

export function getJobDetails(jobId: number) {
  const job = db
    .prepare(
      `SELECT j.*, d.title AS document_title, d.original_name, d.grade, d.lesson, d.chapter, d.topic, d.doc_kind
       FROM pdf_import_jobs j
       JOIN source_documents d ON d.id = j.source_document_id
       WHERE j.id = ?`
    )
    .get(jobId) as Record<string, unknown> | undefined;

  if (!job) return null;

  const pages = db
    .prepare(
      `SELECT id, page_number, status, has_digital_text, used_ocr, extracted_count, attempt_count, error_message, updated_at
       FROM pdf_import_job_pages
       WHERE job_id = ?
       ORDER BY page_number ASC`
    )
    .all(jobId) as Array<Record<string, unknown>>;

  return {
    id: job.id,
    sourceDocumentId: job.source_document_id,
    documentTitle: job.document_title,
    originalName: job.original_name,
    grade: job.grade,
    lesson: job.lesson,
    chapter: job.chapter,
    topic: job.topic,
    docKind: job.doc_kind,
    status: job.status,
    totalPages: job.total_pages,
    processedPages: job.processed_pages,
    failedPages: job.failed_pages,
    extractedCount: job.extracted_count,
    duplicateCount: job.duplicate_count,
    progressPercent: job.progress_percent,
    lastError: job.last_error || '',
    isRunning: activeJobs.has(jobId),
    startedAt: job.started_at,
    finishedAt: job.finished_at,
    updatedAt: job.updated_at,
    pages: pages.map((p) => ({
      id: p.id,
      pageNumber: p.page_number,
      status: p.status,
      hasDigitalText: Boolean(p.has_digital_text),
      usedOcr: Boolean(p.used_ocr),
      extractedCount: p.extracted_count,
      attemptCount: p.attempt_count,
      errorMessage: p.error_message || '',
      imageUrl: `/api/teacher/bank/source-documents/${job.source_document_id}/pages/${p.page_number}/image`,
      updatedAt: p.updated_at,
    })),
  };
}
