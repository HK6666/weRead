// Voice decoding service using silk-wasm

export class VoiceService {
  private silkDecoder: any = null

  private async ensureDecoder(): Promise<boolean> {
    if (this.silkDecoder) return true
    try {
      const silk = require('silk-wasm')
      this.silkDecoder = silk
      return true
    } catch (e) {
      console.error('Failed to load silk-wasm:', e)
      return false
    }
  }

  // Convert hex string to Buffer
  private hexToBuffer(hex: string): Buffer {
    return Buffer.from(hex, 'hex')
  }

  // Create WAV header
  private createWavHeader(dataLength: number, sampleRate: number = 24000, channels: number = 1, bitsPerSample: number = 16): Buffer {
    const header = Buffer.alloc(44)
    const byteRate = sampleRate * channels * bitsPerSample / 8
    const blockAlign = channels * bitsPerSample / 8

    header.write('RIFF', 0)
    header.writeUInt32LE(36 + dataLength, 4)
    header.write('WAVE', 8)
    header.write('fmt ', 12)
    header.writeUInt32LE(16, 16) // fmt chunk size
    header.writeUInt16LE(1, 20) // PCM format
    header.writeUInt16LE(channels, 22)
    header.writeUInt32LE(sampleRate, 24)
    header.writeUInt32LE(byteRate, 28)
    header.writeUInt16LE(blockAlign, 32)
    header.writeUInt16LE(bitsPerSample, 34)
    header.write('data', 36)
    header.writeUInt32LE(dataLength, 40)

    return header
  }

  // Decode SILK to PCM
  async silkToPcm(silkData: Buffer): Promise<Buffer | null> {
    if (!await this.ensureDecoder()) return null

    try {
      // Check if it's raw silk or has WeChat header
      let actualSilk = silkData

      // WeChat voice may have #!SILK_V3 or #!AMR header
      const header = silkData.toString('ascii', 0, 10)
      if (header.startsWith('#!SILK_V3')) {
        actualSilk = silkData.subarray(9)
      } else if (header.startsWith('#!AMR')) {
        // AMR format - not supported by silk-wasm
        return null
      }

      const pcm = await this.silkDecoder.decode(actualSilk, 24000)
      return Buffer.from(pcm)
    } catch (e) {
      console.error('SILK decode error:', e)
      return null
    }
  }

  // Decode voice hex data to WAV base64
  async decodeVoice(hexData: string): Promise<{ success: boolean; wavBase64?: string; amrHex?: string; error?: string }> {
    try {
      const silkData = this.hexToBuffer(hexData)

      const header = silkData.toString('ascii', 0, 10)
      if (header.startsWith('#!AMR')) {
        // AMR format - return raw hex for frontend decoding
        return { success: true, amrHex: hexData }
      }

      const pcmData = await this.silkToPcm(silkData)

      if (!pcmData) {
        return { success: false, error: 'Failed to decode voice' }
      }

      const wavHeader = this.createWavHeader(pcmData.length)
      const wavData = Buffer.concat([wavHeader, pcmData])
      const wavBase64 = wavData.toString('base64')

      return { success: true, wavBase64 }
    } catch (e) {
      return { success: false, error: String(e) }
    }
  }

  // Get voice as data URL
  async getVoiceDataUrl(hexData: string): Promise<string | null> {
    const result = await this.decodeVoice(hexData)
    if (!result.success) return null

    if (result.amrHex) {
      // Custom scheme for AMR
      return `data:audio/amr;hex,${result.amrHex}`
    }

    if (!result.wavBase64) return null
    return `data:audio/wav;base64,${result.wavBase64}`
  }
}

export const voiceService = new VoiceService()
