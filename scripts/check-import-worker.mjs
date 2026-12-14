// Drive the real worker in isolated QA, advancing only the requested clocks.
export async function drainImportFixture({attemptAt=Date.now(),deliverAt=Date.now()}={}) {
  const {runImportAttempt,runImportNotice}=await import('../src/import-queue.js');
  const {processQueuedImport,deliverQueuedImport}=await import('../src/telegram.js');
  while(await runImportNotice(deliverQueuedImport,deliverAt)) {}
  while(await runImportAttempt(processQueuedImport,attemptAt)) {}
  while(await runImportNotice(deliverQueuedImport,deliverAt)) {}
}

