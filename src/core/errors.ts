export type ErrorCode =
  | 'INVALID_FIELD' | 'UNSUPPORTED_SCHEMA' | 'FONT_ERROR' | 'MISSING_GLYPH' | 'IMAGE_ERROR'
  | 'RESOURCE_BLOCKED' | 'RESOURCE_TIMEOUT' | 'RESOURCE_TOO_LARGE' | 'RESOURCE_FAILED'
  | 'LAYOUT_ERROR' | 'PLUGIN_ERROR' | 'ABORTED' | 'UNSUPPORTED_ENVIRONMENT';

/** Every error thrown by the library. `path` names the invalid field and `hint` explains the fix. */
export class PaperloomError extends Error {
  readonly code: ErrorCode;
  readonly path: string;
  readonly hint: string;
  constructor(code: ErrorCode, path: string, message: string, hint: string, options?: { cause?: unknown }) {
    super(`${path ? `${path}: ` : ''}${message} ${hint}`.trim(), options);
    this.name = 'PaperloomError';
    this.code = code;
    this.path = path;
    this.hint = hint;
  }
}
