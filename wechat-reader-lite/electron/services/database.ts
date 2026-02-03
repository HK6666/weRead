import { join } from 'path'
import { existsSync } from 'fs'
import { wcdbCore } from './wcdbCore'
import { sqlCipherMacService, SQLCipherResult } from './sqlcipherMac'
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
 * Windows: 使用原生WCDB DLL
 * Mac: 使用SQLCipher CLI工具
 */
export class DatabaseService {
  private currentDecryptedPath: string | null = null
  private isConnected = false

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
      // Windows使用WCDB原生接口
      return await wcdbCore.testConnection(options.dbPath, options.hexKey, options.wxid || '')
    }

    if (isMac) {
      // Mac使用SQLCipher CLI解密测试
      const result = await sqlCipherMacService.decrypt({
        encryptedPath: options.dbPath,
        hexKey: options.hexKey,
        timeout: 10000 // 10秒超时用于测试
      })

      if (result.success && result.decryptedPath) {
        // 验证解密后的文件是有效的SQLite数据库
        try {
          const testQuery = await sqlCipherMacService.query(result.decryptedPath, 'SELECT 1')
          
          // 测试成功后删除临时文件
          if (result.decryptedPath) {
            try {
              const { unlinkSync } = require('fs')
              unlinkSync(result.decryptedPath)
            } catch { }
          }
          
          if (testQuery.success) {
            return { success: true, platform: 'Mac', method: 'SQLCipher' }
          } else {
            return { 
              success: false, 
              error: '解密成功但数据库无效，可能是密钥错误',
              platform: 'Mac'
            }
          }
        } catch (e) {
          return { 
            success: false, 
            error: '解密后的文件验证失败',
            platform: 'Mac'
          }
        }
      }

      return {
        success: false,
        error: result.error || '解密失败',
        platform: 'Mac',
        method: 'SQLCipher'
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
      this.isConnected = result
      return {
        success: result,
        platform: 'Windows',
        method: 'WCDB'
      }
    }

    if (isMac) {
      // 解密数据库到临时位置
      const result = await sqlCipherMacService.decrypt({
        encryptedPath: options.dbPath,
        hexKey: options.hexKey
      })

      if (result.success && result.decryptedPath) {
        this.currentDecryptedPath = result.decryptedPath
        this.isConnected = true
        return {
          success: true,
          platform: 'Mac',
          method: 'SQLCipher',
          error: result.error
        }
      }

      return {
        success: false,
        error: result.error || '解密失败',
        platform: 'Mac',
        method: 'SQLCipher'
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
    if (isWindows) {
      wcdbCore.close()
    }
    
    if (isMac && this.currentDecryptedPath) {
      // 清理临时解密文件
      try {
        const { unlinkSync } = require('fs')
        if (existsSync(this.currentDecryptedPath)) {
          unlinkSync(this.currentDecryptedPath)
        }
      } catch { }
      this.currentDecryptedPath = null
    }
    
    this.isConnected = false
  }

  /**
   * 检查连接状态
   */
  checkConnection(): boolean {
    if (isWindows) {
      return wcdbCore.isConnected()
    }
    return this.isConnected && !!this.currentDecryptedPath
  }

  /**
   * 执行查询
   */
  async query(sql: string): Promise<DatabaseQueryResult> {
    if (!this.checkConnection()) {
      return {
        success: false,
        error: '数据库未连接'
      }
    }

    if (isWindows) {
      // Windows使用WCDB的exec_query接口
      // 注意：WCDB原生API可能需要特定格式，这里需要根据实际需求调整
      return {
        success: false,
        error: 'Windows平台请使用wcdbCore直接调用'
      }
    }

    if (isMac && this.currentDecryptedPath) {
      return await sqlCipherMacService.query(this.currentDecryptedPath, sql)
    }

    return {
      success: false,
      error: '不支持的操作'
    }
  }

  /**
   * 获取会话列表（Mac简化版）
   */
  async getSessions(): Promise<{ success: boolean; sessions?: any[]; error?: string }> {
    if (isMac && this.currentDecryptedPath) {
      // 查询Session表
      const result = await this.query(`
        SELECT 
          username as username,
          type as type,
          unread_count as unreadCount,
          summary as summary,
          sort_timestamp as sortTimestamp,
          last_msg_type as lastMsgType
        FROM Session
        ORDER BY sort_timestamp DESC
      `)

      if (result.success && result.data) {
        return {
          success: true,
          sessions: result.data
        }
      }

      return {
        success: false,
        error: result.error || '获取会话列表失败'
      }
    }

    if (isWindows) {
      return await wcdbCore.getSessions()
    }

    return {
      success: false,
      error: '不支持的操作系统'
    }
  }

  /**
   * 获取消息列表（Mac简化版）
   */
  async getMessages(
    sessionId: string, 
    limit: number = 50, 
    offset: number = 0
  ): Promise<{ success: boolean; messages?: any[]; error?: string }> {
    if (isMac && this.currentDecryptedPath) {
      // 查询Message表
      const result = await this.query(`
        SELECT 
          local_id as localId,
          server_id as serverId,
          local_type as localType,
          create_time as createTime,
          is_send as isSend,
          sender_username as senderUsername,
          message_content as rawContent,
          packed_info_data as packedInfoData
        FROM Message
        WHERE username = '${sessionId}'
        ORDER BY create_time DESC
        LIMIT ${limit} OFFSET ${offset}
      `)

      if (result.success && result.data) {
        return {
          success: true,
          messages: result.data
        }
      }

      return {
        success: false,
        error: result.error || '获取消息列表失败'
      }
    }

    if (isWindows) {
      return await wcdbCore.getMessages(sessionId, limit, offset)
    }

    return {
      success: false,
      error: '不支持的操作系统'
    }
  }

  /**
   * 获取消息数量（Mac简化版）
   */
  async getMessageCount(sessionId: string): Promise<{ success: boolean; count?: number; error?: string }> {
    if (isMac && this.currentDecryptedPath) {
      const result = await this.query(`
        SELECT COUNT(*) as count FROM Message WHERE username = '${sessionId}'
      `)

      if (result.success && result.data && result.data.length > 0) {
        return {
          success: true,
          count: result.data[0].count
        }
      }

      return {
        success: false,
        error: result.error || '获取消息数量失败'
      }
    }

    if (isWindows) {
      return await wcdbCore.getMessageCount(sessionId)
    }

    return {
      success: false,
      error: '不支持的操作系统'
    }
  }
}

export const databaseService = new DatabaseService()
