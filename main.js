const isDevMode = process.argv.includes('--dev') || process.argv.includes('--devtools');
const isDxfDebugMode = process.argv.includes('--dxf-debug');
const packageJson = require('./package.json');
const {
  initializeDiagnostics,
  logDiagnostic,
  registerAppDiagnostics,
} = require('./main/utils/diagnostics');
const { initializeApp, getMainWindow, registerAppMenuIpc } = require('./main/app');
const { registerFileIpc } = require('./main/ipc/files');
const { registerSparrowIpc } = require('./main/ipc/sparrow');
const { registerExportDxfIpc } = require('./main/ipc/export-dxf');
const { registerExportReportIpc } = require('./main/ipc/export-report');
const { registerFeedbackIpc } = require('./main/ipc/feedback');
const { registerJobFilesIpc } = require('./main/ipc/job-files');
const { registerEngraveImagesIpc } = require('./main/ipc/engrave-images');

initializeDiagnostics({
  productName: packageJson.productName || 'Kenzap Nesting',
  version: packageJson.version,
});
registerAppDiagnostics();

registerFileIpc({ getMainWindow, logDiagnostic });
registerAppMenuIpc();
registerSparrowIpc();
registerExportDxfIpc();
registerExportReportIpc();
registerFeedbackIpc();
registerJobFilesIpc({ getMainWindow });
registerEngraveImagesIpc({ getMainWindow });

initializeApp({ isDevMode, isDxfDebugMode });
