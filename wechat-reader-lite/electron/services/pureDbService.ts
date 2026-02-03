import Database from 'better-sqlite3-multiple-ciphers';
import { existsSync, readdirSync, statSync } from 'fs';
import { join } from 'path';

export interface QueryResult {
  success: boolean;
  data?: any[];
  error?: string;
}

export interface ConnectionResult {
  success: boolean;
  error?: string;
  sessionCount?: number;
  method?: string;
}

/**
 * 纯 JavaScript 数据库服务
 * 使用 better-sqlite3-multiple-ciphers 直接解密 SQLCipher 数据库
 * 
 * 支持 SQLCipher 3 和 SQLCipher 4 配置
 * 适配微信 3.x 和 4.x 的数据库加密
 */
export class PureDbService {
  private db: Database.Database | null = null;
  private currentPath: string | null = null;
  private currentKey: string | null = null;

  /**
   * 测试数据库连接
   * 会尝试多种 SQLCipher 配置直到成功
   */
  async testConnection(dbPath: string, hexKey: string, wxid: string): Promise<ConnectionResult> {
    try {
      console.log('[PureDB] Testing connection...', { 
        dbPath, 
        hexKey: hexKey.substring(0, 6) + '...', 
        wxid 
      });

      // 1. 查找 session.db
      const dbStoragePath = this.resolveDbStoragePath(dbPath, wxid);
      if (!dbStoragePath) {
        return { success: false, error: '未找到数据库目录 (db_storage)' };
      }

      const sessionDbPath = this.findSessionDb(dbStoragePath);
      if (!sessionDbPath) {
        return { success: false, error: '未找到 session.db 文件' };
      }

      console.log('[PureDB] Found DB:', sessionDbPath);

      // 2. 尝试多种 SQLCipher 配置
      const configs = this.getSqlCipherConfigs(hexKey);
      
      for (let i = 0; i < configs.length; i++) {
        const config = configs[i];
        console.log(`[PureDB] Trying config ${i + 1}/${configs.length}:`, config.name);
        
        try {
          // 创建新连接
          if (this.db) {
            this.db.close();
            this.db = null;
          }

          this.db = new Database(sessionDbPath);
          
          // 应用配置
          for (const pragma of config.pragmas) {
            try {
              this.db.pragma(pragma);
            } catch (e) {
              console.warn(`[PureDB] Pragma failed: ${pragma}`, e);
            }
          }

          // 测试查询
          const row = this.db.prepare('SELECT count(*) as count FROM sqlite_master').get();
          console.log('[PureDB] Success with config:', config.name, 'Row count:', row);

          // 获取会话数量
          try {
            const count = this.db.prepare('SELECT count(*) as count FROM Session').get() as { count: number };
            return { 
              success: true, 
              sessionCount: count.count,
              method: config.name
            };
          } catch {
            // Session 表查询失败，但数据库已打开
            return { 
              success: true, 
              sessionCount: 0,
              method: config.name
            };
          }

        } catch (e) {
          console.warn(`[PureDB] Config ${config.name} failed:`, e);
          // 继续尝试下一个配置
        }
      }

      // 所有配置都失败了
      return { 
        success: false, 
        error: '无法解密数据库，请检查密钥是否正确。已尝试所有 SQLCipher 配置。'
      };

    } catch (e) {
      console.error('[PureDB] Fatal error:', e);
      return { success: false, error: String(e) };
    }
  }

  /**
   * 打开数据库连接
   */
  async open(dbPath: string, hexKey: string, wxid: string): Promise<ConnectionResult> {
    const result = await this.testConnection(dbPath, hexKey, wxid);
    
    if (result.success) {
      this.currentPath = dbPath;
      this.currentKey = hexKey;
    }

    return result;
  }

  /**
   * 关闭数据库连接
   */
  close(): void {
    if (this.db) {
      try {
        this.db.close();
      } catch (e) {
        console.error('[PureDB] Error closing DB:', e);
      }
      this.db = null;
    }
    this.currentPath = null;
    this.currentKey = null;
  }

  /**
   * 检查连接状态
   */
  isConnected(): boolean {
    if (!this.db) return false;
    try {
      // 简单测试查询
      this.db.prepare('SELECT 1').get();
      return true;
    } catch {
      return false;
    }
  }

  /**
   * 执行 SQL 查询
   */
  query(sql: string): QueryResult {
    if (!this.db) {
      return { success: false, error: '数据库未连接' };
    }

    try {
      const stmt = this.db.prepare(sql);
      const data = stmt.all();
      return { success: true, data };
    } catch (e) {
      console.error('[PureDB] Query error:', e);
      return { success: false, error: String(e) };
    }
  }

  /**
   * 获取会话列表
   */
  async getSessions(): Promise<{ success: boolean; sessions?: any[]; error?: string }> {
    if (!this.isConnected()) {
      return { success: false, error: '数据库未连接' };
    }

    try {
      const result = this.query(`
        SELECT 
          username as username,
          type as type,
          unread_count as unreadCount,
          summary as summary,
          sort_timestamp as sortTimestamp,
          last_msg_type as lastMsgType,
          last_msg_local_id as lastMsgLocalId
        FROM Session
        ORDER BY sort_timestamp DESC
      `);

      if (!result.success) {
        return { success: false, error: result.error };
      }

      return { success: true, sessions: result.data || [] };
    } catch (e) {
      return { success: false, error: String(e) };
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
    if (!this.isConnected()) {
      return { success: false, error: '数据库未连接' };
    }

    try {
      // 首先找到这个会话对应的消息表
      const tableResult = this.query(`
        SELECT table_name 
        FROM chatroom_tables 
        WHERE chatroom_username = '${sessionId}'
        LIMIT 1
      `);

      let tableName = 'Message';
      if (tableResult.success && tableResult.data && tableResult.data.length > 0) {
        tableName = tableResult.data[0].table_name;
      }

      const result = this.query(`
        SELECT 
          local_id as localId,
          server_id as serverId,
          local_type as localType,
          create_time as createTime,
          is_send as isSend,
          sender_username as senderUsername,
          message_content as rawContent,
          packed_info_data as packedInfoData
        FROM ${tableName}
        WHERE username = '${sessionId}'
        ORDER BY create_time DESC
        LIMIT ${limit} OFFSET ${offset}
      `);

      if (!result.success) {
        return { success: false, error: result.error };
      }

      return { success: true, messages: result.data || [] };
    } catch (e) {
      return { success: false, error: String(e) };
    }
  }

  /**
   * 获取消息数量
   */
  async getMessageCount(sessionId: string): Promise<{ success: boolean; count?: number; error?: string }> {
    if (!this.isConnected()) {
      return { success: false, error: '数据库未连接' };
    }

    try {
      const result = this.query(`
        SELECT COUNT(*) as count FROM Message WHERE username = '${sessionId}'
      `);

      if (!result.success || !result.data || result.data.length === 0) {
        return { success: false, error: result.error || '查询失败' };
      }

      return { success: true, count: result.data[0].count };
    } catch (e) {
      return { success: false, error: String(e) };
    }
  }

  /**
   * 获取联系人信息
   */
  async getContact(username: string): Promise<{ success: boolean; contact?: any; error?: string }> {
    if (!this.isConnected()) {
      return { success: false, error: '数据库未连接' };
    }

    try {
      const result = this.query(`
        SELECT * FROM Contact WHERE username = '${username}' LIMIT 1
      `);

      if (!result.success || !result.data || result.data.length === 0) {
        return { success: false, error: result.error || '未找到联系人' };
      }

      return { success: true, contact: result.data[0] };
    } catch (e) {
      return { success: false, error: String(e) };
    }
  }

  /**
   * 获取多个联系人的昵称
   */
  async getDisplayNames(usernames: string[]): Promise<{ success: boolean; map?: Record<string, string>; error?: string }> {
    if (!this.isConnected()) {
      return { success: false, error: '数据库未连接' };
    }

    if (usernames.length === 0) {
      return { success: true, map: {} };
    }

    try {
      // 构建 IN 子句
      const placeholders = usernames.map(() => '?').join(',');
      const result = this.query(`
        SELECT username, nickname 
        FROM Contact 
        WHERE username IN (${placeholders})
      `);

      if (!result.success) {
        return { success: false, error: result.error };
      }

      const map: Record<string, string> = {};
      for (const row of result.data || []) {
        if (row.username) {
          map[row.username] = row.nickname || row.username;
        }
      }

      return { success: true, map };
    } catch (e) {
      return { success: false, error: String(e) };
    }
  }

  /**
   * 获取群成员列表
   */
  async getGroupMembers(chatroomId: string): Promise<{ success: boolean; members?: any[]; error?: string }> {
    if (!this.isConnected()) {
      return { success: false, error: '数据库未连接' };
    }

    try {
      const result = this.query(`
        SELECT * FROM ChatRoomMember WHERE chatroom_username = '${chatroomId}'
      `);

      if (!result.success) {
        return { success: false, error: result.error };
      }

      return { success: true, members: result.data || [] };
    } catch (e) {
      return { success: false, error: String(e) };
    }
  }

  /**
   * 获取群成员数量
   */
  async getGroupMemberCount(chatroomId: string): Promise<{ success: boolean; count?: number; error?: string }> {
    if (!this.isConnected()) {
      return { success: false, error: '数据库未连接' };
    }

    try {
      const result = this.query(`
        SELECT COUNT(*) as count 
        FROM ChatRoomMember 
        WHERE chatroom_username = '${chatroomId}'
      `);

      if (!result.success || !result.data || result.data.length === 0) {
        return { success: false, error: result.error || '查询失败' };
      }

      return { success: true, count: result.data[0].count };
    } catch (e) {
      return { success: false, error: String(e) };
    }
  }

  /**
   * 获取 SQLCipher 配置列表
   * 按优先级排序，尝试不同的加密参数
   */
  private getSqlCipherConfigs(hexKey: string): Array<{ name: string; pragmas: string[] }> {
    const pragmaKey = `x'${hexKey}'`;
    
    return [
      // 配置 1: SQLCipher 4 默认配置（微信 4.0 可能使用）
      {
        name: 'SQLCipher 4 (Default)',
        pragmas: [
          `key = "${pragmaKey}"`,
          'cipher_page_size = 4096',
          'cipher_kdf_algorithm = PBKDF2_HMAC_SHA512',
          'cipher_hmac_algorithm = HMAC_SHA512',
          'cipher_kdf_iter = 256000',
          'cipher_compatibility = 4'
        ]
      },
      // 配置 2: SQLCipher 3 默认配置（微信 3.x 常用）
      {
        name: 'SQLCipher 3 (Default)',
        pragmas: [
          `key = "${pragmaKey}"`,
          'cipher_page_size = 4096',
          'cipher_kdf_algorithm = PBKDF2_HMAC_SHA1',
          'cipher_hmac_algorithm = HMAC_SHA1',
          'cipher_kdf_iter = 64000',
          'cipher_compatibility = 3'
        ]
      },
      // 配置 3: SQLCipher 4 with SHA1（兼容性尝试）
      {
        name: 'SQLCipher 4 (SHA1)',
        pragmas: [
          `key = "${pragmaKey}"`,
          'cipher_page_size = 4096',
          'cipher_kdf_algorithm = PBKDF2_HMAC_SHA1',
          'cipher_hmac_algorithm = HMAC_SHA1',
          'cipher_kdf_iter = 256000',
          'cipher_compatibility = 4'
        ]
      },
      // 配置 4: SQLCipher 3 with 低迭代次数（旧版本）
      {
        name: 'SQLCipher 3 (Legacy)',
        pragmas: [
          `key = "${pragmaKey}"`,
          'cipher_page_size = 4096',
          'cipher_kdf_algorithm = PBKDF2_HMAC_SHA1',
          'cipher_hmac_algorithm = HMAC_SHA1',
          'cipher_kdf_iter = 4000',
          'cipher_compatibility = 3'
        ]
      },
      // 配置 5: 无 HMAC（某些特殊配置）
      {
        name: 'SQLCipher (No HMAC)',
        pragmas: [
          `key = "${pragmaKey}"`,
          'cipher_page_size = 4096',
          'cipher_kdf_algorithm = PBKDF2_HMAC_SHA1',
          'cipher_hmac_algorithm = NONE',
          'cipher_kdf_iter = 64000',
          'cipher_compatibility = 3'
        ]
      },
      // 配置 6: 微信可能的自定义配置
      {
        name: 'WeChat Custom (猜测)',
        pragmas: [
          `key = "${pragmaKey}"`,
          'cipher_page_size = 1024',
          'cipher_kdf_algorithm = PBKDF2_HMAC_SHA1',
          'cipher_hmac_algorithm = HMAC_SHA1',
          'cipher_kdf_iter = 64000',
          'cipher_compatibility = 3'
        ]
      }
    ];
  }

  // --- 辅助方法 ---

  private resolveDbStoragePath(basePath: string, wxid: string): string | null {
    if (!basePath) return null;
    
    const normalized = basePath.replace(/[\\/]+$/, '');
    
    if (normalized.toLowerCase().endsWith('db_storage') && existsSync(normalized)) {
      return normalized;
    }
    
    const direct = join(normalized, 'db_storage');
    if (existsSync(direct)) {
      return direct;
    }
    
    if (wxid) {
      const viaWxid = join(normalized, wxid, 'db_storage');
      if (existsSync(viaWxid)) return viaWxid;
      
      // 尝试查找包含 wxid 的目录
      try {
        const entries = readdirSync(normalized);
        const lowerWxid = wxid.toLowerCase();
        for (const entry of entries) {
          const entryPath = join(normalized, entry);
          try {
            if (!statSync(entryPath).isDirectory()) continue;
          } catch {
            continue;
          }
          const lowerEntry = entry.toLowerCase();
          if (lowerEntry === lowerWxid || lowerEntry.startsWith(`${lowerWxid}_`)) {
            const candidate = join(entryPath, 'db_storage');
            if (existsSync(candidate)) {
              return candidate;
            }
          }
        }
      } catch { }
    }
    
    return null;
  }

  private findSessionDb(dir: string, depth = 0): string | null {
    if (depth > 5) return null;

    try {
      const entries = readdirSync(dir);

      // 优先查找 session.db
      for (const entry of entries) {
        if (entry.toLowerCase() === 'session.db') {
          const fullPath = join(dir, entry);
          if (statSync(fullPath).isFile()) {
            return fullPath;
          }
        }
      }

      // 递归搜索子目录
      for (const entry of entries) {
        const fullPath = join(dir, entry);
        try {
          if (statSync(fullPath).isDirectory()) {
            const found = this.findSessionDb(fullPath, depth + 1);
            if (found) return found;
          }
        } catch { }
      }
    } catch (e) {
      console.error('[PureDB] Error finding session.db:', e);
    }

    return null;
  }
}

export const pureDbService = new PureDbService();
