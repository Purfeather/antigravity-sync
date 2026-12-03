import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { QuotaStore } from '../core/store.js';
import { refreshAllCollectors } from '../core/refresh.js';
import { startHttpBridge } from './http-bridge.js';
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
async function main() {
    const dataDir = process.env.GAI_DASHBOARD_DATA_DIR
        ? path.resolve(process.env.GAI_DASHBOARD_DATA_DIR)
        : path.resolve(__dirname, '..', '..', 'data');
    const htmlPath = path.resolve(__dirname, '..', 'web', 'index.html');
    const port = Number(process.env.GAI_DASHBOARD_PORT || '4310');
    const store = new QuotaStore(dataDir, port);
    const handle = await startHttpBridge({ store, htmlPath, port });
    if (!handle.listening) {
        console.error(`Failed to bind http://127.0.0.1:${port}`);
        process.exit(1);
    }
    console.log(`Google AI Pro 曜石指挥舱已启动: http://127.0.0.1:${handle.port}`);
    console.log(`数据存储路径: ${store.getDataPath()}`);
    // Run initial collector refresh asynchronously so HTTP UI is immediately reachable even if a collector fails
    refreshAllCollectors(store).catch((err) => {
        console.error('[Standalone] Initial collector refresh failed (non-fatal):', err);
    });
}
main().catch((err) => {
    console.error(err);
    process.exit(1);
});
