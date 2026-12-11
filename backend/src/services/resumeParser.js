import path from 'node:path';
import mammoth from 'mammoth';
import { PDFParse } from 'pdf-parse';
import { AppError } from '../utils/errors.js';

function cleanText(text) {
  return String(text || '')
    .replaceAll(String.fromCharCode(0), '')
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Extract plain text from PDF, DOCX or TXT buffers.
 * Files are kept in memory (multer memoryStorage) and never written to disk.
 */
export async function extractResumeText(file) {
  if (!file?.buffer?.length) throw new AppError(400, 'No file received.');

  const ext = path.extname(file.originalname || '').toLowerCase();
  const mime = file.mimetype || '';
  let raw;

  if (ext === '.pdf' || mime === 'application/pdf') {
    if (file.buffer.subarray(0, 5).toString('latin1') !== '%PDF-') {
      throw new AppError(422, 'That file does not look like a valid PDF.');
    }
    const parser = new PDFParse({ data: file.buffer });
    try {
      const result = await parser.getText();
      raw = result.text || '';
    } catch {
      throw new AppError(422, 'Could not read this PDF. It may be encrypted or image-only.');
    } finally {
      await parser.destroy().catch(() => {});
    }
  } else if (
    ext === '.docx' ||
    mime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  ) {
    if (!(file.buffer[0] === 0x50 && file.buffer[1] === 0x4b)) {
      throw new AppError(422, 'That file does not look like a valid DOCX.');
    }
    try {
      const result = await mammoth.extractRawText({ buffer: file.buffer });
      raw = result.value || '';
    } catch {
      throw new AppError(422, 'Could not read this DOCX. Try re-saving it as PDF or TXT.');
    }
  } else if (ext === '.txt' || mime.startsWith('text/')) {
    raw = file.buffer.toString('utf8');
  } else {
    throw new AppError(415, 'Unsupported file type. Upload a PDF, DOCX or TXT resume.');
  }

  const text = cleanText(raw);
  if (text.length < 50) {
    throw new AppError(
      422,
      'Could not extract enough text from this file. If it is a scanned PDF, export a text-based PDF first.'
    );
  }
  if (text.length > 2_000_000) {
    throw new AppError(413, 'Extracted resume text is too large (2 MB limit).');
  }
  return text;
}
