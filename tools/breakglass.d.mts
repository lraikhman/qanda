export const ITERATIONS: number;
export const USERNAME_RE: RegExp;
export const normCode: (s: string) => string;
export function makeBreakglass(opts?: { username?: string }): { username: string; password: string; sql: string };
export function installBreakglass(root: string, sql: string, opts: { remote: boolean; persistTo?: string; db?: string }): Promise<void>;
