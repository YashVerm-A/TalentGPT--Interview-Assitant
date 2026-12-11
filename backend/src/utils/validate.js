import { AppError } from './errors.js';

/** Validate a zod schema and throw a 400 AppError with field details. */
export function validate(schema, data) {
  const parsed = schema.safeParse(data ?? {});
  if (!parsed.success) {
    const details = parsed.error.issues.map((issue) => ({
      path: issue.path.join('.') || 'input',
      message: issue.message
    }));
    throw new AppError(400, 'Invalid request data.', { code: 'VALIDATION_ERROR', details });
  }
  return parsed.data;
}
