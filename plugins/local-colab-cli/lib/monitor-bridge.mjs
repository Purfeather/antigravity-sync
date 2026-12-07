import { createMonitorService } from '../sidecars/monitor/main.mjs';

export function createColabBridge(deps = {}) {
  const service = createMonitorService(deps);
  return {
    getStatus: (opts) => service.getStatus(opts),
    switchAccount: (opts) => service.switchActiveAccount(opts),
    stopSession: (opts) => service.stopSession(opts),
    checkCliUpdate: () => service.checkCliUpdate(),
  };
}
