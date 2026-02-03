import Store from 'electron-store'

interface ConfigSchema {
  dbPath: string
  decryptKey: string
  myWxid: string
  imageXorKey: number
  imageAesKey: string
}

const store = new Store<ConfigSchema>({
  defaults: {
    dbPath: '',
    decryptKey: '',
    myWxid: '',
    imageXorKey: 0,
    imageAesKey: ''
  }
})

export const configService = {
  get<K extends keyof ConfigSchema>(key: K): ConfigSchema[K] {
    return store.get(key)
  },

  set<K extends keyof ConfigSchema>(key: K, value: ConfigSchema[K]): void {
    store.set(key, value)
  },

  getAll(): ConfigSchema {
    return {
      dbPath: store.get('dbPath'),
      decryptKey: store.get('decryptKey'),
      myWxid: store.get('myWxid'),
      imageXorKey: store.get('imageXorKey'),
      imageAesKey: store.get('imageAesKey')
    }
  },

  clear(): void {
    store.clear()
  }
}
