/** 설치 프로그램이 둔 HKCU\Software\<guid>의 ShortcutName을 읽고 쓴다(koffi로 advapi32). */
import koffi from 'koffi'

// HKEY_CURRENT_USER는 부호 있는 32비트 값을 포인터 크기로 늘린 상수다.
const HKEY_CURRENT_USER = 0x80000001 | 0
const RRF_RT_REG_SZ = 0x2
const REG_SZ = 1

export function shortcutName(guid: string): { read(): string | null; write(name: string): boolean } {
  const advapi = koffi.load('advapi32.dll')
  const get = advapi.func('int32 __stdcall RegGetValueW(intptr_t key, str16 subkey, str16 value, uint32 flags, void *type, _Out_ uint8_t *data, _Inout_ uint32 *size)')
  const set = advapi.func('int32 __stdcall RegSetKeyValueW(intptr_t key, str16 subkey, str16 value, uint32 type, str16 data, uint32 size)')
  const subkey = `Software\\${guid}`
  return {
    read() {
      const data = Buffer.alloc(1024)
      const size = [data.length]
      if (get(HKEY_CURRENT_USER, subkey, 'ShortcutName', RRF_RT_REG_SZ, null, data, size) !== 0) return null
      return data.toString('utf16le', 0, size[0]).replace(/\0+$/, '') || null
    },
    write: (name) => set(HKEY_CURRENT_USER, subkey, 'ShortcutName', REG_SZ, name, (name.length + 1) * 2) === 0,
  }
}
