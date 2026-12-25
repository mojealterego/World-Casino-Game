/**
 * Public entry point for @neuro/shared.
 *
 * Use .js specifiers in TypeScript source so emitted ESM imports resolve
 * correctly in Node. TypeScript's Bundler/NodeNext resolution maps these
 * specifiers back to the corresponding .ts source files during compilation.
 */
export * from './compliance.js';
export * from './schemas.js';
