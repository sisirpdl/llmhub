import { Platform } from 'react-native';
import RNFS from 'react-native-fs';
import RNBlobUtil from 'react-native-blob-util';
const GGUF_BASE64 = 'R0dVRg==';
let counter = 0;
/**
 * react-native-fs declares read() with pointer arguments on iOS, and React
 * Native's new architecture rejects every call to it. Copy the first bytes
 * out with blob-util there instead.
 */
async function firstBytes(path: string): Promise<string> {
  if (Platform.OS !== 'ios') return RNFS.read(path, 4, 0, 'base64');
  const header = `${
    RNFS.CachesDirectoryPath
  }/gguf-header-${Date.now()}-${++counter}`;
  try {
    await RNBlobUtil.fs.slice(path, header, 0, 4);
    return await RNFS.readFile(header, 'base64');
  } finally {
    await RNFS.unlink(header).catch(() => {});
  }
}
export async function hasGGUFHeader(path: string): Promise<boolean> {
  return (await firstBytes(path)) === GGUF_BASE64;
}
