import { Platform } from 'react-native';
import RNFS from 'react-native-fs';
import RNBlobUtil from 'react-native-blob-util';
import { hasGGUFHeader } from './ggufHeader';
jest.mock('react-native-fs', () => ({
  __esModule: true,
  default: {
    CachesDirectoryPath: '/cache',
    read: jest.fn(),
    readFile: jest.fn(),
    unlink: jest.fn().mockResolvedValue(undefined),
  },
}));
jest.mock('react-native-blob-util', () => ({
  __esModule: true,
  default: { fs: { slice: jest.fn() } },
}));
beforeEach(() => jest.clearAllMocks());
afterEach(() => jest.restoreAllMocks());
test('iOS reads the header through a temporary copy and never calls RNFS.read', async () => {
  jest.replaceProperty(Platform, 'OS', 'ios');
  (RNFS.readFile as jest.Mock).mockResolvedValueOnce('R0dVRg==');
  expect(await hasGGUFHeader('/docs/model.gguf')).toBe(true);
  const [source, copy, start, end] = (RNBlobUtil.fs.slice as jest.Mock).mock
    .calls[0];
  expect([source, start, end]).toEqual(['/docs/model.gguf', 0, 4]);
  expect(copy).toMatch(/^\/cache\//);
  expect(RNFS.unlink).toHaveBeenCalledWith(copy);
  expect(RNFS.read).not.toHaveBeenCalled();
  (RNFS.readFile as jest.Mock).mockResolvedValueOnce('PGh0bQ==');
  expect(await hasGGUFHeader('/docs/page.gguf')).toBe(false);
});
test('Android reads the header directly', async () => {
  jest.replaceProperty(Platform, 'OS', 'android');
  (RNFS.read as jest.Mock).mockResolvedValueOnce('R0dVRg==');
  expect(await hasGGUFHeader('/docs/model.gguf')).toBe(true);
  expect(RNFS.read).toHaveBeenCalledWith('/docs/model.gguf', 4, 0, 'base64');
  expect(RNBlobUtil.fs.slice).not.toHaveBeenCalled();
});
