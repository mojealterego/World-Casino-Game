/**
 * Public entry point for @neuro/shared.
 *
 * Source imports intentionally use .ts extensions. The package tsconfig enables
 * rewriteRelativeImportExtensions so emitted ESM and declaration files resolve
 * against the generated .js modules.
 */
export * from './compliance.ts';
export * from './schemas.ts';
