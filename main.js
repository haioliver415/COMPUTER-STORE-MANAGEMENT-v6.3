require('./config/env');
const { app, BrowserWindow, dialog } = require('electron');
const { startServer, stopServer } = require('./server');

let mainWindow;
let activePort = Number(process.env.PORT || 3000);
let quitting = false;

function createWindow(port) {
  mainWindow = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 1024,
    minHeight: 768,
    show: false,
    title: 'Computer Store Management System V6.3',
    backgroundColor: '#f0f2f5',
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true
    }
  });

  mainWindow.loadURL(`http://127.0.0.1:${port}`);
  mainWindow.maximize();
  mainWindow.once('ready-to-show', () => mainWindow.show());
  mainWindow.on('closed', () => { mainWindow = null; });
}

async function boot() {
  try {
    const started = await startServer();
    const addr = started && typeof started.address === 'function' ? started.address() : null;
    if (addr && addr.port) activePort = addr.port;
    createWindow(activePort);
  } catch (err) {
    console.error('Application startup failed:', err);
    await dialog.showMessageBox({
      type: 'error',
      title: 'Computer Store Management System V6.3',
      message: 'The application could not start.',
      detail: `${err.message}\n\nThe web server normally stays open and shows Database Setup if PostgreSQL is unavailable. If this dialog appears, check port ${activePort} and application files.`,
      buttons: ['Close']
    });
    app.quit();
  }
}

app.whenReady().then(boot);
app.on('before-quit', (e) => {
  if (quitting) return;
  quitting = true;
  e.preventDefault();
  Promise.resolve(stopServer()).finally(() => app.exit(0));
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(activePort); });
