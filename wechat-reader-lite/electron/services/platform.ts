import { app } from 'electron'

export const isWindows = process.platform === 'win32'
export const isMac = process.platform === 'darwin'
export const isLinux = process.platform === 'linux'

export function getPlatformName(): string {
  if (isWindows) return 'Windows'
  if (isMac) return 'macOS'
  if (isLinux) return 'Linux'
  return process.platform
}

export interface PlatformCapabilities {
  dbDecryption: boolean
  autoKeyExtraction: boolean
  memoryScan: boolean
  registryAccess: boolean
  processHook: boolean
}

export function getPlatformCapabilities(): PlatformCapabilities {
  return {
    dbDecryption: isWindows,      // 依赖Windows DLL
    autoKeyExtraction: isWindows, // 依赖内存Hook
    memoryScan: isWindows,        // Windows API
    registryAccess: isWindows,    // Windows Registry
    processHook: isWindows        // Windows DLL Hook
  }
}

export function getUnsupportedMessage(feature: string): string {
  const messages: Record<string, string> = {
    dbDecryption: `数据库自动解密功能仅在Windows上可用。在${getPlatformName()}上需要手动解密。`,
    autoKeyExtraction: `自动提取密钥功能仅在Windows上可用。在${getPlatformName()}上需要手动输入密钥。`,
    memoryScan: `内存扫描功能仅在Windows上可用。`,
    processHook: `进程Hook功能仅在Windows上可用。`
  }
  return messages[feature] || `该功能在${getPlatformName()}上不可用`
}

export function checkPlatformSupport(): { supported: boolean; warnings: string[] } {
  const warnings: string[] = []
  
  if (!isWindows) {
    warnings.push('⚠️ 当前平台不支持自动数据库解密')
    warnings.push('⚠️ 当前平台不支持自动密钥提取')
    warnings.push('💡 Mac用户需要：')
    warnings.push('  1. 在Windows上解密数据库后导出数据')
    warnings.push('  2. 或手动提供已解密的SQLite数据库')
  }
  
  return {
    supported: true, // 基础功能可用
    warnings
  }
}
