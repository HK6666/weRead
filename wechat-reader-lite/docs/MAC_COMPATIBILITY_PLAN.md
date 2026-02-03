# Mac 平台微信数据解密技术方案

> 研究日期：2025年2月3日
> 基于当前代码库：`electron/services/keyService.ts` 和 `wcdbCore.ts`

## 📋 执行摘要

### 现状评估

| 功能 | Windows 状态 | Mac 可行性 | 难度 | 建议方案 |
|------|-------------|-----------|------|---------|
| **数据库密钥提取** | ✅ DLL Hook | ❌ 不可行 | 极高 | 手动输入/云端同步 |
| **图片XOR密钥** | ✅ 文件分析 | ✅ 可行 | 低 | 直接复用代码 |
| **图片AES密钥** | ✅ 内存扫描 | ⚠️ 困难 | 高 | Frida调试/反编译 |
| **数据库解密** | ✅ WCDB DLL | ⚠️ 需替代 | 中 | SQLCipher/跨平台WCDB |

### 关键结论

1. **数据库密钥提取** 在Mac上几乎不可能实现（SIP保护+代码签名）
2. **图片解密** 的XOR部分可在Mac上100%复用
3. **数据库解密** 需要重新实现或使用SQLCipher CLI工具
4. **最佳方案**：提供"云端同步密钥"或"手动输入密钥"的降级方案

---

## 🔐 一、数据库密钥提取技术方案

### 1.1 Windows 当前实现原理

```typescript
// 核心流程（keyService.ts:343-403）
async autoGetDbKey() {
  1. 查找微信安装路径（注册表遍历）
  2. 强制关闭微信进程（taskkill）
  3. 重新启动微信（spawn）
  4. 等待微信窗口（EnumWindows）
  5. DLL注入Hook（wx_key.dll → InitializeHook）
  6. 轮询获取密钥（PollKeyData）
}
```

**依赖的Windows专有技术：**
- **DLL注入**：`wx_key.dll` 通过 `CreateRemoteThread` 注入微信进程
- **API Hook**：拦截 `sqlite3_key()` 或微信内部解密函数
- **内存扫描**：`ReadProcessMemory` + `VirtualQueryEx` 遍历内存
- **进程控制**：`OpenProcess` 获取进程句柄，`taskkill` 结束进程
- **注册表读取**：查找微信安装路径

### 1.2 Mac 平台障碍分析

#### 障碍1：System Integrity Protection (SIP)

```
❌ 阻止对系统进程和其他应用进程的内存操作
❌ 阻止代码注入和动态库插入
❌ 即使root用户也无法绕过（除非禁用SIP）
```

**技术验证：**
```bash
# 尝试读取微信进程内存（即使root也会失败）
sudo vmmap <wechat_pid>  # 可能被拒绝
sudo lldb -p <wechat_pid>  # 需要微信启用调试权限
```

#### 障碍2：微信Mac版安全特性

```
❌ 应用沙盒化（App Sandbox）
❌ 代码签名验证（Code Signature）
❌ Hardened Runtime（禁止动态库加载）
❌ 可能启用了Library Validation
```

#### 障碍3：API差异

| Windows API | Mac 等效API | 可行性 |
|-------------|-------------|--------|
| `ReadProcessMemory` | `task_for_pid` + `vm_read` | ⚠️ 需要特殊权限 |
| `VirtualQueryEx` | `vm_region_recurse_64` | ⚠️ 需要特殊权限 |
| `CreateRemoteThread` | `thread_create` | ❌ SIP阻止 |
| `LoadLibrary`注入 | `DYLD_INSERT_LIBRARIES` | ❌ 系统忽略 |
| `EnumWindows` | `NSRunningApplication` | ✅ 可行 |

### 1.3 Mac 替代方案

#### 方案A：手动输入密钥（推荐）⭐

**实现难度：** 低  
**用户体验：** 中  
**安全性：** 高

```typescript
// electron/services/platform.ts
export function getPlatformCapabilities(): PlatformCapabilities {
  return {
    dbDecryption: isWindows,
    autoKeyExtraction: isWindows,  // Mac上禁用
    // ...
  }
}

// UI 层：Mac用户需要手动输入64位十六进制密钥
// 输入框 + 验证 + 本地存储（加密保存）
```

**UI建议：**
```
┌─────────────────────────────────────┐
│ 🔐 数据库密钥配置                    │
├─────────────────────────────────────┤
│                                     │
│  请在Windows版微信中运行[密钥提取   │
│  工具]获取密钥，然后在此输入：      │
│                                     │
│  ┌──────────────────────────────┐  │
│  │ ████████████████████████████ │  │
│  └──────────────────────────────┘  │
│                                     │
│  [?] 如何获取密钥？                │
│                                     │
│  [保存密钥]  [忘记密钥]             │
│                                     │
└─────────────────────────────────────┘
```

#### 方案B：云端同步密钥（需服务器）

**实现难度：** 中  
**用户体验：** 高  
**安全性：** 中（需加密传输）

```
流程：
1. 用户在Windows电脑上运行本工具提取密钥
2. 密钥加密后上传到用户账号
3. Mac版登录同一账号下载密钥
4. 密钥仅在本地解密使用，不上传微信服务器
```

**加密方案：**
```typescript
// 使用用户密码派生密钥加密
const encryptionKey = pbkdf2Sync(userPassword, salt, 100000, 32, 'sha256')
const encryptedKey = aes256GcmEncrypt(rawDbKey, encryptionKey)
// 上传 encryptedKey + salt + iv
```

#### 方案C：Frida动态插桩（高级方案）

**实现难度：** 极高  
**稳定性：** 低  
**风险：** 高

```
前提条件：
1. 用户需要禁用SIP（csrutil disable）
2. 使用Frida框架附加到微信进程
3. 分析微信Mac版二进制，找到密钥派生函数
4. Hook目标函数，拦截密钥

风险：
- 每次微信更新都可能失效
- 触发微信安全防护机制
- 可能导致账号被封禁
```

**技术路径：**
```bash
# 1. 分析微信二进制
nm WeChat | grep -i crypt
strings WeChat | grep -i sql

# 2. 使用Frida附加
frida-trace -p <wechat_pid> -i "*crypt*"

# 3. 定位密钥函数并Hook
```

#### 方案D：静态分析密钥派生算法（逆向工程）

**实现难度：** 极高  
**维护成本：** 高

```
思路：
1. 反编译微信Mac版二进制
2. 分析数据库打开流程
3. 找到密钥派生算法（可能基于设备标识）
4. 在Mac上重现密钥计算

挑战：
- 微信使用混淆和加密保护代码
- 不同版本密钥算法可能不同
- 法律风险较高
```

### 1.4 推荐实现方案

**短期（MVP）：手动输入密钥**
- 在Windows上提取密钥
- Mac用户通过二维码/手动方式导入
- 密钥本地加密存储（Keychain）

**长期（可选）：云端同步**
- 用户账号系统
- 加密密钥同步
- 多设备共享

---

## 🖼️ 二、图片解密技术方案

### 2.1 当前实现分析

```typescript
// keyService.ts:680-715
async autoGetImageKey() {
  1. 定位账号目录（微信Files）
  2. 收集模板文件（*_t.dat）
  3. 计算XOR密钥（通过文件尾特征）
  4. 提取密文模板（V2格式）
  5. 内存扫描AES密钥（验证解密结果）
}
```

### 2.2 加密算法详解

#### XOR加密（V0/V3格式）

```typescript
// 单字节XOR加密，容易破解
function xorDecrypt(data: Buffer, key: number): Buffer {
  return data.map(byte => byte ^ key)
}

// 破解原理：
// JPEG文件尾：FF D9
// PNG文件尾：49 45 4E 44 AE 42 60 82
// 通过密文尾部与已知文件尾异或，得到XOR密钥
```

**Mac状态：** ✅ 100%兼容，无需修改

#### V1/V2格式（AES-128-ECB + XOR）

```typescript
// 文件结构
[6字节签名: 07 08 56 31/32 08 07]
[4字节: aesSize]
[4字节: xorSize]
[1字节: 未知]
[16字节: AES密文]  ← 从这里提取
[剩余: XOR数据]

// 加密流程
template.dat → AES-128-ECB解密 → XOR解密 → 原始图片
```

**密钥获取：**
- Windows：内存扫描（通过`ReadProcessMemory`）
- Mac：需要替代方案

### 2.3 Mac 图片解密方案

#### ✅ 方案A：XOR密钥计算（完全可行）

```typescript
// 复用现有代码，仅需修改路径
private resolveAccountDirMac(manualDir?: string): string | null {
  const home = process.env.HOME
  const candidates = [
    // 新版微信（沙盒）
    join(home, 'Library', 'Containers', 'com.tencent.xinWeChat', 
         'Data', 'Library', 'Application Support', 'com.tencent.xinWeChat', 
         '2.0b4.0.9', '*', 'Message', 'MessageTemp'),
    // 旧版微信
    join(home, 'Library', 'Application Support', 'com.tencent.xinWeChat',
         '2.0b4.0.9', '*', 'Message', 'MessageTemp'),
  ]
  // ...其余逻辑与Windows相同
}

// XOR密钥计算代码无需修改
private getXorKey(templateFiles: string[]): number | null {
  // ...现有代码直接复用
}
```

#### ⚠️ 方案B：AES密钥获取（困难但可能）

**可能的实现路径：**

1. **使用keychaindump**
   ```bash
   # 需要root权限，可能触发安全警报
   sudo keychaindump | grep -i wechat
   ```

2. **分析微信配置文件**
   ```bash
   # 检查微信plist配置文件
   cat ~/Library/Preferences/com.tencent.xinWeChat.plist
   # 可能包含密钥或派生参数
   ```

3. **Frida Hook（同方案C）**
   - 找到微信解密函数
   - Hook并记录AES密钥

4. **已知密钥表**
   - 微信可能使用固定或派生密钥
   - 收集常见密钥构建彩虹表

**推荐：** 先实现XOR解密（可解大部分图片），AES部分提示用户"功能受限"

---

## 🗄️ 三、数据库解密技术方案

### 3.1 当前实现分析

```typescript
// wcdbCore.ts:112-181
async initialize() {
  1. 加载wcdb_api.dll（Windows PE格式）
  2. 预加载WCDB.dll依赖
  3. 绑定FFI函数指针
  4. 调用wcdb_init()初始化
}

// 加密协议：SQLCipher AES-256-CBC
// 密钥：64位十六进制字符串（256位）
```

### 3.2 Mac 数据库解密方案

#### 方案A：SQLCipher CLI工具（推荐）⭐

**实现难度：** 中  
**稳定性：** 高  
**依赖：** 用户需安装SQLCipher

```bash
# 安装SQLCipher
brew install sqlcipher

# 解密命令
sqlcipher encrypted.db <<EOF
PRAGMA key = "x'${HEX_KEY}'";
ATTACH DATABASE 'decrypted.db' AS plaintext KEY '';
SELECT sqlcipher_export('plaintext');
DETACH DATABASE plaintext;
EOF
```

**集成方案：**
```typescript
// electron/services/sqlcipherMac.ts
import { exec } from 'child_process'
import { promisify } from 'util'

const execAsync = promisify(exec)

export class SQLCipherMac {
  async decryptDatabase(
    encryptedPath: string, 
    decryptedPath: string, 
    hexKey: string
  ): Promise<boolean> {
    try {
      const cmd = `sqlcipher "${encryptedPath}" "PRAGMA key = \\"x'${hexKey}'\\"; ATTACH DATABASE '${decryptedPath}' AS plaintext KEY ''; SELECT sqlcipher_export('plaintext'); DETACH DATABASE plaintext;"`
      
      await execAsync(cmd)
      return true
    } catch (e) {
      console.error('SQLCipher解密失败:', e)
      return false
    }
  }
}
```

**UI流程：**
```
Mac用户流程：
1. 用户输入数据库路径和密钥
2. 检查是否已安装sqlcipher
   └─ 未安装 → 提示：brew install sqlcipher
3. 调用SQLCipher CLI解密到临时文件
4. 使用sqlite3（Node.js内置）读取解密后的数据库
5. 关闭时删除临时文件或保留供下次使用
```

#### 方案B：跨平台编译WCDB（理想方案）

**实现难度：** 高  
**优点：** 与Windows体验一致

**步骤：**
```bash
# 1. 克隆WCDB源码
git clone https://github.com/Tencent/wcdb.git

# 2. 编译Mac版WCDB
# WCDB使用CMake，支持多平台
mkdir build && cd build
cmake .. -DCMAKE_BUILD_TYPE=Release
make -j8

# 3. 创建Node.js原生插件（Node-API）
# 绑定WCDB C++ API到JavaScript
```

**Node.js原生模块结构：**
```cpp
// wcdb_binding.cc
#include <napi.h>
#include "WCDB.hpp"

Napi::Object Init(Napi::Env env, Napi::Object exports) {
  exports.Set("openDatabase", Napi::Function::New(env, OpenDatabase));
  exports.Set("executeQuery", Napi::Function::New(env, ExecuteQuery));
  exports.Set("closeDatabase", Napi::Function::New(env, CloseDatabase));
  return exports;
}

NODE_API_MODULE(wcdb_binding, Init)
```

**package.json配置：**
```json
{
  "dependencies": {
    "wcdb-mac": "file:./native/wcdb-mac"
  },
  "scripts": {
    "rebuild:native": "cd native/wcdb-mac && npm run build"
  }
}
```

**挑战：**
- WCDB依赖SQLCipher，需要确保SQLCipher版本兼容
- 需要维护Node.js原生模块（不同Node版本需要重新编译）
- 首次编译时间可能较长

#### 方案C：纯JavaScript解密（实验性）

**实现难度：** 极高  
**可行性：** 理论可行，实际困难

```
思路：
1. SQLCipher是开源的
2. 数据库加密是页级的（每页4096字节）
3. 可以使用crypto模块实现AES-256-CBC解密
4. 需要解析SQLite文件格式

难点：
- SQLCipher的页加密包含：盐值、HMAC验证、页号加密
- 需要完整实现SQLCipher的加密协议
- 错误处理复杂
```

**参考实现：**
```typescript
// 理论上的纯JS解密（不推荐）
import { createDecipheriv } from 'crypto'

class SQLCipherPureJS {
  decryptPage(encryptedPage: Buffer, key: Buffer, pageNumber: number): Buffer {
    // SQLCipher页结构：
    // [16字节 salt] [20字节 HMAC] [剩余加密数据]
    
    const salt = encryptedPage.slice(0, 16)
    const hmac = encryptedPage.slice(16, 36)
    const ciphertext = encryptedPage.slice(36)
    
    // 派生页密钥
    const pageKey = this.derivePageKey(key, salt, pageNumber)
    
    // AES-256-CB解密
    const decipher = createDecipheriv('aes-256-cbc', pageKey, salt)
    return Buffer.concat([decipher.update(ciphertext), decipher.final()])
  }
}
```

**不推荐原因：**
- SQLCipher版本差异可能导致协议变化
- 维护成本高
- 性能不如原生实现

### 3.3 推荐方案对比

| 方案 | 难度 | 稳定性 | 维护成本 | 用户体验 | 推荐度 |
|------|------|--------|----------|----------|--------|
| SQLCipher CLI | 中 | 高 | 低 | 中 | ⭐⭐⭐⭐⭐ |
| 编译WCDB | 高 | 高 | 高 | 高 | ⭐⭐⭐⭐ |
| 纯JS解密 | 极高 | 低 | 极高 | 高 | ⭐⭐ |
| 预解密导入 | 低 | 高 | 低 | 低 | ⭐⭐⭐ |

---

## 🛠️ 四、实施路线图

### Phase 1: Mac基础支持（1-2周）

```
目标：让Mac版本可以运行，提供受限功能

任务：
□ 更新package.json添加mac构建配置（已完成）
□ 创建平台检测服务platform.ts（已完成）
□ 添加优雅降级（Windows特有功能禁用）（已完成）
□ 修改图片解密路径支持Mac（进行中）
□ 测试基础UI功能（聊天列表、消息展示）

验收标准：
- Mac版可以启动并显示界面
- 显示平台兼容性警告
- 图片XOR解密可用
```

### Phase 2: 数据库解密支持（2-3周）

```
目标：实现Mac数据库解密

任务：
□ 创建sqlcipherMac.ts服务
□ 集成SQLCipher CLI调用
□ 实现密钥手动输入UI
□ 添加解密流程UI（进度条、错误提示）
□ 测试数据库读取功能

验收标准：
- 用户可以输入密钥并解密数据库
- 可以读取消息记录
- 支持会话列表、消息查看
```

### Phase 3: 用户体验优化（1-2周）

```
目标：提供完整的Mac用户体验

任务：
□ 创建密钥导入向导
□ 添加"如何在Windows上提取密钥"帮助文档
□ 支持密钥本地存储（Keychain）
□ 添加最近使用的数据库列表
□ 支持数据库文件拖拽

验收标准：
- 新用户可以在5分钟内完成配置
- 密钥安全存储
- 多数据库快速切换
```

### Phase 4（可选）: 云端同步（3-4周）

```
目标：支持多设备密钥同步

任务：
□ 设计用户账号系统
□ 实现密钥加密上传/下载
□ 添加二维码快速同步
□ 实现自动密钥同步

验收标准：
- Windows提取的密钥可同步到Mac
- 密钥传输安全加密
```

---

## ⚠️ 五、风险评估与缓解措施

### 5.1 技术风险

| 风险 | 可能性 | 影响 | 缓解措施 |
|------|--------|------|---------|
| SQLCipher版本不兼容 | 中 | 高 | 固定SQLCipher版本，详细文档 |
| 微信更新改变加密方式 | 中 | 高 | 保持关注，快速响应更新 |
| Mac系统更新破坏功能 | 低 | 中 | 使用标准API，持续测试 |
| 用户忘记密钥无法恢复 | 高 | 中 | 密钥本地备份提醒 |

### 5.2 法律与安全风险

```
⚠️ 重要提示：

1. 用户数据处理
   - 所有解密在用户本地进行
   - 不上传用户聊天记录到服务器
   - 密钥本地加密存储

2. 微信ToS合规
   - 仅读取用户自己的数据
   - 不修改微信客户端行为
   - 不绕过微信安全机制（Mac上也无法做到）

3. 知识产权保护
   - 不逆向工程微信核心算法（仅使用开源SQLCipher）
   - 依赖WCDB开源项目
```

### 5.3 缓解措施

```
1. 透明化
   - 开源代码（如果可能）
   - 明确说明数据处理方式
   - 提供隐私政策

2. 用户控制
   - 用户完全控制自己的数据
   - 可随时删除本地密钥
   - 可选择不使用云端功能

3. 安全最佳实践
   - 使用系统Keychain存储密钥
   - 内存中的密钥使用后立即清除
   - 支持数据库文件加密存储
```

---

## 📚 六、技术参考资料

### 6.1 核心项目

- **WCDB**: https://github.com/Tencent/wcdb (微信开源的数据库框架)
- **SQLCipher**: https://www.zetetic.net/sqlcipher/ (SQLite加密扩展)
- **electron-builder**: https://www.electron.build/ (Mac打包配置)

### 6.2 Mac特有技术

- **Keychain Services**: https://developer.apple.com/documentation/security/keychain_services
- **App Sandbox**: https://developer.apple.com/documentation/security/app_sandbox
- **Hardened Runtime**: https://developer.apple.com/documentation/security/hardened_runtime

### 6.3 逆向工程参考（仅供学习）

- **Frida**: https://frida.re/ (动态插桩框架)
- **Binary Ninja**: https://binary.ninja/ (逆向分析工具)
- **Hopper**: https://www.hopperapp.com/ (Mac反编译器)

---

## 📝 七、决策建议

### 给产品经理的建议

```
1. 短期（1个月）：
   - 实现Phase 1 + Phase 2
   - 提供"Windows提取 + Mac查看"的工作流
   - 明确告知Mac用户需要先获取密钥

2. 中期（3个月）：
   - 评估是否需要云端同步功能
   - 根据用户反馈优化体验
   - 考虑是否需要完整的WCDB原生模块

3. 长期（6个月+）：
   - 如果用户量增长，考虑编译自己的WCDB Mac版
   - 探索更友好的密钥获取方案（如果微信开放API）
```

### 给开发者的建议

```
1. 优先实现：
   - 平台检测和优雅降级（已完成✅）
   - SQLCipher CLI集成（Phase 2）
   - 图片XOR解密Mac适配

2. 暂缓实现：
   - 自动密钥提取（技术不可行）
   - 云端同步（需要服务器资源）
   - WCDB原生模块编译（成本高）

3. 持续关注：
   - 微信Mac版数据存储路径变化
   - macOS安全策略更新
   - SQLCipher版本兼容性
```

---

## ✅ 八、下一步行动

1. **立即行动**（已完成）：
   - [x] 创建mac分支
   - [x] 添加平台检测
   - [x] 编写技术方案文档

2. **本周任务**：
   - [ ] 修改图片解密路径适配Mac
   - [ ] 创建sqlcipherMac.ts服务
   - [ ] 测试SQLCipher CLI可行性

3. **下周任务**：
   - [ ] 实现密钥手动输入UI
   - [ ] 集成解密流程
   - [ ] 测试数据库读取

4. **需要用户确认**：
   - 是否提供云端同步功能？
   - 是否投入资源编译WCDB原生模块？
   - Mac版本功能优先级？

---

**文档版本**: v1.0  
**最后更新**: 2025-02-03  
**作者**: OpenCode AI Assistant
