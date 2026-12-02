import { app, BrowserWindow, Menu } from "electron";
import { fileURLToPath } from "node:url";
import { BackendClient } from "./backend/client";
import { registerBrokerIpc } from "./ipc/broker";

const backend = new BackendClient();
let mainWindow: BrowserWindow | null = null;

function createMainWindow() {
  const preload = fileURLToPath(new URL("../preload/index.cjs", import.meta.url));
  const win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 816,
    minHeight: 620,
    title: "Trading API · 国金证券交易接口终端",
    backgroundColor: "#181a20",
    autoHideMenuBar: true,
    webPreferences: {
      preload,
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: false,
    },
  });

  Menu.setApplicationMenu(null);

  win.webContents.on("before-input-event", (event, input) => {
    if (input.type === "keyDown" && input.key === "F12" && !input.isAutoRepeat) {
      event.preventDefault();
      win.webContents.toggleDevTools();
    }
  });

  const devUrl = !app.isPackaged && process.env.ELECTRON_RENDERER_URL;
  if (devUrl) {
    void win.loadURL(devUrl);
  } else {
    void win.loadFile(fileURLToPath(new URL("../renderer/index.html", import.meta.url)));
  }

  win.on("closed", () => {
    if (mainWindow === win) mainWindow = null;
  });

  mainWindow = win;
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });

  void app.whenReady().then(() => {
    backend.start();
    registerBrokerIpc(backend);
    createMainWindow();

    app.on("activate", () => {
      if (BrowserWindow.getAllWindows().length === 0) createMainWindow();
    });
  });

  app.on("before-quit", () => {
    backend.dispose();
  });

  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") app.quit();
  });
}
