import { AsyncLocalStorage } from 'node:async_hooks';

export const importAttemptContext = new AsyncLocalStorage();

// Transport failures escape immediately to the persisted job budget. Distinct
// content-reading stages may still run within a successful provider session.
export function propagateImportOutage(error) {
  if(importAttemptContext.getStore() && (error?.providerStatus>=500 || error?.providerStatus===429 ||
    error?.status>=500 || error?.status===429 || error?.name==='TimeoutError' ||
    ['request_timeout','network_error'].includes(error?.errorCode) ||
    /TIMEOUT|UNAVAILABLE/.test(error?.code || '') && error?.code!=='SOURCE_UNAVAILABLE')) throw error;
}
export const downloaderRetries = () => importAttemptContext.getStore() ? '0' : '1';
