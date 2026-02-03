import { exec } from 'child_process'
import { promisify } from 'util'
import { join, dirname, basename } from 'path'
import { existsSync, mkdirSync, writeFileSync, unlinkSync, statSync } from 'fs'
import { isMac, isWindows, getUnsupportedMessage } from './platform'

const execAsync = promisify(exec)

export interface SQLCipherDecryptOptions {
  encryptedPath: string
  decryptedPath?: string
  hexKey: string
  timeout?: number
}

export interface SQLCipherResult {
  success: boolean
  decryptedPath?: string
  error?: string
  details?: string
}

export interface SQLCipherStatus {
  installed: boolean
  version?: string
  path?: string
  error?: string
}

/**
 * Mac平台SQLCipher解密服务
 * 使用SQLCipher CLI命令行工具解密WCDB数据库
 */
export class SQLCipherMacService {
  private tempDir: string | null = null

  /**
   * 检查SQLCipher是否已安装
   */
  async checkInstallation(): Promise<SQLCipherStatus> {
    if (isWindows) {
      return {
        installed: false,
        error: 'SQLCipher CLI检查仅在Mac/Linux上可用'
      }
    }

    try {
      const { stdout, stderr } = await execAsync('which sqlcipher')
      if (stderr || !stdout.trim()) {
        return {
          installed: false,
          error: '未找到SQLCipher，请执行: brew install sqlcipher'
        }
      }

      const path = stdout.trim()
      
      // 获取版本
      try {
        const versionResult = await execAsync('sqlcipher --version')
        const version = versionResult.stdout.trim() || 'unknown'
        return {
          installed: true,
          path,
          version
        }
      } catch {
        return {
          installed: true,
          path,
          version: 'unknown'
        }
      }
    } catch (e) {
      return {
        installed: false,
        error: `检查SQLCipher失败: ${e}`
      }
    }
  }

  /**
   * 解密数据库
   */
  async decrypt(options: SQLCipherDecryptOptions): Promise<SQLCipherResult> {
    const { encryptedPath, hexKey, timeout = 30000 } = options

    // 平台检查
    if (isWindows) {
      return {
        success: false,
        error: getUnsupportedMessage('dbDecryption')
      }
    }

    // 验证输入
    if (!existsSync(encryptedPath)) {
      return {
        success: false,
        error: '加密的数据库文件不存在'
      }
    }

    if (!hexKey || hexKey.length !== 64) {
      return {
        success: false,
        error: '密钥格式无效，应为64位十六进制字符串'
      }
    }

    // 确定输出路径
    const decryptedPath = options.decryptedPath || this.generateTempPath(encryptedPath)
    
    // 确保输出目录存在
    const outputDir = dirname(decryptedPath)
    if (!existsSync(outputDir)) {
      mkdirSync(outputDir, { recursive: true })
    }

    try {
      // 构建SQLCipher命令
      // 注意：密钥格式为 x'hexkey'（SQLCipher标准格式）
      const pragmaKey = `x'${hexKey}'`
      
      // 使用子进程执行解密
      const sqlCommands = `
PRAGMA key = "${pragmaKey}";
ATTACH DATABASE '${decryptedPath}' AS plaintext KEY '';
SELECT sqlcipher_export('plaintext');
DETACH DATABASE plaintext;
`

      const command = `sqlcipher "${encryptedPath}" "${sqlCommands}"`
      
      const { stdout, stderr } = await execAsync(command, {
        timeout,
        maxBuffer: 1024 * 1024 * 10 // 10MB buffer
      })

      // 检查错误输出
      if (stderr && stderr.includes('error')) {
        // 清理临时文件
        this.cleanup(decryptedPath)
        return {
          success: false,
          error: '解密失败，密钥可能不正确',
          details: stderr
        }
      }

      // 验证输出文件
      if (!existsSync(decryptedPath)) {
        return {
          success: false,
          error: '解密后的文件未生成'
        }
      }

      const stats = statSync(decryptedPath)
      if (stats.size === 0) {
        this.cleanup(decryptedPath)
        return {
          success: false,
          error: '解密后的文件为空'
        }
      }

      return {
        success: true,
        decryptedPath
      }

    } catch (e: any) {
      // 清理临时文件
      this.cleanup(decryptedPath)

      // 解析错误
      let error = String(e.message || e)
      
      if (error.includes('sqlcipher')) {
        if (error.includes('not found') || error.includes('ENOENT')) {
          error = 'SQLCipher未安装，请执行: brew install sqlcipher'
        } else if (error.includes('timeout')) {
          error = '解密超时，可能是密钥错误或数据库损坏'
        } else {
          error = `SQLCipher执行失败: ${error}`
        }
      }

      return {
        success: false,
        error,
        details: String(e)
      }
    }
  }

  /**
   * 使用sqlite3查询已解密的数据库
   */
  async query(decryptedPath: string, sql: string): Promise<{ success: boolean; data?: any[]; error?: string }> {
    if (!existsSync(decryptedPath)) {
      return {
        success: false,
        error: '数据库文件不存在'
      }
    }

    try {
      const command = `sqlite3 "${decryptedPath}" -json "${sql}"`
      const { stdout, stderr } = await execAsync(command, { timeout: 10000 })

      if (stderr) {
        return {
          success: false,
          error: stderr
        }
      }

      if (!stdout.trim()) {
        return {
          success: true,
          data: []
        }
      }

      try {
        const data = JSON.parse(stdout)
        return {
          success: true,
          data
        }
      } catch {
        return {
          success: true,
          data: stdout.trim().split('\n')
        }
      }
    } catch (e: any) {
      return {
        success: false,
        error: String(e.message || e)
      }
    }
  }

  /**
   * 批量解密多个数据库文件
   */
  async decryptMultiple(
    files: Array<{ encryptedPath: string; decryptedPath?: string; hexKey: string }>,
    onProgress?: (current: number, total: number, file: string, success: boolean) => void
  ): Promise<Array<SQLCipherResult & { file: string }>> {
    const results: Array<SQLCipherResult & { file: string }> = []
    const total = files.length

    for (let i = 0; i < files.length; i++) {
      const file = files[i]
      const result = await this.decrypt(file)
      
      results.push({
        ...result,
        file: file.encryptedPath
      })

      onProgress?.(i + 1, total, file.encryptedPath, result.success)
    }

    return results
  }

  /**
   * 生成临时文件路径
   */
  private generateTempPath(originalPath: string): string {
    const base = basename(originalPath, '.db')
    const timestamp = Date.now()
    const random = Math.random().toString(36).substring(2, 8)
    
    if (!this.tempDir) {
      this.tempDir = join(require('os').tmpdir(), 'wechat_reader_decrypted')
      if (!existsSync(this.tempDir)) {
        mkdirSync(this.tempDir, { recursive: true })
      }
    }

    return join(this.tempDir, `${base}_decrypted_${timestamp}_${random}.db`)
  }

  /**
   * 清理临时文件
   */
  private cleanup(path: string): void {
    try {
      if (existsSync(path)) {
        unlinkSync(path)
      }
    } catch { }
  }

  /**
   * 清理所有临时文件
   */
  clearTempFiles(): void {
    if (this.tempDir && existsSync(this.tempDir)) {
      try {
        const { readdirSync, unlinkSync, rmdirSync } = require('fs')
        const files = readdirSync(this.tempDir)
        for (const file of files) {
          try {
            unlinkSync(join(this.tempDir, file))
          } catch { }
        }
        rmdirSync(this.tempDir)
        this.tempDir = null
      } catch { }
    }
  }
}

export const sqlCipherMacService = new SQLCipherMacService()
