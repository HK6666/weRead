import { app } from 'electron'
import { join, dirname } from 'path'
import { existsSync, copyFileSync, mkdirSync, readdirSync, readFileSync, statSync } from 'fs'
import { execFile, spawn } from 'child_process'
import { promisify } from 'util'
import crypto from 'crypto'
import os from 'os'

const execFileAsync = promisify(execFile)

type DbKeyResult = { success: boolean; key?: string; error?: string; logs?: string[] }
type ImageKeyResult = { success: boolean; xorKey?: number; aesKey?: string; error?: string }

export class KeyService {
  private koffi: any = null
  private lib: any = null
  private initialized = false
  private initHook: any = null
  private pollKeyData: any = null
  private getStatusMessage: any = null
  private cleanupHook: any = null
  private getLastErrorMsg: any = null

  // Win32 APIs
  private kernel32: any = null
  private user32: any = null
  private advapi32: any = null
  private OpenProcess: any = null
  private CloseHandle: any = null
  private QueryFullProcessImageNameW: any = null
  private EnumWindows: any = null
  private GetWindowTextW: any = null
  private GetWindowTextLengthW: any = null
  private GetWindowThreadProcessId: any = null
  private IsWindowVisible: any = null
  private PostMessageW: any = null
  private WNDENUMPROC_PTR: any = null
  private RegOpenKeyExW: any = null
  private RegQueryValueExW: any = null
  private RegCloseKey: any = null

  private readonly KEY_READ = 0x20019
  private readonly HKEY_LOCAL_MACHINE = 0x80000002
  private readonly HKEY_CURRENT_USER = 0x80000001
  private readonly ERROR_SUCCESS = 0
  private readonly WM_CLOSE = 0x0010
  private readonly PROCESS_ALL_ACCESS = 0x1F0FFF

  // Memory scanning APIs
  private VirtualQueryEx: any = null
  private ReadProcessMemory: any = null
  private MEMORY_BASIC_INFORMATION: any = null

  private getDllPath(): string {
    const isPackaged = typeof app !== 'undefined' && app ? app.isPackaged : false
    const candidates: string[] = []

    if (isPackaged) {
      candidates.push(join(process.resourcesPath, 'resources', 'wx_key.dll'))
      candidates.push(join(process.resourcesPath, 'wx_key.dll'))
    } else {
      candidates.push(join(process.cwd(), 'resources', 'wx_key.dll'))
    }

    for (const path of candidates) {
      if (existsSync(path)) return path
    }
    return candidates[0]
  }

  private localizeNetworkDll(originalPath: string): string {
    try {
      const tempDir = join(os.tmpdir(), 'wechat_reader_dll')
      if (!existsSync(tempDir)) mkdirSync(tempDir, { recursive: true })
      const localPath = join(tempDir, 'wx_key.dll')
      if (!existsSync(localPath)) copyFileSync(originalPath, localPath)
      return localPath
    } catch {
      return originalPath
    }
  }

  private ensureLoaded(): boolean {
    if (this.initialized) return true
    try {
      this.koffi = require('koffi')
      let dllPath = this.getDllPath()
      if (!existsSync(dllPath)) return false
      if (dllPath.startsWith('\\\\')) dllPath = this.localizeNetworkDll(dllPath)

      this.lib = this.koffi.load(dllPath)
      this.initHook = this.lib.func('bool InitializeHook(uint32 targetPid)')
      this.pollKeyData = this.lib.func('bool PollKeyData(_Out_ char *keyBuffer, int bufferSize)')
      this.getStatusMessage = this.lib.func('bool GetStatusMessage(_Out_ char *msgBuffer, int bufferSize, _Out_ int *outLevel)')
      this.cleanupHook = this.lib.func('bool CleanupHook()')
      this.getLastErrorMsg = this.lib.func('const char* GetLastErrorMsg()')
      this.initialized = true
      return true
    } catch (e) {
      console.error('Load wx_key.dll failed:', e)
      return false
    }
  }

  private ensureKernel32(): boolean {
    if (this.kernel32) return true
    try {
      this.koffi = require('koffi')
      this.kernel32 = this.koffi.load('kernel32.dll')

      const HANDLE = this.koffi.pointer('HANDLE', this.koffi.opaque())
      this.MEMORY_BASIC_INFORMATION = this.koffi.struct('MEMORY_BASIC_INFORMATION', {
        BaseAddress: 'uint64',
        AllocationBase: 'uint64',
        AllocationProtect: 'uint32',
        RegionSize: 'uint64',
        State: 'uint32',
        Protect: 'uint32',
        Type: 'uint32'
      })

      this.OpenProcess = this.kernel32.func('OpenProcess', 'HANDLE', ['uint32', 'bool', 'uint32'])
      this.CloseHandle = this.kernel32.func('CloseHandle', 'bool', ['HANDLE'])
      this.QueryFullProcessImageNameW = this.kernel32.func('QueryFullProcessImageNameW', 'bool', ['HANDLE', 'uint32', this.koffi.out('uint16*'), this.koffi.out('uint32*')])
      this.VirtualQueryEx = this.kernel32.func('VirtualQueryEx', 'uint64', ['HANDLE', 'uint64', this.koffi.out(this.koffi.pointer(this.MEMORY_BASIC_INFORMATION)), 'uint64'])
      this.ReadProcessMemory = this.kernel32.func('ReadProcessMemory', 'bool', ['HANDLE', 'uint64', 'void*', 'uint64', this.koffi.out(this.koffi.pointer('uint64'))])
      return true
    } catch { return false }
  }

  private ensureUser32(): boolean {
    if (this.user32) return true
    try {
      this.koffi = require('koffi')
      this.user32 = this.koffi.load('user32.dll')
      const WNDENUMPROC = this.koffi.proto('bool __stdcall (void *hWnd, intptr_t lParam)')
      this.WNDENUMPROC_PTR = this.koffi.pointer(WNDENUMPROC)
      this.EnumWindows = this.user32.func('EnumWindows', 'bool', [this.WNDENUMPROC_PTR, 'intptr_t'])
      this.PostMessageW = this.user32.func('PostMessageW', 'bool', ['void*', 'uint32', 'uintptr_t', 'intptr_t'])
      this.GetWindowTextW = this.user32.func('GetWindowTextW', 'int', ['void*', this.koffi.out('uint16*'), 'int'])
      this.GetWindowTextLengthW = this.user32.func('GetWindowTextLengthW', 'int', ['void*'])
      this.GetWindowThreadProcessId = this.user32.func('GetWindowThreadProcessId', 'uint32', ['void*', this.koffi.out('uint32*')])
      this.IsWindowVisible = this.user32.func('IsWindowVisible', 'bool', ['void*'])
      return true
    } catch { return false }
  }

  private ensureAdvapi32(): boolean {
    if (this.advapi32) return true
    try {
      this.koffi = require('koffi')
      this.advapi32 = this.koffi.load('advapi32.dll')
      const HKEY = this.koffi.alias('HKEY', 'intptr_t')
      const HKEY_PTR = this.koffi.pointer(HKEY)
      this.RegOpenKeyExW = this.advapi32.func('RegOpenKeyExW', 'long', [HKEY, 'uint16*', 'uint32', 'uint32', this.koffi.out(HKEY_PTR)])
      this.RegQueryValueExW = this.advapi32.func('RegQueryValueExW', 'long', [HKEY, 'uint16*', 'uint32*', this.koffi.out('uint32*'), this.koffi.out('uint8*'), this.koffi.out('uint32*')])
      this.RegCloseKey = this.advapi32.func('RegCloseKey', 'long', [HKEY])
      return true
    } catch { return false }
  }

  private decodeUtf8(buf: Buffer): string {
    const nullIdx = buf.indexOf(0)
    return buf.toString('utf8', 0, nullIdx > -1 ? nullIdx : undefined).trim()
  }

  private decodeCString(ptr: any): string {
    try {
      if (typeof ptr === 'string') return ptr
      return this.koffi.decode(ptr, 'char', -1)
    } catch { return '' }
  }

  private readRegistryString(rootKey: number, subKey: string, valueName: string): string | null {
    if (!this.ensureAdvapi32()) return null
    const subKeyBuf = Buffer.from(subKey + '\0', 'ucs2')
    const valueNameBuf = valueName ? Buffer.from(valueName + '\0', 'ucs2') : null
    const phkResult = Buffer.alloc(8)
    if (this.RegOpenKeyExW(rootKey, subKeyBuf, 0, this.KEY_READ, phkResult) !== this.ERROR_SUCCESS) return null
    const hKey = this.koffi.decode(phkResult, 'uintptr_t')
    try {
      const lpcbData = Buffer.alloc(4)
      let ret = this.RegQueryValueExW(hKey, valueNameBuf, null, null, null, lpcbData)
      if (ret !== this.ERROR_SUCCESS) return null
      const size = lpcbData.readUInt32LE(0)
      if (size === 0) return null
      const dataBuf = Buffer.alloc(size)
      ret = this.RegQueryValueExW(hKey, valueNameBuf, null, null, dataBuf, lpcbData)
      if (ret !== this.ERROR_SUCCESS) return null
      let str = dataBuf.toString('ucs2')
      if (str.endsWith('\0')) str = str.slice(0, -1)
      return str
    } finally {
      this.RegCloseKey(hKey)
    }
  }

  private async getProcessExecutablePath(pid: number): Promise<string | null> {
    if (!this.ensureKernel32()) return null
    const hProcess = this.OpenProcess(0x1000, false, pid)
    if (!hProcess) return null
    try {
      const sizeBuf = Buffer.alloc(4)
      sizeBuf.writeUInt32LE(1024, 0)
      const pathBuf = Buffer.alloc(2048)
      if (this.QueryFullProcessImageNameW(hProcess, 0, pathBuf, sizeBuf)) {
        const len = sizeBuf.readUInt32LE(0)
        return pathBuf.toString('ucs2', 0, len * 2)
      }
      return null
    } finally {
      this.CloseHandle(hProcess)
    }
  }

  private async findPidByImageName(imageName: string): Promise<number | null> {
    try {
      const { stdout } = await execFileAsync('tasklist', ['/FI', `IMAGENAME eq ${imageName}`, '/FO', 'CSV', '/NH'])
      const lines = stdout.split(/\r?\n/).filter(Boolean)
      for (const line of lines) {
        if (line.startsWith('INFO:')) continue
        const parts = line.split('","').map(p => p.replace(/^"|"$/g, ''))
        if (parts[0]?.toLowerCase() === imageName.toLowerCase()) {
          const pid = Number(parts[1])
          if (!Number.isNaN(pid)) return pid
        }
      }
      return null
    } catch { return null }
  }

  private async findWeChatPid(): Promise<number | null> {
    for (const name of ['Weixin.exe', 'WeChat.exe']) {
      const pid = await this.findPidByImageName(name)
      if (pid) return pid
    }
    return await this.waitForWeChatWindow(5000)
  }

  private async findWeChatInstallPath(): Promise<string | null> {
    // Try running process first
    const pid = await this.findWeChatPid()
    if (pid) {
      const runPath = await this.getProcessExecutablePath(pid)
      if (runPath && existsSync(runPath)) return runPath
    }

    // Registry
    const tencentKeys = ['Software\\Tencent\\WeChat', 'Software\\Tencent\\Weixin']
    for (const root of [this.HKEY_LOCAL_MACHINE, this.HKEY_CURRENT_USER]) {
      for (const key of tencentKeys) {
        const path = this.readRegistryString(root, key, 'InstallPath')
        if (path) {
          if (existsSync(join(path, 'Weixin.exe'))) return join(path, 'Weixin.exe')
          if (existsSync(join(path, 'WeChat.exe'))) return join(path, 'WeChat.exe')
        }
      }
    }

    // Common paths
    for (const drive of ['C', 'D', 'E']) {
      for (const p of ['Program Files\\Tencent\\WeChat\\WeChat.exe', 'Program Files\\Tencent\\Weixin\\Weixin.exe']) {
        const full = join(drive + ':\\', p)
        if (existsSync(full)) return full
      }
    }
    return null
  }

  private getWindowTitle(hWnd: any): string {
    const len = this.GetWindowTextLengthW(hWnd)
    if (len === 0) return ''
    const buf = Buffer.alloc((len + 1) * 2)
    this.GetWindowTextW(hWnd, buf, len + 1)
    return buf.toString('ucs2', 0, len * 2)
  }

  private isWeChatWindowTitle(title: string): boolean {
    const t = title.trim().toLowerCase()
    return t === '微信' || t === 'wechat' || t === 'weixin'
  }

  private async waitForWeChatWindow(timeoutMs = 25000): Promise<number | null> {
    if (!this.ensureUser32()) return null
    const start = Date.now()
    while (Date.now() - start < timeoutMs) {
      let foundPid: number | null = null
      const cb = this.koffi.register((hWnd: any) => {
        if (!this.IsWindowVisible(hWnd)) return true
        const title = this.getWindowTitle(hWnd)
        if (!this.isWeChatWindowTitle(title)) return true
        const pidBuf = Buffer.alloc(4)
        this.GetWindowThreadProcessId(hWnd, pidBuf)
        const pid = pidBuf.readUInt32LE(0)
        if (pid) { foundPid = pid; return false }
        return true
      }, this.WNDENUMPROC_PTR)
      this.EnumWindows(cb, 0)
      this.koffi.unregister(cb)
      if (foundPid) return foundPid
      await new Promise(r => setTimeout(r, 500))
    }
    return null
  }

  private async closeWeChatWindows(): Promise<boolean> {
    if (!this.ensureUser32()) return false
    let requested = false
    const cb = this.koffi.register((hWnd: any) => {
      if (!this.IsWindowVisible(hWnd)) return true
      const title = this.getWindowTitle(hWnd)
      if (!this.isWeChatWindowTitle(title)) return true
      requested = true
      try { this.PostMessageW(hWnd, this.WM_CLOSE, 0, 0) } catch { }
      return true
    }, this.WNDENUMPROC_PTR)
    this.EnumWindows(cb, 0)
    this.koffi.unregister(cb)
    return requested
  }

  private async waitForWeChatExit(timeoutMs = 8000): Promise<boolean> {
    const start = Date.now()
    while (Date.now() - start < timeoutMs) {
      const p1 = await this.findPidByImageName('Weixin.exe')
      const p2 = await this.findPidByImageName('WeChat.exe')
      if (!p1 && !p2) return true
      await new Promise(r => setTimeout(r, 400))
    }
    return false
  }

  private async killWeChatProcesses(): Promise<boolean> {
    await this.closeWeChatWindows()
    if (await this.waitForWeChatExit(1500)) return true
    try {
      await execFileAsync('taskkill', ['/F', '/T', '/IM', 'Weixin.exe'])
      await execFileAsync('taskkill', ['/F', '/T', '/IM', 'WeChat.exe'])
    } catch { }
    return await this.waitForWeChatExit(5000)
  }

  async autoGetDbKey(timeoutMs = 60000, onStatus?: (msg: string, level: number) => void): Promise<DbKeyResult> {
    if (process.platform !== 'win32') return { success: false, error: 'Windows only' }
    if (!this.ensureLoaded()) return { success: false, error: 'wx_key.dll not loaded' }
    if (!this.ensureKernel32()) return { success: false, error: 'Kernel32 init failed' }

    const logs: string[] = []

    onStatus?.('Locating WeChat...', 0)
    const wechatPath = await this.findWeChatInstallPath()
    if (!wechatPath) return { success: false, error: 'WeChat not found' }

    onStatus?.('Closing WeChat...', 0)
    if (!await this.killWeChatProcesses()) return { success: false, error: 'Cannot close WeChat' }

    onStatus?.('Starting WeChat...', 0)
    const sub = spawn(wechatPath, { detached: true, stdio: 'ignore', cwd: dirname(wechatPath) })
    sub.unref()

    onStatus?.('Waiting for WeChat window...', 0)
    const pid = await this.waitForWeChatWindow()
    if (!pid) return { success: false, error: 'WeChat window not detected' }

    onStatus?.(`Detected WeChat (PID: ${pid})`, 0)
    await new Promise(r => setTimeout(r, 2000))

    const ok = this.initHook(pid)
    if (!ok) {
      const error = this.getLastErrorMsg ? this.decodeCString(this.getLastErrorMsg()) : ''
      if (error.includes('0xC0000022') || error.includes('ACCESS_DENIED')) {
        return { success: false, error: 'Permission denied. Run as administrator.' }
      }
      return { success: false, error: error || 'Hook init failed' }
    }

    const keyBuffer = Buffer.alloc(128)
    const start = Date.now()

    try {
      while (Date.now() - start < timeoutMs) {
        if (this.pollKeyData(keyBuffer, keyBuffer.length)) {
          const key = this.decodeUtf8(keyBuffer)
          if (key.length === 64) {
            onStatus?.('Key obtained!', 1)
            return { success: true, key, logs }
          }
        }
        for (let i = 0; i < 5; i++) {
          const statusBuf = Buffer.alloc(256)
          const levelOut = [0]
          if (!this.getStatusMessage(statusBuf, statusBuf.length, levelOut)) break
          const msg = this.decodeUtf8(statusBuf)
          if (msg) { logs.push(msg); onStatus?.(msg, levelOut[0] ?? 0) }
        }
        await new Promise(r => setTimeout(r, 120))
      }
    } finally {
      try { this.cleanupHook() } catch { }
    }

    return { success: false, error: 'Timeout', logs }
  }

  // --- Image Key Methods ---

  private isAccountDir(dirPath: string): boolean {
    return (
      existsSync(join(dirPath, 'db_storage')) ||
      existsSync(join(dirPath, 'FileStorage', 'Image')) ||
      existsSync(join(dirPath, 'FileStorage', 'Image2'))
    )
  }

  private isPotentialAccountName(name: string): boolean {
    const lower = name.toLowerCase()
    if (lower.startsWith('all') || lower.startsWith('applet') || lower.startsWith('backup') || lower.startsWith('wmpf')) {
      return false
    }
    if (lower.startsWith('wxid_')) return true
    if (/^\d+$/.test(name) && name.length >= 6) return true
    return true
  }

  private listAccountDirs(rootDir: string): string[] {
    try {
      const entries = readdirSync(rootDir)
      const high: string[] = []
      const low: string[] = []
      for (const entry of entries) {
        const fullPath = join(rootDir, entry)
        try {
          if (!statSync(fullPath).isDirectory()) continue
        } catch { continue }

        if (!this.isPotentialAccountName(entry)) continue

        if (this.isAccountDir(fullPath)) {
          high.push(fullPath)
        } else {
          low.push(fullPath)
        }
      }
      return high.length ? high.sort() : low.sort()
    } catch { return [] }
  }

  private normalizeExistingDir(inputPath: string): string | null {
    const trimmed = inputPath.replace(/[\\\\/]+$/, '')
    if (!existsSync(trimmed)) return null
    try {
      const stats = statSync(trimmed)
      if (stats.isFile()) return dirname(trimmed)
    } catch { return null }
    return trimmed
  }

  private resolveAccountDirFromPath(inputPath: string): string | null {
    const normalized = this.normalizeExistingDir(inputPath)
    if (!normalized) return null

    if (this.isAccountDir(normalized)) return normalized

    const lower = normalized.toLowerCase()
    if (lower.endsWith('db_storage') || lower.endsWith('filestorage') || lower.endsWith('image') || lower.endsWith('image2')) {
      const parent = dirname(normalized)
      if (this.isAccountDir(parent)) return parent
      const grandParent = dirname(parent)
      if (this.isAccountDir(grandParent)) return grandParent
    }

    const candidates = this.listAccountDirs(normalized)
    if (candidates.length) return candidates[0]
    return null
  }

  private resolveAccountDir(manualDir?: string): string | null {
    if (manualDir) {
      const resolved = this.resolveAccountDirFromPath(manualDir)
      if (resolved) return resolved
    }

    // Windows路径
    if (process.platform === 'win32') {
      const userProfile = process.env.USERPROFILE
      if (!userProfile) return null
      const roots = [
        join(userProfile, 'Documents', 'xwechat_files'),
        join(userProfile, 'Documents', 'WeChat Files')
      ]
      for (const root of roots) {
        if (!existsSync(root)) continue
        const candidates = this.listAccountDirs(root)
        if (candidates.length) return candidates[0]
      }
    }
    
    // Mac路径
    if (process.platform === 'darwin') {
      const home = process.env.HOME
      if (!home) return null
      const roots = [
        // 新版微信（沙盒模式）
        join(home, 'Library', 'Containers', 'com.tencent.xinWeChat', 
             'Data', 'Library', 'Application Support', 'com.tencent.xinWeChat'),
        // 旧版微信（非沙盒）
        join(home, 'Library', 'Application Support', 'com.tencent.xinWeChat')
      ]
      for (const root of roots) {
        if (!existsSync(root)) continue
        // Mac版微信数据格式不同，直接检查子目录
        const candidates = this.listMacAccountDirs(root)
        if (candidates.length) return candidates[0]
      }
    }
    
    return null
  }

  /**
   * Mac版微信账号目录查找
   */
  private listMacAccountDirs(rootDir: string): string[] {
    try {
      const entries = readdirSync(rootDir)
      const accountDirs: string[] = []
      
      for (const entry of entries) {
        const fullPath = join(rootDir, entry)
        try {
          if (!statSync(fullPath).isDirectory()) continue
        } catch { continue }

        // Mac版微信以微信版本号为目录名（如：2.0b4.0.9）
        // 我们需要进入这些目录查找账号数据
        if (/^\d+\.\d+/.test(entry)) {
          // 检查该版本目录下是否有账号数据
          const subEntries = readdirSync(fullPath)
          for (const subEntry of subEntries) {
            const subPath = join(fullPath, subEntry)
            try {
              if (!statSync(subPath).isDirectory()) continue
            } catch { continue }
            
            // 检查是否是账号目录（通常以wxid_开头或纯数字）
            if (this.isPotentialAccountName(subEntry)) {
              // 检查是否包含图片存储
              if (this.isAccountDir(subPath)) {
                accountDirs.push(subPath)
              }
            }
          }
        }
      }
      
      return accountDirs.sort()
    } catch { return [] }
  }

  private findTemplateDatFiles(rootDir: string): string[] {
    const files: string[] = []
    const stack = [rootDir]
    const maxFiles = 32
    while (stack.length && files.length < maxFiles) {
      const dir = stack.pop() as string
      let entries: string[]
      try { entries = readdirSync(dir) } catch { continue }
      for (const entry of entries) {
        const fullPath = join(dir, entry)
        let stats: any
        try { stats = statSync(fullPath) } catch { continue }
        if (stats.isDirectory()) {
          stack.push(fullPath)
        } else if (entry.endsWith('_t.dat')) {
          files.push(fullPath)
          if (files.length >= maxFiles) break
        }
      }
    }

    if (!files.length) return []
    const dateReg = /(\d{4}-\d{2})/
    files.sort((a, b) => {
      const ma = a.match(dateReg)?.[1]
      const mb = b.match(dateReg)?.[1]
      if (ma && mb) return mb.localeCompare(ma)
      return 0
    })
    return files.slice(0, 16)
  }

  private getXorKey(templateFiles: string[]): number | null {
    const counts = new Map<number, number>()
    const tailSignatures = [
      Buffer.from([0xFF, 0xD9]),                                          // JPEG
      Buffer.from([0x49, 0x45, 0x4E, 0x44, 0xAE, 0x42, 0x60, 0x82])       // PNG
    ]
    for (const file of templateFiles) {
      try {
        const bytes = readFileSync(file)
        for (const signature of tailSignatures) {
          if (bytes.length < signature.length) continue
          const tail = bytes.subarray(bytes.length - signature.length)
          const xorKey = tail[0] ^ signature[0]
          let valid = true
          for (let i = 1; i < signature.length; i++) {
            if ((tail[i] ^ xorKey) !== signature[i]) { valid = false; break }
          }
          if (valid) counts.set(xorKey, (counts.get(xorKey) ?? 0) + 1)
        }
      } catch { }
    }
    if (!counts.size) return null
    let bestKey: number | null = null
    let bestCount = 0
    for (const [key, count] of counts) {
      if (count > bestCount) { bestCount = count; bestKey = key }
    }
    return bestKey
  }

  private getCiphertextFromTemplate(templateFiles: string[]): Buffer | null {
    for (const file of templateFiles) {
      try {
        const bytes = readFileSync(file)
        if (bytes.length < 0x1f) continue
        // V2 template header: 07 08 56 32 08 07
        if (bytes[0] === 0x07 && bytes[1] === 0x08 && bytes[2] === 0x56 &&
            bytes[3] === 0x32 && bytes[4] === 0x08 && bytes[5] === 0x07) {
          return bytes.subarray(0x0f, 0x1f)
        }
      } catch { }
    }
    return null
  }

  private isAlphaNumLower(byte: number): boolean {
    return (byte >= 0x61 && byte <= 0x7a) || (byte >= 0x30 && byte <= 0x39)
  }

  private verifyKey(ciphertext: Buffer, keyBytes: Buffer): boolean {
    try {
      const key = keyBytes.subarray(0, 16)
      const decipher = crypto.createDecipheriv('aes-128-ecb', key, null)
      decipher.setAutoPadding(false)
      const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()])
      const isJpeg = decrypted.length >= 3 && decrypted[0] === 0xff && decrypted[1] === 0xd8 && decrypted[2] === 0xff
      const isPng = decrypted.length >= 8 &&
        decrypted[0] === 0x89 && decrypted[1] === 0x50 && decrypted[2] === 0x4e && decrypted[3] === 0x47 &&
        decrypted[4] === 0x0d && decrypted[5] === 0x0a && decrypted[6] === 0x1a && decrypted[7] === 0x0a
      return isJpeg || isPng
    } catch { return false }
  }

  private getMemoryRegions(hProcess: any): Array<[number, number]> {
    const regions: Array<[number, number]> = []
    const MEM_COMMIT = 0x1000
    const MEM_PRIVATE = 0x20000
    const PAGE_NOACCESS = 0x01
    const PAGE_GUARD = 0x100

    let address = 0
    const maxAddress = 0x7fffffffffff
    while (address >= 0 && address < maxAddress) {
      const info: any = {}
      const result = this.VirtualQueryEx(hProcess, address, info, this.koffi.sizeof(this.MEMORY_BASIC_INFORMATION))
      if (!result) break

      const state = info.State
      const protect = info.Protect
      const type = info.Type
      const regionSize = Number(info.RegionSize)
      if (state === MEM_COMMIT && type === MEM_PRIVATE && (protect & PAGE_NOACCESS) === 0 && (protect & PAGE_GUARD) === 0) {
        regions.push([Number(info.BaseAddress), regionSize])
      }

      const nextAddress = address + regionSize
      if (nextAddress <= address) break
      address = nextAddress
    }
    return regions
  }

  private readProcessMemory(hProcess: any, address: number, size: number): Buffer | null {
    const buffer = Buffer.alloc(size)
    const bytesRead = [0]
    const ok = this.ReadProcessMemory(hProcess, address, buffer, size, bytesRead)
    if (!ok || bytesRead[0] === 0) return null
    return buffer.subarray(0, bytesRead[0])
  }

  private async getAesKeyFromMemory(
    pid: number,
    ciphertext: Buffer,
    onProgress?: (current: number, total: number, message: string) => void
  ): Promise<string | null> {
    if (!this.ensureKernel32()) return null
    const hProcess = this.OpenProcess(this.PROCESS_ALL_ACCESS, false, pid)
    if (!hProcess) return null

    try {
      const allRegions = this.getMemoryRegions(hProcess)
      const totalRegions = allRegions.length
      let scannedCount = 0

      for (const [baseAddress, regionSize] of allRegions) {
        // Skip large regions (> 100MB)
        if (regionSize > 100 * 1024 * 1024) continue

        scannedCount++
        if (scannedCount % 10 === 0) {
          onProgress?.(scannedCount, totalRegions, `正在扫描微信内存...`)
          await new Promise(resolve => setImmediate(resolve))
        }

        const memory = this.readProcessMemory(hProcess, baseAddress, regionSize)
        if (!memory) continue

        // Search for 32-byte lowercase alphanumeric sequences
        for (let i = 0; i < memory.length - 34; i++) {
          if (this.isAlphaNumLower(memory[i])) continue

          let valid = true
          for (let j = 1; j <= 32; j++) {
            if (!this.isAlphaNumLower(memory[i + j])) { valid = false; break }
          }
          if (!valid) continue

          if (i + 33 < memory.length && this.isAlphaNumLower(memory[i + 33])) continue

          const keyBytes = memory.subarray(i + 1, i + 33)
          if (this.verifyKey(ciphertext, keyBytes)) {
            return keyBytes.toString('ascii')
          }
        }
      }
      return null
    } finally {
      try { this.CloseHandle(hProcess) } catch { }
    }
  }

  async autoGetImageKey(
    manualDir?: string,
    onProgress?: (message: string) => void
  ): Promise<ImageKeyResult> {
    if (process.platform !== 'win32') return { success: false, error: '仅支持 Windows' }
    if (!this.ensureKernel32()) return { success: false, error: '初始化系统 API 失败' }

    onProgress?.('正在定位微信账号目录...')
    const accountDir = this.resolveAccountDir(manualDir)
    if (!accountDir) return { success: false, error: '未找到微信账号目录' }

    onProgress?.('正在收集模板文件...')
    const templateFiles = this.findTemplateDatFiles(accountDir)
    if (!templateFiles.length) return { success: false, error: '未找到模板文件' }

    onProgress?.('正在计算 XOR 密钥...')
    const xorKey = this.getXorKey(templateFiles)
    if (xorKey == null) return { success: false, error: '无法计算 XOR 密钥' }

    onProgress?.('正在读取加密模板数据...')
    const ciphertext = this.getCiphertextFromTemplate(templateFiles)
    if (!ciphertext) return { success: false, error: '无法读取加密模板数据' }

    const pid = await this.findWeChatPid()
    if (!pid) return { success: false, error: '未检测到微信进程，请先打开微信' }

    onProgress?.('正在扫描内存获取 AES 密钥...')
    const aesKey = await this.getAesKeyFromMemory(pid, ciphertext, (current, total, msg) => {
      onProgress?.(`${msg} (${current}/${total})`)
    })
    if (!aesKey) {
      return { success: false, error: '未能从内存中获取 AES 密钥，请在微信中打开几张图片后重试' }
    }

    return { success: true, xorKey, aesKey: aesKey.slice(0, 16) }
  }
}

export const keyService = new KeyService()
