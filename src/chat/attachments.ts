import RNFS from 'react-native-fs';
import type { ChatMessage } from './chatDocument';
const directory = () => `${RNFS.DocumentDirectoryPath}/chat-images`;
/** iOS can move the app container on update, so only a photo's file name is stable. */
export function resolveChatImages<T extends { messages: ChatMessage[] }>(
  conversation: T,
): T {
  const resolve = (url: string) => {
    const name = url.match(/^file:\/\/.*\/chat-images\/([\w-]+\.\w+)$/)?.[1];
    return name ? `file://${directory()}/${name}` : url;
  };
  return {
    ...conversation,
    messages: conversation.messages.map(message =>
      Array.isArray(message.content)
        ? {
            ...message,
            content: message.content.map(part =>
              part.type === 'image_url' && part.image_url
                ? {
                    ...part,
                    image_url: {
                      ...part.image_url,
                      url: resolve(part.image_url.url),
                    },
                  }
                : part,
            ),
          }
        : message,
    ),
  };
}
export async function saveChatImage(uri: string): Promise<string> {
  await RNFS.mkdir(directory());
  const extension =
    uri.split(/[?#]/)[0].match(/\.(png|jpe?g|webp|heic)$/i)?.[1] || 'jpg';
  const target = `${directory()}/${Date.now()}-${Math.random()
    .toString(36)
    .slice(2, 10)}.${extension}`;
  try {
    await RNFS.copyFile(
      uri.startsWith('file://') ? decodeURIComponent(uri.slice(7)) : uri,
      target,
    );
    return `file://${target}`;
  } catch (error) {
    if (await RNFS.exists(target)) await RNFS.unlink(target).catch(() => {});
    throw error;
  }
}
export async function removeChatImages(uris: string[]): Promise<void> {
  for (const uri of new Set(uris)) {
    const path = uri.startsWith('file://') ? uri.slice(7) : '';
    if (
      path.startsWith(`${directory()}/`) &&
      !path.slice(directory().length + 1).includes('/') &&
      (await RNFS.exists(path))
    )
      await RNFS.unlink(path).catch(() => {});
  }
}
