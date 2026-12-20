import type { Request } from 'express';

/**
 * The log says what kind of error it was and where, never its message: messages quote what people sent.
 * The one for broken JSON starts with whatever stood there, which can be a password.
 */
export function kindOf(err: unknown): string {
  if (!(err instanceof Error)) return `something thrown (${typeof err})`;
  const { code, type, errstr } = err as { code?: unknown; type?: unknown; errstr?: unknown };
  const cause = (err.cause as { code?: unknown } | undefined)?.code;
  return [err.name, code, type, errstr, cause].filter((part) => typeof part === 'string').join(' ');
}

/** The kind, and the places in the code that led there. */
export function kindAndPlace(err: unknown): string {
  const stack = err instanceof Error ? (err.stack ?? '') : '';
  const message = err instanceof Error ? err.message : '';
  const at = stack.indexOf(message);
  const places = at < 0 ? [] : stack.slice(at + message.length).split('\n').filter((line) => /^\s+at /.test(line));
  return [kindOf(err), ...places].join('\n');
}

/** "POST /api/posts/:id/comments": the route a request is for, without what stands in the address. */
export function routeOf(req: Request): string {
  const parts = req.path.split('/');
  const isIt = (route: unknown) => {
    const wanted = typeof route === 'string' ? route.split('/') : [];
    return wanted.length === parts.length && wanted.every((part, i) => part.startsWith(':') || part === parts[i]);
  };
  const route = req.app.router.stack.map((layer) => layer.route?.path).find(isIt);
  return `${req.method} ${route ?? '(no such route)'}`;
}
