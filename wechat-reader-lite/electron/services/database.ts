import { join } from 'path'
import { existsSync } from 'fs'
import { wcdbCore } from './wcdbCore'
import { pureDbService, QueryResult, ConnectionResult } from './pureDbService'
import { isWindows, isMac, getPlatformCapabilities } from './platform'

export interface DatabaseConnectionOptions {
  dbPath: string
  hexKey: string
  wxid?: string
}

export interface DatabaseConnectionResult {
  success: boolean
  error?: string
  platform?: string
  method?: string
}

export interface DatabaseQueryResult {
  success: boolean
  data?: any[]
  error?: string
}

/**
 * 跨平台数据库服务
 * 
 * Windows: 使用原生 WCDB DLL
 * Mac: 使用 better-sqlite3-multiple-ciphers 直接解密
 */
export class DatabaseService {
  private currentMethod: 'wcdb' | 'pure' | null = null

  /**
   * 检查平台能力
   */
  getPlatformInfo() {
    return {
      platform: isWindows ? 'Windows' : isMac ? 'Mac' : 'Other',
      capabilities: getPlatformCapabilities()
    }
  }

  /**
   * 测试连接
   */
  async testConnection(options: DatabaseConnectionOptions): Promise<DatabaseConnectionResult> {
    if (isWindows) {
      // Windows 使用 WCDB 原生接口
      const result = await wcdbCore.testConnection(options.dbPath, options.hexKey, options.wxid || '')
      return {
        success: result.success,
        error: result.error,
        platform: 'Windows',
        method: 'WCDB'
      }
    }

    if (isMac) {
      // Mac 使用 better-sqlite3-multiple-ciphers
      const result = await pureDbService.testConnection(options.dbPath, options.hexKey, options.wxid || '')
      return {
        success: result.success,
        error: result.error,
        platform: 'Mac',
        method: result.method || 'better-sqlite3-multiple-ciphers'
      }
    }

    return {
      success: false,
      error: '不支持的操作系统',
      platform: process.platform
    }
  }

  /**
   * 打开数据库连接
   */
  async open(options: DatabaseConnectionOptions): Promise<DatabaseConnectionResult> {
    if (isWindows) {
      const result = await wcdbCore.open(options.dbPath, options.hexKey, options.wxid || '')
      if (result) {
        this.currentMethod = 'wcdb'
      }
      return {
        success: result,
        platform: 'Windows',
        method: 'WCDB'
      }
    }

    if (isMac) {
      const result = await pureDbService.open(options.dbPath, options.hexKey, options.wxid || '')
      if (result.success) {
        this.currentMethod = 'pure'
      }
      return {
        success: result.success,
        error: result.error,
        platform: 'Mac',
        method: result.method || 'better-sqlite3-multiple-ciphers'
      }
    }

    return {
      success: false,
      error: '不支持的操作系统',
      platform: process.platform
    }
  }

  /**
   * 关闭数据库连接
   */
  close(): void {
    if (this.currentMethod === 'wcdb') {
      wcdbCore.close()
    } else if (this.currentMethod === 'pure') {
      pureDbService.close()
    }
    this.currentMethod = null
  }

  /**
   * 检查连接状态
   */
  checkConnection(): boolean {
    if (this.currentMethod === 'wcdb') {
      return wcdbCore.isConnected()
    } else if (this.currentMethod === 'pure') {
      return pureDbService.isConnected()
    }
    return false
  }

  /**
   * 执行 SQL 查询
   */
  async query(sql: string): Promise<DatabaseQueryResult> {
    if (this.currentMethod === 'pure') {
      return pureDbService.query(sql)
    }

    return {
      success: false,
      error: '当前平台不支持直接 SQL 查询'
    }
  }

  /**
   * 获取会话列表
   */
  async getSessions(): Promise<{ success: boolean; sessions?: any[]; error?: string }> {
    if (this.currentMethod === 'wcdb') {
      return await wcdbCore.getSessions()
    } else if (this.currentMethod === 'pure') {
      return await pureDbService.getSessions()
    }

    return {
      success: false,
      error: '数据库未连接'
    }
  }

  /**
   * 获取消息列表
   */
  async getMessages(
    sessionId: string, 
    limit: number = 50, 
    offset: number = 0
  ): Promise<{ success: boolean; messages?: any[]; error?: string }> {
    if (this.currentMethod === 'wcdb') {
      return await wcdbCore.getMessages(sessionId, limit, offset)
    } else if (this.currentMethod === 'pure') {
      return await pureDbService.getMessages(sessionId, limit, offset)
    }

    return {
      success: false,
      error: '数据库未连接'
    }
  }

  /**
   * 获取消息数量
   */
  async getMessageCount(sessionId: string): Promise<{ success: boolean; count?: number; error?: string }> {
    if (this.currentMethod === 'wcdb') {
      return await wcdbCore.getMessageCount(sessionId)
    } else if (this.currentMethod === 'pure') {
      return await pureDbService.getMessageCount(sessionId)
    }

    return {
      success: false,
      error: '数据库未连接'
    }
  }

  /**
   * 获取联系人信息
   */
  async getContact(username: string): Promise<{ success: boolean; contact?: any; error?: string }> {
    if (this.currentMethod === 'wcdb') {
      return await wcdbCore.getContact(username)
    } else if (this.currentMethod === 'pure') {
      return await pureDbService.getContact(username)
    }

    return {
      success: false,
      error: '数据库未连接'
    }
  }

  /**
   * 获取多个联系人的昵称
   */
  async getDisplayNames(usernames: string[]): Promise<{ success: boolean; map?: Record<string, string>; error?: string }> {
    if (this.currentMethod === 'wcdb') {
      return await wcdbCore.getDisplayNames(usernames)
    } else if (this.currentMethod === 'pure') {
      return await pureDbService.getDisplayNames(usernames)
    }

    return {
      success: false,
      error: '数据库未连接'
    }
  }

  /**
   * 获取群成员列表
   */
  async getGroupMembers(chatroomId: string): Promise<{ success: boolean; members?: any[]; error?: string }> {
    if (this.currentMethod === 'wcdb') {
      return await wcdbCore.getGroupMembers(chatroomId)
    } else if (this.currentMethod === 'pure') {
      return await pureDbService.getGroupMembers(chatroomId)
    }

    return {
      success: false,
      error: '数据库未连接'
    }
  }

  /**
   * 获取群成员数量
   */
  async getGroupMemberCount(chatroomId: string): Promise<{ success: boolean; count?: number; error?: string }> {
    if (this.currentMethod === 'wcdb') {
      // Lite 版本 wcdbCore 使用 getGroupMembers 获取列表后计数
      const result = await wcdbCore.getGroupMembers(chatroomId)
      if (result.success && result.members) {
        return { success: true, count: result.members.length }
      }
      return { success: false, error: result.error || '获取失败' }
    } else if (this.currentMethod === 'pure') {
      return await pureDbService.getGroupMemberCount(chatroomId)
    }

    return {
      success: false,
      error: '数据库未连接'
    }
  }
}

export const databaseService = new DatabaseService()
