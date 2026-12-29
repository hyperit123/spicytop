// Preload for the store view
const { contextBridge, ipcRenderer } = require('electron')

const call = name => (...args) => ipcRenderer.invoke(name, ...args)

contextBridge.exposeInMainWorld('spictfy', {
  state: call('store:state'),
  themes: call('store:themes'),
  snippets: call('store:snippets'),
  installTheme: call('store:installTheme'),
  removeTheme: call('store:removeTheme'),
  setThemeScripts: call('store:setThemeScripts'),
  setScheme: call('store:setScheme'),
  setSnippet: call('store:setSnippet'),
  saveCustom: call('store:saveCustom'),
  setCustom: call('store:setCustom'),
  deleteCustom: call('store:deleteCustom'),
  extensions: call('store:extensions'),
  installExtension: call('store:installExtension'),
  removeExtension: call('store:removeExtension'),
  setExtension: call('store:setExtension'),
  openRepo: call('store:openRepo'),
  close: call('store:close')
})
