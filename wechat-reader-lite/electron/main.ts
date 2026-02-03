import { app, BrowserWindow, ipcMain, dialog } from 'electron'
import { join } from 'path'
import { wcdbCore } from './services/wcdbCore'
import { keyService } from './services/keyService'
import { imageDecryptService } from './services/imageDecrypt'
import { voiceService } from './services/voiceService'
import { emojiService } from './services/emojiService'
import { configService } from './services/config'
import { checkPlatformSupport, getPlatformCapabilities, getUnsupportedMessage, isWindows, isMac, getPlatformName } from './services/platform'
import { databaseService } from './services/database'
import { sqlCipherMacService } from './services/sqlcipherMac'

let mainWindow: BrowserWindow | null = null

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1200,
    height: 800,
    webPreferences: {
      preload: join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  })

  // Set resources path
  const resourcesPath = app.isPackaged
    ? join(process.resourcesPath, 'resources')
    : join(process.cwd(), 'resources')
  wcdbCore.setPaths(resourcesPath)

  if (process.env.VITE_DEV_SERVER_URL) {
    mainWindow.loadURL(process.env.VITE_DEV_SERVER_URL)
  } else {
    mainWindow.loadFile(join(__dirname, '../dist/index.html'))
  }
}

app.whenReady().then(() => {
  // 平台检测
  const platformCheck = checkPlatformSupport()
  if (platformCheck.warnings.length > 0) {
    console.log('\n' + '='.repeat(50))
    console.log('平台兼容性警告')
    console.log('='.repeat(50))
    platformCheck.warnings.forEach(w => console.log(w))
    console.log('='.repeat(50) + '\n')
  }

  createWindow()

  // Register IPC handlers
  registerIpcHandlers()

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  wcdbCore.close()
  databaseService.close()
  if (process.platform !== 'darwin') app.quit()
})

function registerIpcHandlers() {
  // Config
  ipcMain.handle('config:get', (_, key) => configService.get(key))
  ipcMain.handle('config:set', (_, key, value) => configService.set(key, value))
  ipcMain.handle('config:getAll', () => configService.getAll())

  // Dialog
  ipcMain.handle('dialog:selectFolder', async () => {
    const result = await dialog.showOpenDialog(mainWindow!, {
      properties: ['openDirectory']
    })
    return result.canceled ? null : result.filePaths[0]
  })

  // Database
  ipcMain.handle('db:testConnection', async (_, dbPath, key, wxid) => {
    return await wcdbCore.testConnection(dbPath, key, wxid)
  })

  ipcMain.handle('db:open', async (_, dbPath, key, wxid) => {
    return await wcdbCore.open(dbPath, key, wxid)
  })

  ipcMain.handle('db:close', () => {
    wcdbCore.close()
    return true
  })

  ipcMain.handle('db:isConnected', () => {
    return wcdbCore.isConnected()
  })

  ipcMain.handle('db:getSessions', async () => {
    return await wcdbCore.getSessions()
  })

  ipcMain.handle('db:getMessages', async (_, sessionId, limit, offset) => {
    return await wcdbCore.getMessages(sessionId, limit, offset)
  })

  ipcMain.handle('db:getMessageCount', async (_, sessionId) => {
    return await wcdbCore.getMessageCount(sessionId)
  })

  ipcMain.handle('db:getDisplayNames', async (_, usernames) => {
    return await wcdbCore.getDisplayNames(usernames)
  })

  ipcMain.handle('db:getAvatarUrls', async (_, usernames) => {
    return await wcdbCore.getAvatarUrls(usernames)
  })

  ipcMain.handle('db:getContact', async (_, username) => {
    return await wcdbCore.getContact(username)
  })

  ipcMain.handle('db:getGroupMembers', async (_, chatroomId) => {
    return await wcdbCore.getGroupMembers(chatroomId)
  })

  ipcMain.handle('db:getVoiceData', async (_, sessionId, createTime, localId, svrId) => {
    return await wcdbCore.getVoiceData(sessionId, createTime, localId, svrId)
  })

  // Key extraction
  ipcMain.handle('key:autoGet', async (event) => {
    if (!isWindows) {
      return { 
        success: false, 
        error: getUnsupportedMessage('autoKeyExtraction'),
        platform: getPlatformName()
      }
    }
    return await keyService.autoGetDbKey(60000, (msg, level) => {
      event.sender.send('key:status', msg, level)
    })
  })

  ipcMain.handle('key:autoGetImageKey', async (event, manualDir?: string) => {
    if (!isWindows) {
      return { 
        success: false, 
        error: getUnsupportedMessage('autoKeyExtraction'),
        platform: getPlatformName()
      }
    }
    return await keyService.autoGetImageKey(manualDir, (msg) => {
      event.sender.send('key:imageKeyStatus', msg)
    })
  })

  // Platform info
  ipcMain.handle('platform:getInfo', () => {
    return {
      platform: getPlatformName(),
      capabilities: getPlatformCapabilities()
    }
  })

  // Mac Database Support
  ipcMain.handle('db:checkSQLCipher', async () => {
    if (!isMac) {
      return {
        installed: false,
        error: '仅在Mac平台可用'
      }
    }
    return await sqlCipherMacService.checkInstallation()
  })

  ipcMain.handle('db:testConnectionUnified', async (_, dbPath, key, wxid) => {
    return await databaseService.testConnection({ dbPath, hexKey: key, wxid })
  })

  ipcMain.handle('db:openUnified', async (_, dbPath, key, wxid) => {
    return await databaseService.open({ dbPath, hexKey: key, wxid })
  })

  ipcMain.handle('db:closeUnified', () => {
    databaseService.close()
    return true
  })

  ipcMain.handle('db:isConnectedUnified', () => {
    return databaseService.checkConnection()
  })

  ipcMain.handle('db:getSessionsUnified', async () => {
    return await databaseService.getSessions()
  })

  ipcMain.handle('db:getMessagesUnified', async (_, sessionId, limit, offset) => {
    return await databaseService.getMessages(sessionId, limit, offset)
  })

  ipcMain.handle('db:getMessageCountUnified', async (_, sessionId) => {
    return await databaseService.getMessageCount(sessionId)
  })

  // Key Manual Input Support
  ipcMain.handle('key:validate', async (_, hexKey: string) => {
    // 验证密钥格式：64位十六进制字符串
    if (!hexKey || typeof hexKey !== 'string') {
      return { valid: false, error: '密钥不能为空' }
    }
    
    if (hexKey.length !== 64) {
      return { valid: false, error: '密钥长度必须为64位' }
    }
    
    // 检查是否全为十六进制字符
    const hexPattern = /^[0-9a-fA-F]+$/
    if (!hexPattern.test(hexKey)) {
      return { valid: false, error: '密钥必须只包含十六进制字符(0-9, a-f, A-F)' }
    }
    
    return { valid: true }
  })

  // Image decryption
  ipcMain.handle('image:decrypt', async (_, request) => {
    return await imageDecryptService.decryptImage(request)
  })

  // Voice decoding
  ipcMain.handle('voice:decode', async (_, hexData) => {
    return await voiceService.decodeVoice(hexData)
  })

  ipcMain.handle('voice:getDataUrl', async (_, hexData) => {
    return await voiceService.getVoiceDataUrl(hexData)
  })

  // Emoji download
  ipcMain.handle('emoji:download', async (_, cdnUrl, md5) => {
    return await emojiService.downloadEmoji(cdnUrl, md5)
  })
}
