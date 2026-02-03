import { existsSync, mkdirSync, writeFileSync, readFileSync } from 'fs'
import { join } from 'path'
import os from 'os'
import https from 'https'
import http from 'http'
import crypto from 'crypto'

const cacheDir = join(os.tmpdir(), 'wechat_reader_emoji')
const emojiCache = new Map<string, string>()
const emojiDownloading = new Map<string, Promise<{ success: boolean; localPath?: string; error?: string }>>()

class EmojiService {
  private ensureCacheDir(): void {
    if (!existsSync(cacheDir)) {
      mkdirSync(cacheDir, { recursive: true })
    }
  }

  private hashString(str: string): string {
    return crypto.createHash('md5').update(str).digest('hex')
  }

  private fileToDataUrl(filePath: string): string | null {
    try {
      const buffer = readFileSync(filePath)
      const ext = filePath.split('.').pop()?.toLowerCase() || 'gif'
      const mimeType = ext === 'png' ? 'image/png' : ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : 'image/gif'
      return `data:${mimeType};base64,${buffer.toString('base64')}`
    } catch {
      return null
    }
  }

  private downloadFile(url: string): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      const protocol = url.startsWith('https') ? https : http
      const request = protocol.get(url, { timeout: 10000 }, (response) => {
        // 处理重定向
        if (response.statusCode === 301 || response.statusCode === 302) {
          const redirectUrl = response.headers.location
          if (redirectUrl) {
            this.downloadFile(redirectUrl).then(resolve).catch(reject)
            return
          }
        }

        if (response.statusCode !== 200) {
          reject(new Error(`HTTP ${response.statusCode}`))
          return
        }

        const chunks: Buffer[] = []
        response.on('data', (chunk) => chunks.push(chunk))
        response.on('end', () => resolve(Buffer.concat(chunks)))
        response.on('error', reject)
      })

      request.on('error', reject)
      request.on('timeout', () => {
        request.destroy()
        reject(new Error('Timeout'))
      })
    })
  }

  async downloadEmoji(cdnUrl: string, md5?: string): Promise<{ success: boolean; localPath?: string; error?: string }> {
    if (!cdnUrl) {
      return { success: false, error: '无效的 CDN URL' }
    }

    this.ensureCacheDir()

    // 生成缓存 key
    const cacheKey = md5 || this.hashString(cdnUrl)

    // 检查内存缓存
    const cached = emojiCache.get(cacheKey)
    if (cached && existsSync(cached)) {
      const dataUrl = this.fileToDataUrl(cached)
      if (dataUrl) {
        return { success: true, localPath: dataUrl }
      }
    }

    // 检查是否正在下载
    const downloading = emojiDownloading.get(cacheKey)
    if (downloading) {
      return downloading
    }

    // 检查磁盘缓存
    const possibleExts = ['gif', 'png', 'jpg']
    for (const ext of possibleExts) {
      const cachePath = join(cacheDir, `${cacheKey}.${ext}`)
      if (existsSync(cachePath)) {
        emojiCache.set(cacheKey, cachePath)
        const dataUrl = this.fileToDataUrl(cachePath)
        if (dataUrl) {
          return { success: true, localPath: dataUrl }
        }
      }
    }

    // 开始下载
    const downloadPromise = (async (): Promise<{ success: boolean; localPath?: string; error?: string }> => {
      try {
        const buffer = await this.downloadFile(cdnUrl)

        // 检测文件类型
        let ext = 'gif'
        if (buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4E && buffer[3] === 0x47) {
          ext = 'png'
        } else if (buffer[0] === 0xFF && buffer[1] === 0xD8 && buffer[2] === 0xFF) {
          ext = 'jpg'
        }

        const cachePath = join(cacheDir, `${cacheKey}.${ext}`)
        writeFileSync(cachePath, buffer)
        emojiCache.set(cacheKey, cachePath)

        const dataUrl = this.fileToDataUrl(cachePath)
        return { success: true, localPath: dataUrl || undefined }
      } catch (e) {
        return { success: false, error: String(e) }
      } finally {
        emojiDownloading.delete(cacheKey)
      }
    })()

    emojiDownloading.set(cacheKey, downloadPromise)
    return downloadPromise
  }
}

export const emojiService = new EmojiService()
