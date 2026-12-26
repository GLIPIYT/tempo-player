import { restoreRollbackProfile } from './updater/rollback'

// Modules for the queue, flow and layout read saved state on first import.
// Finish any pending restoration before loading those singletons or React.
async function start() {
  let failed = false
  const restored = await restoreRollbackProfile().catch(error => {
    console.error('[tempo] rollback recovery failed', error)
    failed = true
    return null
  })
  const { showRecoveryNotice } = await import('./startApp')
  if (failed || restored) showRecoveryNotice(failed, restored?.databaseRecovered ?? false)
}

void start()
