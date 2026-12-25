const { app, BrowserWindow } = require('electron');
const answer = require('./build/Release/answer.node');

void app.whenReady().then(() => new BrowserWindow().loadURL(`data:text/plain,${String(answer())}`));
