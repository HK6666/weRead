import { contextBridge, ipcRenderer } from 'electron'

contextBridge.exposeInMainWorld('electronAPI', {
  // Config
  config: {
    get: (key: string) => ipcRenderer.invoke('config:get', key),
    set: (key: string, value: any) => ipcRenderer.invoke('config:set', key, value),
    getAll: () => ipcRenderer.invoke('config:getAll')
  },

  // Dialog
  dialog: {
    selectFolder: () => ipcRenderer.invoke('dialog:selectFolder')
  },

  // Database
  db: {
    testConnection: (dbPath: string, key: string, wxid: string) =>
      ipcRenderer.invoke('db:testConnection', dbPath, key, wxid),
    open: (dbPath: string, key: string, wxid: string) =>
      ipcRenderer.invoke('db:open', dbPath, key, wxid),
    close: () => ipcRenderer.invoke('db:close'),
    isConnected: () => ipcRenderer.invoke('db:isConnected'),
    getSessions: () => ipcRenderer.invoke('db:getSessions'),
    getMessages: (sessionId: string, limit: number, offset: number) =>
      ipcRenderer.invoke('db:getMessages', sessionId, limit, offset),
    getMessageCount: (sessionId: string) =>
      ipcRenderer.invoke('db:getMessageCount', sessionId),
    getDisplayNames: (usernames: string[]) =>
      ipcRenderer.invoke('db:getDisplayNames', usernames),
    getAvatarUrls: (usernames: string[]) =>
      ipcRenderer.invoke('db:getAvatarUrls', usernames),
    getContact: (username: string) =>
      ipcRenderer.invoke('db:getContact', username),
    getGroupMembers: (chatroomId: string) =>
      ipcRenderer.invoke('db:getGroupMembers', chatroomId),
    getVoiceData: (sessionId: string, createTime: number, localId: number, svrId: number) =>
      ipcRenderer.invoke('db:getVoiceData', sessionId, createTime, localId, svrId)
  },

  // Key extraction
  key: {
    autoGet: () => ipcRenderer.invoke('key:autoGet'),
    autoGetImageKey: (manualDir?: string) => ipcRenderer.invoke('key:autoGetImageKey', manualDir),
    onStatus: (callback: (msg: string, level: number) => void) => {
      ipcRenderer.on('key:status', (_, msg, level) => callback(msg, level))
      return () => ipcRenderer.removeAllListeners('key:status')
    },
    onImageKeyStatus: (callback: (msg: string) => void) => {
      ipcRenderer.on('key:imageKeyStatus', (_, msg) => callback(msg))
      return () => ipcRenderer.removeAllListeners('key:imageKeyStatus')
    }
  },

  // Image decryption
  image: {
    decrypt: (request: {
      accountDir: string
      imageMd5?: string
      imageDatName?: string
      xorKey?: number
      aesKey?: string
    }) => ipcRenderer.invoke('image:decrypt', request)
  },

  // Voice decoding
  voice: {
    decode: (hexData: string) => ipcRenderer.invoke('voice:decode', hexData),
    getDataUrl: (hexData: string) => ipcRenderer.invoke('voice:getDataUrl', hexData)
  },

  // Emoji download
  emoji: {
    download: (cdnUrl: string, md5?: string) => ipcRenderer.invoke('emoji:download', cdnUrl, md5)
  },
  test: {
    pureDb: () => ipcRenderer.invoke('test:pure-db')
  }
})
