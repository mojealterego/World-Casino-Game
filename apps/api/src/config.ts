import { env } from './env.ts';

export { env as config };
export type ApiConfig = typeof env;
