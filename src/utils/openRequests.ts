import { AppLink, parseAppLink } from './appLink';

/** Something to show, asked for by a notification, the activity list or the address the app started at. */
export interface OpenRequest {
  /** Missing when it only means "the app" */
  link: AppLink | null;
  /** Whose notification it was. Nobody else who uses this phone gets to see it. */
  account?: string;
  /** Going back leads to the activity list again */
  fromActivity?: boolean;
}

export function requestFromAddress(): OpenRequest | null {
  const link = parseAppLink(window.location.pathname + window.location.search);
  if (!link) return null;
  return { link, account: new URLSearchParams(window.location.search).get('for') ?? undefined };
}

/** A notification was tapped while the app is open. The service worker waits for the answer. */
export function listenForOpenRequests(onRequest: (request: OpenRequest) => void): () => void {
  const worker = navigator.serviceWorker as ServiceWorkerContainer | undefined;
  if (!worker) return () => {};
  const hear = ({ data, ports }: MessageEvent) => {
    if (data?.type !== 'bits:open') return;
    ports[0]?.postMessage('heard');
    onRequest({ link: parseAppLink(String(data.path)), account: data.account });
  };
  worker.addEventListener('message', hear);
  worker.startMessages?.();
  return () => worker.removeEventListener('message', hear);
}
