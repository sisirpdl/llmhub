import RNFS from 'react-native-fs';
import {
  removeChatImages,
  resolveChatImages,
  saveChatImage,
} from './attachments';
jest.mock('react-native-fs', () => ({
  __esModule: true,
  default: {
    DocumentDirectoryPath: '/docs',
    mkdir: jest.fn().mockResolvedValue(undefined),
    copyFile: jest.fn().mockResolvedValue(undefined),
    exists: jest.fn().mockResolvedValue(true),
    unlink: jest.fn().mockResolvedValue(undefined),
  },
}));
test('copies gallery images into private storage without deleting originals', async () => {
  const saved = await saveChatImage('file:///gallery/photo.png');
  expect(saved).toMatch(/^file:\/\/\/docs\/chat-images\/.*\.png$/);
  expect(RNFS.copyFile).toHaveBeenCalledWith(
    '/gallery/photo.png',
    saved.slice(7),
  );
  expect(RNFS.unlink).not.toHaveBeenCalled();
});
test('only removes owned attachments and deduplicates shared references', async () => {
  await removeChatImages([
    'file:///gallery/photo.png',
    'file:///docs/chat-images/owned.jpg',
    'file:///docs/chat-images/owned.jpg',
  ]);
  expect(RNFS.unlink).toHaveBeenCalledTimes(1);
  expect(RNFS.unlink).toHaveBeenCalledWith('/docs/chat-images/owned.jpg');
});
test('saved chat photos resolve to the current app container', () => {
  const chat = (url: string) => ({
    messages: [
      { role: 'assistant' as const, content: 'Plain text' },
      {
        role: 'user' as const,
        content: [
          { type: 'text' as const, text: 'Look' },
          { type: 'image_url' as const, image_url: { url } },
        ],
      },
    ],
  });
  expect(
    resolveChatImages(
      chat(
        'file:///var/mobile/Containers/Data/Application/OLD/Documents/chat-images/1-a.jpg',
      ),
    ),
  ).toEqual(chat('file:///docs/chat-images/1-a.jpg'));
  for (const url of [
    'data:image/png;base64,AAAA',
    'https://example.com/chat-images/1-a.jpg',
    'file:///elsewhere/1-a.jpg',
  ])
    expect(resolveChatImages(chat(url))).toEqual(chat(url));
});
