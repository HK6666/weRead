import { join, dirname } from 'path'
import { existsSync, readdirSync, statSync } from 'fs'
import { XMLParser } from 'fast-xml-parser'
import { isWindows, getUnsupportedMessage } from './platform'

export class WcdbCore {
  private resourcesPath: string | null = null
  private lib: any = null
  private koffi: any = null
  private initialized = false
  private handle: number | null = null
  private currentPath: string | null = null
  private currentKey: string | null = null
  private currentWxid: string | null = null
  private xmlParser = new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: '@_',
    parseAttributeValue: true
  })

  // FFI Functions
  private wcdbInitProtection: any = null
  private wcdbInit: any = null
  private wcdbShutdown: any = null
  private wcdbOpenAccount: any = null
  private wcdbCloseAccount: any = null
  private wcdbSetMyWxid: any = null
  private wcdbFreeString: any = null
  private wcdbGetSessions: any = null
  private wcdbGetMessages: any = null
  private wcdbGetMessageCount: any = null
  private wcdbGetDisplayNames: any = null
  private wcdbGetAvatarUrls: any = null
  private wcdbGetContact: any = null
  private wcdbGetGroupMembers: any = null
  private wcdbGetVoiceData: any = null
  private wcdbExecQuery: any = null

  setPaths(resourcesPath: string): void {
    this.resourcesPath = resourcesPath
  }

  private getDllPath(): string {
    const isPackaged = typeof process['resourcesPath'] !== 'undefined'
    const resourcesPath = isPackaged ? process.resourcesPath : join(process.cwd(), 'resources')

    const candidates = [
      this.resourcesPath ? join(this.resourcesPath, 'wcdb_api.dll') : null,
      join(resourcesPath, 'resources', 'wcdb_api.dll'),
      join(resourcesPath, 'wcdb_api.dll'),
      join(process.cwd(), 'resources', 'wcdb_api.dll')
    ].filter(Boolean) as string[]

    for (const path of candidates) {
      if (existsSync(path)) return path
    }
    return candidates[0] || 'wcdb_api.dll'
  }

  private findSessionDb(dir: string, depth = 0): string | null {
    if (depth > 5) return null
    try {
      const entries = readdirSync(dir)
      for (const entry of entries) {
        if (entry.toLowerCase() === 'session.db') {
          const fullPath = join(dir, entry)
          if (statSync(fullPath).isFile()) return fullPath
        }
      }
      for (const entry of entries) {
        const fullPath = join(dir, entry)
        try {
          if (statSync(fullPath).isDirectory()) {
            const found = this.findSessionDb(fullPath, depth + 1)
            if (found) return found
          }
        } catch { }
      }
    } catch { }
    return null
  }

  private resolveDbStoragePath(basePath: string, wxid: string): string | null {
    if (!basePath) return null
    const normalized = basePath.replace(/[\\\\/]+$/, '')

    if (normalized.toLowerCase().endsWith('db_storage') && existsSync(normalized)) {
      return normalized
    }

    const direct = join(normalized, 'db_storage')
    if (existsSync(direct)) return direct

    if (wxid) {
      const viaWxid = join(normalized, wxid, 'db_storage')
      if (existsSync(viaWxid)) return viaWxid

      try {
        const entries = readdirSync(normalized)
        const lowerWxid = wxid.toLowerCase()
        for (const entry of entries) {
          const lowerEntry = entry.toLowerCase()
          if (lowerEntry === lowerWxid || lowerEntry.startsWith(`${lowerWxid}_`)) {
            const candidate = join(normalized, entry, 'db_storage')
            if (existsSync(candidate)) return candidate
          }
        }
      } catch { }
    }
    return null
  }

  async initialize(): Promise<boolean> {
    if (this.initialized) return true

    // 检查平台支持
    if (!isWindows) {
      console.error(getUnsupportedMessage('dbDecryption'))
      return false
    }

    try {
      this.koffi = require('koffi')
      const dllPath = this.getDllPath()

      if (!existsSync(dllPath)) {
        console.error('WCDB DLL not found:', dllPath)
        return false
      }

      // Preload dependencies
      const dllDir = dirname(dllPath)
      const wcdbCorePath = join(dllDir, 'WCDB.dll')
      if (existsSync(wcdbCorePath)) {
        try { this.koffi.load(wcdbCorePath) } catch { }
      }
      const sdl2Path = join(dllDir, 'SDL2.dll')
      if (existsSync(sdl2Path)) {
        try { this.koffi.load(sdl2Path) } catch { }
      }

      this.lib = this.koffi.load(dllPath)

      // InitProtection
      try {
        this.wcdbInitProtection = this.lib.func('bool InitProtection(const char* resourcePath)')
        this.wcdbInitProtection(dllDir)
      } catch { }

      // Define FFI functions
      this.wcdbInit = this.lib.func('int32 wcdb_init()')
      this.wcdbShutdown = this.lib.func('int32 wcdb_shutdown()')
      this.wcdbOpenAccount = this.lib.func('int32 wcdb_open_account(const char* path, const char* key, _Out_ int64* handle)')
      this.wcdbCloseAccount = this.lib.func('int32 wcdb_close_account(int64 handle)')
      this.wcdbFreeString = this.lib.func('void wcdb_free_string(void* ptr)')
      this.wcdbGetSessions = this.lib.func('int32 wcdb_get_sessions(int64 handle, _Out_ void** outJson)')
      this.wcdbGetMessages = this.lib.func('int32 wcdb_get_messages(int64 handle, const char* username, int32 limit, int32 offset, _Out_ void** outJson)')
      this.wcdbGetMessageCount = this.lib.func('int32 wcdb_get_message_count(int64 handle, const char* username, _Out_ int32* outCount)')
      this.wcdbGetDisplayNames = this.lib.func('int32 wcdb_get_display_names(int64 handle, const char* usernamesJson, _Out_ void** outJson)')
      this.wcdbGetAvatarUrls = this.lib.func('int32 wcdb_get_avatar_urls(int64 handle, const char* usernamesJson, _Out_ void** outJson)')
      this.wcdbGetContact = this.lib.func('int32 wcdb_get_contact(int64 handle, const char* username, _Out_ void** outJson)')
      this.wcdbGetGroupMembers = this.lib.func('int32 wcdb_get_group_members(int64 handle, const char* chatroomId, _Out_ void** outJson)')

      try {
        this.wcdbSetMyWxid = this.lib.func('int32 wcdb_set_my_wxid(int64 handle, const char* wxid)')
      } catch { this.wcdbSetMyWxid = null }

      try {
        this.wcdbGetVoiceData = this.lib.func('int32 wcdb_get_voice_data(int64 handle, const char* sessionId, int32 createTime, int32 localId, int64 svrId, const char* candidatesJson, _Out_ void** outHex)')
      } catch { this.wcdbGetVoiceData = null }

      try {
        this.wcdbExecQuery = this.lib.func('int32 wcdb_exec_query(int64 handle, const char* kind, const char* path, const char* sql, _Out_ void** outJson)')
      } catch { this.wcdbExecQuery = null }

      const initResult = this.wcdbInit()
      if (initResult !== 0) {
        console.error('WCDB init failed:', initResult)
        return false
      }

      this.initialized = true
      return true
    } catch (e) {
      console.error('WCDB init error:', e)
      return false
    }
  }

  private decodeJsonPtr(outPtr: any): string | null {
    if (!outPtr) return null
    try {
      const jsonStr = this.koffi.decode(outPtr, 'char', -1)
      this.wcdbFreeString(outPtr)
      return jsonStr
    } catch (e) {
      try { this.wcdbFreeString(outPtr) } catch { }
      return null
    }
  }

  async testConnection(dbPath: string, hexKey: string, wxid: string): Promise<{ success: boolean; error?: string }> {
    try {
      if (!this.initialized) {
        const ok = await this.initialize()
        if (!ok) return { success: false, error: 'WCDB initialization failed' }
      }

      const dbStoragePath = this.resolveDbStoragePath(dbPath, wxid)
      if (!dbStoragePath || !existsSync(dbStoragePath)) {
        return { success: false, error: `Database directory not found: ${dbPath}` }
      }

      const sessionDbPath = this.findSessionDb(dbStoragePath)
      if (!sessionDbPath) {
        return { success: false, error: 'session.db not found' }
      }

      const handleOut = [0]
      const result = this.wcdbOpenAccount(sessionDbPath, hexKey, handleOut)

      if (result !== 0) {
        let errorMsg = 'Database open failed'
        if (result === -1) errorMsg = 'Invalid parameters'
        else if (result === -2) errorMsg = 'Invalid key'
        else if (result === -3) errorMsg = 'Database open failed'
        return { success: false, error: `${errorMsg} (code: ${result})` }
      }

      // Close test connection
      try {
        this.wcdbShutdown()
        this.initialized = false
      } catch { }

      return { success: true }
    } catch (e) {
      return { success: false, error: String(e) }
    }
  }

  async open(dbPath: string, hexKey: string, wxid: string): Promise<boolean> {
    try {
      if (!this.initialized) {
        const ok = await this.initialize()
        if (!ok) return false
      }

      if (this.handle !== null && this.currentPath === dbPath && this.currentKey === hexKey) {
        return true
      }

      if (this.handle !== null) {
        this.close()
        const ok = await this.initialize()
        if (!ok) return false
      }

      const dbStoragePath = this.resolveDbStoragePath(dbPath, wxid)
      if (!dbStoragePath || !existsSync(dbStoragePath)) return false

      const sessionDbPath = this.findSessionDb(dbStoragePath)
      if (!sessionDbPath) return false

      const handleOut = [0]
      const result = this.wcdbOpenAccount(sessionDbPath, hexKey, handleOut)
      if (result !== 0) return false

      this.handle = handleOut[0]
      this.currentPath = dbPath
      this.currentKey = hexKey
      this.currentWxid = wxid

      if (this.wcdbSetMyWxid && wxid) {
        try { this.wcdbSetMyWxid(this.handle, wxid) } catch { }
      }

      return true
    } catch (e) {
      console.error('Database open error:', e)
      return false
    }
  }

  close(): void {
    if (this.handle !== null || this.initialized) {
      try { this.wcdbShutdown() } catch { }
      this.handle = null
      this.currentPath = null
      this.currentKey = null
      this.currentWxid = null
      this.initialized = false
    }
  }

  isConnected(): boolean {
    return this.initialized && this.handle !== null
  }

  async getSessions(): Promise<{ success: boolean; sessions?: any[]; error?: string }> {
    if (!this.isConnected()) return { success: false, error: 'Not connected' }
    try {
      const outPtr = [null as any]
      const result = this.wcdbGetSessions(this.handle, outPtr)
      if (result !== 0 || !outPtr[0]) return { success: false, error: `Get sessions failed: ${result}` }
      const jsonStr = this.decodeJsonPtr(outPtr[0])
      if (!jsonStr) return { success: false, error: 'Parse sessions failed' }
      const rawSessions = JSON.parse(jsonStr)
      // Parse sessions to standard format
      const sessions = rawSessions.map((row: any) => this.parseSession(row))
      return { success: true, sessions }
    } catch (e) {
      return { success: false, error: String(e) }
    }
  }

  // Parse session to standard format
  private parseSession(row: any): any {
    return {
      username: this.getRowString(row, ['username', 'name', 'session_id', 'sessionId'], ''),
      type: this.getRowInt(row, ['type', 'session_type', 'sessionType'], 1),
      unreadCount: this.getRowInt(row, ['unread_count', 'unreadCount', 'unsyncCount', 'unsync_count'], 0),
      summary: this.getRowString(row, ['summary', 'last_message', 'lastMessage', 'digest'], ''),
      sortTimestamp: this.getRowInt(row, ['sort_timestamp', 'sortTimestamp', 'lastTime', 'last_time', 'time'], 0),
      lastMsgType: this.getRowInt(row, ['last_msg_type', 'lastMsgType', 'msgType', 'msg_type'], 1)
    }
  }

  async getMessages(sessionId: string, limit: number, offset: number): Promise<{ success: boolean; messages?: any[]; error?: string }> {
    if (!this.isConnected()) return { success: false, error: 'Not connected' }
    try {
      const outPtr = [null as any]
      const result = this.wcdbGetMessages(this.handle, sessionId, limit, offset, outPtr)
      if (result !== 0 || !outPtr[0]) return { success: false, error: `Get messages failed: ${result}` }
      const jsonStr = this.decodeJsonPtr(outPtr[0])
      if (!jsonStr) return { success: false, error: 'Parse messages failed' }
      const rawMessages = JSON.parse(jsonStr)
      // Parse messages to standard format
      const messages = rawMessages.map((row: any) => this.parseMessage(row))
      return { success: true, messages }
    } catch (e) {
      return { success: false, error: String(e) }
    }
  }

  // Helper to get field from row with multiple possible names
  private getRowField(row: Record<string, any>, keys: string[]): any {
    for (const key of keys) {
      if (row[key] !== undefined && row[key] !== null) return row[key]
    }
    // Try case-insensitive match
    const lowerMap = new Map<string, string>()
    for (const actual of Object.keys(row)) {
      lowerMap.set(actual.toLowerCase(), actual)
    }
    for (const key of keys) {
      const actual = lowerMap.get(key.toLowerCase())
      if (actual && row[actual] !== undefined && row[actual] !== null) {
        return row[actual]
      }
    }
    return undefined
  }

  private getRowInt(row: Record<string, any>, keys: string[], fallback = 0): number {
    const raw = this.getRowField(row, keys)
    if (raw === undefined || raw === null || raw === '') return fallback
    const parsed = typeof raw === 'number' ? raw : parseInt(String(raw), 10)
    return Number.isFinite(parsed) ? parsed : fallback
  }

  private getRowString(row: Record<string, any>, keys: string[], fallback = ''): string {
    const raw = this.getRowField(row, keys)
    if (raw === undefined || raw === null) return fallback
    return String(raw)
  }

  // Parse raw message row to standard format
  private parseMessage(row: any): any {
    const localType = this.getRowInt(row, ['local_type', 'localType', 'type', 'msg_type', 'msgType'], 1)
    const rawContent = this.getRowString(row, ['message_content', 'messageContent', 'content', 'msg_content', 'parsedContent'])

    const message: any = {
      localId: this.getRowInt(row, ['local_id', 'localId', 'msg_local_id', 'msg_id', 'id'], 0),
      serverId: this.getRowInt(row, ['server_id', 'serverId', 'msg_server_id'], 0),
      localType,
      createTime: this.getRowInt(row, ['create_time', 'createTime', 'msg_create_time', 'msg_time', 'time'], 0),
      isSend: this.getRowInt(row, ['computed_is_send', 'is_send', 'isSend'], 0),
      senderUsername: this.getRowString(row, ['sender_username', 'senderUsername', 'sender'], ''),
      rawContent,
      parsedContent: this.parseMessageContent(rawContent, localType)
    }

    // Parse image info
    if (localType === 3) {
      const imgInfo = this.parseImageInfo(rawContent)
      if (imgInfo.imageMd5) {
        message.imageMd5 = imgInfo.imageMd5
      }
      if (imgInfo.aesKey) {
        message.imageAesKey = imgInfo.aesKey
      }
      // Try to get imageDatName from packed_info_data field
      const imageDatName = this.parseImageDatNameFromRow(row)
      if (imageDatName) {
        message.imageDatName = imageDatName
      }
    }

    // Parse voice duration
    if (localType === 34) {
      message.voiceDuration = this.parseVoiceDuration(rawContent)
    }

    // Parse emoji info
    if (localType === 47) {
      const emojiInfo = this.parseEmojiInfo(rawContent)
      if (emojiInfo.cdnUrl) {
        message.emojiCdnUrl = emojiInfo.cdnUrl
      }
      if (emojiInfo.md5) {
        message.emojiMd5 = emojiInfo.md5
      }
    }

    return message
  }

  // Parse emoji info from content
  private parseEmojiInfo(content: string): { cdnUrl?: string; md5?: string } {
    if (!content) return {}

    try {
      // Try XML parsing first
      if (content.trim().startsWith('<')) {
        const xml = this.xmlParser.parse(content)
        const emoji = xml.msg?.emoji || xml.emoji
        if (emoji) {
          return {
            cdnUrl: emoji['@_cdnurl'],
            md5: emoji['@_md5']
          }
        }
      }

      // Fallback to regex
      const cdnUrlMatch = content.match(/cdnurl\s*=\s*"([^"]+)"/)
      const md5Match = content.match(/md5\s*=\s*"([^"]+)"/)

      return {
        cdnUrl: cdnUrlMatch?.[1],
        md5: md5Match?.[1]
      }
    } catch {
      return {}
    }
  }

  // Parse message content for display
  private parseMessageContent(content: string, localType: number): string {
    if (!content) return ''

    switch (localType) {
      case 1: // Text
        return content
      case 3: // Image
        return '[图片]'
      case 34: // Voice
        return '[语音]'
      case 43: // Video
        return '[视频]'
      case 47: // Emoji
        return '[表情]'
      case 49: // Link/File/App
        return this.parseLinkContent(content)
      case 10000:
      case 10002:
        return content // System message
      default:
        // Try to extract text from XML using parser
        if (content.trim().startsWith('<')) { // Optimization: only try if looks like XML
          try {
            // content is often wrapped in <msg> or just starts with specific tags
            // Ideally we wrap it in a root if missing, but fast-xml-parser handles some fragments
            // Let's rely on regex for simple content extraction to be safe efficiently, 
            // OR parse it if complex.
            // Existing regex: /<content>([^<]*)<\/content>/

            // Let's use parser for reliability on complex nested structures
            const xml = this.xmlParser.parse(content)
            // msg.appmsg.title ...
            if (xml.msg?.appmsg?.title) return xml.msg.appmsg.title
            if (xml.content) return String(xml.content)
          } catch { }
        }

        const textMatch = content.match(/<content>([^<]*)<\/content>/)
        if (textMatch) return textMatch[1]
        return content.length > 100 ? content.substring(0, 100) + '...' : content
    }
  }

  // Parse link/file content
  private parseLinkContent(content: string): string {
    try {
      if (content.trim().startsWith('<')) {
        const xml = this.xmlParser.parse(content)
        const appmsg = xml.msg?.appmsg || xml.appmsg
        if (appmsg) {
          if (appmsg.title) return String(appmsg.title)
          if (appmsg.des) return String(appmsg.des)
        }
      }

      const titleMatch = content.match(/<title>([^<]*)<\/title>/)
      if (titleMatch && titleMatch[1]) return titleMatch[1]
      const desMatch = content.match(/<des>([^<]*)<\/des>/)
      if (desMatch && desMatch[1]) return desMatch[1]
      return '[链接/文件]'
    } catch {
      return '[链接/文件]'
    }
  }

  // Parse image info from content
  private parseImageInfo(content: string): { imageMd5?: string; aesKey?: string } {
    try {
      const result: { imageMd5?: string; aesKey?: string } = {}

      if (content.trim().startsWith('<')) {
        try {
          const xml = this.xmlParser.parse(content)
          const img = xml.msg?.img || xml.img
          if (img) {
            if (img['@_md5']) result.imageMd5 = img['@_md5']
            if (img['@_aeskey']) result.aesKey = img['@_aeskey']
            if (result.imageMd5) return result
          }
        } catch { }
      }

      // Extract MD5
      const md5Match = content.match(/md5="([^"]+)"/) || content.match(/<md5>([^<]+)<\/md5>/)
      if (md5Match) {
        result.imageMd5 = md5Match[1]
      }

      // Extract AES key (for V2 encrypted images)
      const aesKeyMatch = content.match(/aeskey="([^"]+)"/) || content.match(/<aeskey>([^<]+)<\/aeskey>/)
      if (aesKeyMatch) {
        result.aesKey = aesKeyMatch[1]
      }

      return result
    } catch {
      return {}
    }
  }

  // Parse image dat name from packed_info_data field
  private parseImageDatNameFromRow(row: any): string | undefined {
    const packed = this.getRowField(row, [
      'packed_info_data',
      'packed_info',
      'packedInfoData',
      'packedInfo',
      'PackedInfoData',
      'PackedInfo',
      'WCDB_CT_packed_info_data',
      'WCDB_CT_packed_info'
    ])

    const buffer = this.decodePackedInfo(packed)
    if (!buffer || buffer.length === 0) return undefined

    // Extract printable characters
    const printable: number[] = []
    for (const byte of buffer) {
      if (byte >= 0x20 && byte <= 0x7e) {
        printable.push(byte)
      } else {
        printable.push(0x20) // Replace non-printable with space
      }
    }

    const text = Buffer.from(printable).toString('utf-8')

    // Look for .dat filename pattern (e.g., "abc123def456.t.dat" or "abc123def456.dat")
    const match = /([0-9a-fA-F]{8,})(?:\.t)?\.dat/.exec(text)
    if (match?.[1]) return match[1].toLowerCase()

    // Fallback: look for hex string that might be the filename
    const hexMatch = /([0-9a-fA-F]{16,})/.exec(text)
    return hexMatch?.[1]?.toLowerCase()
  }

  // Decode packed_info field to buffer
  private decodePackedInfo(raw: any): Buffer | null {
    if (!raw) return null
    if (Buffer.isBuffer(raw)) return raw
    if (raw instanceof Uint8Array) return Buffer.from(raw)
    if (Array.isArray(raw)) return Buffer.from(raw)

    if (typeof raw === 'string') {
      const trimmed = raw.trim()
      // Try hex decoding
      if (/^[a-fA-F0-9]+$/.test(trimmed) && trimmed.length % 2 === 0) {
        try {
          return Buffer.from(trimmed, 'hex')
        } catch { }
      }
      // Try base64 decoding
      try {
        return Buffer.from(trimmed, 'base64')
      } catch { }
    }

    // Handle object with data array
    if (typeof raw === 'object' && Array.isArray(raw.data)) {
      return Buffer.from(raw.data)
    }

    return null
  }

  // Parse voice duration from content
  private parseVoiceDuration(content: string): number {
    try {
      if (content.trim().startsWith('<')) {
        try {
          const xml = this.xmlParser.parse(content)
          const voice = xml.msg?.voicemsg || xml.voicemsg
          if (voice && voice['@_voicelength']) {
            return parseInt(voice['@_voicelength'], 10)
          }
        } catch { }
      }

      const durationMatch = content.match(/voicelength="(\d+)"/) || content.match(/<voicelength>(\d+)<\/voicelength>/)
      if (durationMatch) return parseInt(durationMatch[1], 10)
      return 0
    } catch {
      return 0
    }
  }

  async getMessageCount(sessionId: string): Promise<{ success: boolean; count?: number; error?: string }> {
    if (!this.isConnected()) return { success: false, error: 'Not connected' }
    try {
      const outCount = [0]
      const result = this.wcdbGetMessageCount(this.handle, sessionId, outCount)
      if (result !== 0) return { success: false, error: `Get count failed: ${result}` }
      return { success: true, count: outCount[0] }
    } catch (e) {
      return { success: false, error: String(e) }
    }
  }

  async getDisplayNames(usernames: string[]): Promise<{ success: boolean; map?: Record<string, string>; error?: string }> {
    if (!this.isConnected()) return { success: false, error: 'Not connected' }
    if (usernames.length === 0) return { success: true, map: {} }
    try {
      const outPtr = [null as any]
      const result = this.wcdbGetDisplayNames(this.handle, JSON.stringify(usernames), outPtr)
      if (result !== 0 || !outPtr[0]) return { success: false, error: `Get names failed: ${result}` }
      const jsonStr = this.decodeJsonPtr(outPtr[0])
      if (!jsonStr) return { success: false, error: 'Parse names failed' }
      return { success: true, map: JSON.parse(jsonStr) }
    } catch (e) {
      return { success: false, error: String(e) }
    }
  }

  async getAvatarUrls(usernames: string[]): Promise<{ success: boolean; map?: Record<string, string>; error?: string }> {
    if (!this.isConnected()) return { success: false, error: 'Not connected' }
    if (usernames.length === 0) return { success: true, map: {} }
    try {
      const outPtr = [null as any]
      const result = this.wcdbGetAvatarUrls(this.handle, JSON.stringify(usernames), outPtr)
      if (result !== 0 || !outPtr[0]) return { success: false, error: `Get avatars failed: ${result}` }
      const jsonStr = this.decodeJsonPtr(outPtr[0])
      if (!jsonStr) return { success: false, error: 'Parse avatars failed' }
      return { success: true, map: JSON.parse(jsonStr) }
    } catch (e) {
      return { success: false, error: String(e) }
    }
  }

  async getContact(username: string): Promise<{ success: boolean; contact?: any; error?: string }> {
    if (!this.isConnected()) return { success: false, error: 'Not connected' }
    try {
      const outPtr = [null as any]
      const result = this.wcdbGetContact(this.handle, username, outPtr)
      if (result !== 0 || !outPtr[0]) return { success: false, error: `Get contact failed: ${result}` }
      const jsonStr = this.decodeJsonPtr(outPtr[0])
      if (!jsonStr) return { success: false, error: 'Parse contact failed' }
      return { success: true, contact: JSON.parse(jsonStr) }
    } catch (e) {
      return { success: false, error: String(e) }
    }
  }

  async getGroupMembers(chatroomId: string): Promise<{ success: boolean; members?: any[]; error?: string }> {
    if (!this.isConnected()) return { success: false, error: 'Not connected' }
    try {
      const outPtr = [null as any]
      const result = this.wcdbGetGroupMembers(this.handle, chatroomId, outPtr)
      if (result !== 0 || !outPtr[0]) return { success: false, error: `Get members failed: ${result}` }
      const jsonStr = this.decodeJsonPtr(outPtr[0])
      if (!jsonStr) return { success: false, error: 'Parse members failed' }
      return { success: true, members: JSON.parse(jsonStr) }
    } catch (e) {
      return { success: false, error: String(e) }
    }
  }

  async getVoiceData(sessionId: string, createTime: number, localId: number, svrId: number | string): Promise<{ success: boolean; hex?: string; error?: string }> {
    if (!this.isConnected()) return { success: false, error: 'Not connected' }
    if (!this.wcdbGetVoiceData) return { success: false, error: 'Voice API not available' }
    try {
      const outPtr = [null as any]
      const result = this.wcdbGetVoiceData(this.handle, sessionId, createTime, localId, BigInt(svrId || 0), '[]', outPtr)
      if (result !== 0 || !outPtr[0]) return { success: false, error: `Get voice failed: ${result}` }
      const hex = this.decodeJsonPtr(outPtr[0])
      return { success: true, hex: hex || undefined }
    } catch (e) {
      return { success: false, error: String(e) }
    }
  }
}

export const wcdbCore = new WcdbCore()
