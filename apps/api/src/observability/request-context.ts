import { AsyncLocalStorage } from 'async_hooks';

/** The request being served, so every log line written while handling it carries its id. */
export const requestContext = new AsyncLocalStorage<{ requestId: string }>();
export const currentRequestId = () => requestContext.getStore()?.requestId;
