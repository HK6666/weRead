import { join, dirname, basename, extname } from 'path'
import { existsSync, readFileSync, writeFileSync, mkdirSync, readdirSync, statSync } from 'fs'
import crypto from 'crypto'
import os from 'os'

interface DecryptRequest {
  accountDir: string
  imageMd5?: string
  imageDatName?: string
  xorKey?: number
  aesKey?: string
}

const cacheDir = join(os.tmpdir(), 'wechat_reader_images')
const defaultV1AesKey = 'cfcd208495d565ef'

export class ImageDecryptService {
  private resolvedCache = new Map<string, string>()

  private ensureCacheDir(): void {
    if (!existsSync(cacheDir)) {
      mkdirSync(cacheDir, { recursive: true })
    }
  }

  /**
   * 查找 DAT 文件的主入口
   */
  private findDatFile(accountDir: string, datName?: string, md5?: string): string | null {
    if (!datName && !md5) return null

    // 缓存检查
    const cacheKey = md5 || datName || ''
    const cached = this.resolvedCache.get(cacheKey)
    if (cached && existsSync(cached)) {
      return cached
    }

    // 1. 首先在 msg/attach 目录搜索（微信主要存储位置）
    const msgAttachDir = join(accountDir, 'msg', 'attach')
    if (existsSync(msgAttachDir)) {
      const found = this.searchDatFileRecursive(msgAttachDir, datName, md5, 0, 8)
      if (found) {
        this.resolvedCache.set(cacheKey, found)
        return found
      }
    }

    // 2. 在 FileStorage/Image 目录搜索
    const imageDirs = [
      join(accountDir, 'FileStorage', 'Image'),
      join(accountDir, 'FileStorage', 'Image2')
    ]

    for (const imageDir of imageDirs) {
      if (!existsSync(imageDir)) continue
      const found = this.searchDatFileRecursive(imageDir, datName, md5, 0, 5)
      if (found) {
        this.resolvedCache.set(cacheKey, found)
        return found
      }
    }

    return null
  }

  /**
   * 递归搜索 DAT 文件
   */
  private searchDatFileRecursive(dir: string, datName?: string, md5?: string, depth = 0, maxDepth = 5): string | null {
    if (depth > maxDepth) return null

    try {
      const entries = readdirSync(dir)

      for (const entry of entries) {
        const fullPath = join(dir, entry)
        const lowerEntry = entry.toLowerCase()

        // 检查是否匹配
        if (lowerEntry.endsWith('.dat')) {
          const baseName = lowerEntry.slice(0, -4)
          const normalizedBase = this.normalizeDatBase(baseName)

          // MD5 匹配
          if (md5) {
            const normalizedMd5 = this.normalizeDatBase(md5.toLowerCase())
            if (normalizedBase === normalizedMd5 || baseName.includes(md5.toLowerCase())) {
              return fullPath
            }
          }

          // datName 匹配
          if (datName) {
            const normalizedDatName = this.normalizeDatBase(datName.toLowerCase())
            if (normalizedBase === normalizedDatName || baseName.includes(datName.toLowerCase())) {
              return fullPath
            }
          }
        }

        // 递归搜索目录
        try {
          if (statSync(fullPath).isDirectory()) {
            const found = this.searchDatFileRecursive(fullPath, datName, md5, depth + 1, maxDepth)
            if (found) return found
          }
        } catch { }
      }
    } catch { }
    return null
  }

  /**
   * 标准化 dat 文件基础名（去掉 _t, _h 等后缀）
   */
  private normalizeDatBase(name: string): string {
    let base = name.toLowerCase()
    if (base.endsWith('.dat') || base.endsWith('.jpg')) {
      base = base.slice(0, -4)
    }
    // 去掉 _t, _h, _c 等单字母后缀
    while (/[._][a-z]$/.test(base)) {
      base = base.slice(0, -2)
    }
    return base
  }

  /**
   * 检测 DAT 文件版本
   */
  private detectDatVersion(data: Buffer): number {
    if (data.length < 6) return 0

    // V1: 0x07 0x08 0x56 0x31 0x08 0x07
    if (data[0] === 0x07 && data[1] === 0x08 && data[2] === 0x56 &&
        data[3] === 0x31 && data[4] === 0x08 && data[5] === 0x07) {
      return 1
    }

    // V2: 0x07 0x08 0x56 0x32 0x08 0x07
    if (data[0] === 0x07 && data[1] === 0x08 && data[2] === 0x56 &&
        data[3] === 0x32 && data[4] === 0x08 && data[5] === 0x07) {
      return 2
    }

    // V0/V3: 无特殊头部，使用 XOR 加密
    return 0
  }

  /**
   * V0/V3: 简单 XOR 解密
   */
  private decryptV0(data: Buffer, xorKey: number): Buffer {
    const result = Buffer.alloc(data.length)
    for (let i = 0; i < data.length; i++) {
      result[i] = data[i] ^ xorKey
    }
    return result
  }

  /**
   * V1/V2: AES + XOR 解密
   * 文件格式: [6字节签名][4字节aesSize][4字节xorSize][1字节][aes数据][原始数据][xor数据]
   */
  private decryptV1V2(data: Buffer, xorKey: number, aesKey: Buffer): Buffer {
    if (data.length < 0x0f) {
      throw new Error('文件太小，无法解析')
    }

    const header = data.subarray(0, 0x0f)
    const payload = data.subarray(0x0f)

    // 读取 aesSize 和 xorSize (小端序)
    const aesSize = header[6] | (header[7] << 8) | (header[8] << 16) | (header[9] << 24)
    const xorSize = header[10] | (header[11] << 8) | (header[12] << 16) | (header[13] << 24)

    // AES 数据需要对齐到 16 字节
    const remainder = ((aesSize % 16) + 16) % 16
    const alignedAesSize = aesSize + (16 - remainder)

    if (alignedAesSize > payload.length) {
      throw new Error('文件格式异常：AES 数据长度超过文件实际长度')
    }

    // 解密 AES 部分
    const aesData = payload.subarray(0, alignedAesSize)
    let unpadded: Buffer = Buffer.alloc(0)

    if (aesData.length > 0) {
      const decipher = crypto.createDecipheriv('aes-128-ecb', aesKey, null)
      decipher.setAutoPadding(false)
      const decrypted = Buffer.concat([decipher.update(aesData), decipher.final()])
      unpadded = this.removePkcs7Padding(decrypted)
    }

    // 处理剩余数据
    const remaining = payload.subarray(alignedAesSize)

    if (xorSize < 0 || xorSize > remaining.length) {
      throw new Error('文件格式异常：XOR 数据长度不合法')
    }

    let rawData: Buffer = Buffer.alloc(0)
    let xoredData: Buffer = Buffer.alloc(0)

    if (xorSize > 0) {
      const rawLength = remaining.length - xorSize
      if (rawLength < 0) {
        throw new Error('文件格式异常：原始数据长度小于XOR长度')
      }
      rawData = Buffer.from(remaining.subarray(0, rawLength))
      const xorData = remaining.subarray(rawLength)

      // XOR 解密尾部
      xoredData = Buffer.alloc(xorData.length)
      for (let i = 0; i < xorData.length; i++) {
        xoredData[i] = xorData[i] ^ xorKey
      }
    } else {
      rawData = Buffer.from(remaining)
    }

    return Buffer.concat([unpadded, rawData, xoredData])
  }

  /**
   * 移除 PKCS7 填充
   */
  private removePkcs7Padding(data: Buffer): Buffer {
    if (!data.length) {
      throw new Error('解密结果为空，填充非法')
    }
    const paddingLength = data[data.length - 1]
    if (paddingLength === 0 || paddingLength > 16 || paddingLength > data.length) {
      throw new Error('PKCS7 填充长度非法')
    }
    for (let i = data.length - paddingLength; i < data.length; i++) {
      if (data[i] !== paddingLength) {
        throw new Error('PKCS7 填充内容非法')
      }
    }
    return Buffer.from(data.subarray(0, data.length - paddingLength))
  }

  /**
   * 自动检测 XOR 密钥
   */
  private detectXorKey(data: Buffer): number | null {
    const signatures: { [key: string]: number[] } = {
      jpg: [0xFF, 0xD8, 0xFF],
      png: [0x89, 0x50, 0x4E, 0x47],
      gif: [0x47, 0x49, 0x46, 0x38],
      bmp: [0x42, 0x4D],
      webp: [0x52, 0x49, 0x46, 0x46]
    }

    for (const [, signature] of Object.entries(signatures)) {
      const xorKey = data[0] ^ signature[0]
      let valid = true
      for (let i = 0; i < signature.length && i < data.length; i++) {
        if ((data[i] ^ xorKey) !== signature[i]) {
          valid = false
          break
        }
      }
      if (valid) return xorKey
    }
    return null
  }

  /**
   * 检测图片类型
   */
  private detectImageType(data: Buffer): string {
    if (data.length < 4) return 'dat'
    if (data[0] === 0xFF && data[1] === 0xD8 && data[2] === 0xFF) return 'jpg'
    if (data[0] === 0x89 && data[1] === 0x50 && data[2] === 0x4E && data[3] === 0x47) return 'png'
    if (data[0] === 0x47 && data[1] === 0x49 && data[2] === 0x46) return 'gif'
    if (data[0] === 0x42 && data[1] === 0x4D) return 'bmp'
    if (data[0] === 0x52 && data[1] === 0x49 && data[2] === 0x46 && data[3] === 0x46 &&
        data.length >= 12 && data[8] === 0x57 && data[9] === 0x45 && data[10] === 0x42 && data[11] === 0x50) {
      return 'webp'
    }
    // wxgf 格式 (77 78 67 66 = "wxgf")
    if (data[0] === 0x77 && data[1] === 0x78 && data[2] === 0x67 && data[3] === 0x66) {
      return 'wxgf'
    }
    return 'dat'
  }

  /**
   * 解包 wxgf 格式（尝试提取内嵌的传统图片）
   */
  private unwrapWxgf(buffer: Buffer): Buffer {
    // 搜索内嵌的 JPEG 或 PNG 签名
    for (let i = 4; i < Math.min(buffer.length - 12, 4096); i++) {
      // JPEG
      if (buffer[i] === 0xff && buffer[i + 1] === 0xd8 && buffer[i + 2] === 0xff) {
        return buffer.subarray(i)
      }
      // PNG
      if (buffer[i] === 0x89 && buffer[i + 1] === 0x50 &&
          buffer[i + 2] === 0x4e && buffer[i + 3] === 0x47) {
        return buffer.subarray(i)
      }
    }
    return buffer
  }

  /**
   * 主解密函数
   */
  async decryptImage(request: DecryptRequest): Promise<{ success: boolean; dataUrl?: string; error?: string }> {
    try {
      const { accountDir, imageMd5, imageDatName, xorKey, aesKey } = request

      // 查找 DAT 文件
      const datPath = this.findDatFile(accountDir, imageDatName, imageMd5)
      if (!datPath) {
        return { success: false, error: '未找到图片文件' }
      }

      // 如果文件不是 .dat 格式，可能已经是解密后的图片
      if (!datPath.toLowerCase().endsWith('.dat')) {
        try {
          const data = readFileSync(datPath)
          const imageType = this.detectImageType(data)
          if (imageType !== 'dat') {
            const mimeType = imageType === 'jpg' ? 'image/jpeg' : `image/${imageType}`
            const base64 = data.toString('base64')
            return { success: true, dataUrl: `data:${mimeType};base64,${base64}` }
          }
        } catch { }
      }

      // 读取加密文件
      const data = readFileSync(datPath)
      if (data.length === 0) {
        return { success: false, error: '文件为空' }
      }

      const version = this.detectDatVersion(data)
      let decrypted: Buffer

      // 解析 xorKey
      let finalXorKey: number | undefined
      if (xorKey !== undefined) {
        finalXorKey = xorKey
      }

      if (version === 0) {
        // V0/V3: 简单 XOR 解密
        if (finalXorKey === undefined) {
          // 尝试自动检测
          finalXorKey = this.detectXorKey(data) ?? undefined
          if (finalXorKey === undefined) {
            return { success: false, error: '无法检测加密密钥' }
          }
        }
        decrypted = this.decryptV0(data, finalXorKey)
      } else if (version === 1) {
        // V1: 使用默认 AES 密钥
        if (finalXorKey === undefined) {
          // 尝试使用常见的 XOR 密钥
          finalXorKey = 0
        }
        const aesKeyBuf = Buffer.from(defaultV1AesKey.slice(0, 16), 'ascii')
        decrypted = this.decryptV1V2(data, finalXorKey, aesKeyBuf)
      } else {
        // V2: 使用配置的 AES 密钥
        if (finalXorKey === undefined) {
          finalXorKey = 0
        }

        if (aesKey && aesKey.length >= 16) {
          // 尝试使用提供的 AES 密钥
          try {
            const aesKeyBuf = Buffer.from(aesKey.slice(0, 16), 'ascii')
            decrypted = this.decryptV1V2(data, finalXorKey, aesKeyBuf)
          } catch (e) {
            // 如果失败，尝试使用默认密钥
            try {
              const defaultKeyBuf = Buffer.from(defaultV1AesKey.slice(0, 16), 'ascii')
              decrypted = this.decryptV1V2(data, finalXorKey, defaultKeyBuf)
            } catch {
              return { success: false, error: '图片解密失败，请检查 AES 密钥' }
            }
          }
        } else {
          // 没有提供 AES 密钥，尝试使用默认密钥
          try {
            const defaultKeyBuf = Buffer.from(defaultV1AesKey.slice(0, 16), 'ascii')
            decrypted = this.decryptV1V2(data, finalXorKey, defaultKeyBuf)
          } catch {
            return { success: false, error: '请在设置中配置图片 AES 密钥' }
          }
        }
      }

      // 检查是否是 wxgf 格式
      let imageType = this.detectImageType(decrypted)
      if (imageType === 'wxgf') {
        decrypted = this.unwrapWxgf(decrypted)
        imageType = this.detectImageType(decrypted)
        // If still wxgf after unwrap, it might be a recursive wrap or we failed to find inner image.
        // For now, if we found a valid inner image (jpg/png/gif), we proceed.
      }
      
      if (imageType === 'wxgf' || imageType === 'dat') {
         // Fallback: try to detect if it's a valid image even if signature check failed or offset is weird
         const potentialType = this.detectImageType(decrypted)
         if (potentialType !== 'wxgf' && potentialType !== 'dat') {
            imageType = potentialType
         } else {
             return { success: false, error: '无法识别的图片格式 (wxgf/dat)' }
         }
      }

      if (imageType === 'dat') {
        return { success: false, error: '解密失败 - 无效的图片格式' }
      }

      const mimeType = imageType === 'jpg' ? 'image/jpeg' : `image/${imageType}`
      const base64 = decrypted.toString('base64')
      const dataUrl = `data:${mimeType};base64,${base64}`

      return { success: true, dataUrl }
    } catch (e) {
      return { success: false, error: String(e) }
    }
  }

  /**
   * 缓存解密后的图片到磁盘
   */
  async cacheImage(request: DecryptRequest, cacheKey: string): Promise<{ success: boolean; path?: string; error?: string }> {
    this.ensureCacheDir()

    const result = await this.decryptImage(request)
    if (!result.success || !result.dataUrl) {
      return { success: false, error: result.error }
    }

    try {
      const base64Data = result.dataUrl.split(',')[1]
      const buffer = Buffer.from(base64Data, 'base64')
      const ext = result.dataUrl.includes('image/png') ? 'png' : 'jpg'
      const cachePath = join(cacheDir, `${cacheKey}.${ext}`)
      writeFileSync(cachePath, buffer)
      return { success: true, path: cachePath }
    } catch (e) {
      return { success: false, error: String(e) }
    }
  }

  /**
   * 清除缓存
   */
  clearCache(): void {
    this.resolvedCache.clear()
  }
}

export const imageDecryptService = new ImageDecryptService()
