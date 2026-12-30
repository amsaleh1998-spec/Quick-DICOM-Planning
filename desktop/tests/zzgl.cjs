// plain Electron, none of the program's settings
const { app, BrowserWindow } = require('electron');
app.whenReady().then(async () => {
  const w = new BrowserWindow({ width: 600, height: 400 });
  await w.loadURL('data:text/html,<p>x');
  console.log('PLAIN webgl2:', await w.webContents.executeJavaScript(`(() => { const g = document.createElement('canvas').getContext('webgl2'); const x = g && g.getExtension('WEBGL_debug_renderer_info'); return x ? g.getParameter(x.UNMASKED_RENDERER_WEBGL) : String(g); })()`));
  console.log('PLAIN gpu:', JSON.stringify(app.getGPUFeatureStatus()));
  app.exit(0);
});
