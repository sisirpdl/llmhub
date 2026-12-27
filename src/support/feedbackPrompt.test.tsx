import React from 'react';
import Renderer from 'react-test-renderer';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Linking, Modal, Platform, TextInput } from 'react-native';
import { FeedbackSheet } from './FeedbackSheet';
import { claimFeedbackPrompt } from './feedbackPrompt';
import { useFeedbackPrompt } from './useFeedbackPrompt';
import { PopupHost } from '../ui/Popups';
import { darkColors } from '../ui/theme';
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
const mockStore = new Map<string, string>();
jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: {
    getItem: jest.fn(async key => mockStore.get(key) || null),
    setItem: jest.fn(async (key, value) => {
      mockStore.set(key, value);
    }),
    removeItem: jest.fn(async key => {
      mockStore.delete(key);
    }),
  },
}));
const DAY = 24 * 60 * 60 * 1000;
const notice = jest.fn();
let renderer: Renderer.ReactTestRenderer | undefined;
let openURL: jest.SpyInstance;
function Harness({ ready = true }: { ready?: boolean }) {
  const feedback = useFeedbackPrompt({ ready, setNotice: notice });
  return (
    <>
      <PopupHost colors={darkColors} />
      <FeedbackSheet
        visible={feedback.feedbackVisible}
        onClose={() => feedback.setFeedbackVisible(false)}
        colors={darkColors}
      />
    </>
  );
}
const platform = (OS: string) =>
  Object.defineProperty(Platform, 'OS', { configurable: true, value: OS });
const settle = () => new Promise<void>(resolve => setTimeout(resolve, 5));
const firstOpened = (daysAgo: number) =>
  claimFeedbackPrompt(Date.now() - daysAgo * DAY);
async function launch(ready = true) {
  await Renderer.act(async () => {
    renderer = Renderer.create(<Harness ready={ready} />);
    await settle();
  });
}
const popup = () => renderer!.root.findAllByType(PopupHost)[0];
const asked = () => popup().findByType(Modal).props.visible;
async function answer(label: string) {
  await Renderer.act(async () => {
    popup().findByProps({ accessibilityLabel: label }).props.onPress();
    await settle();
  });
  if (Platform.OS === 'ios')
    await Renderer.act(async () => {
      popup().findByType(Modal).props.onDismiss();
      await settle();
    });
}
const formOpen = () => renderer!.root.findByType(FeedbackSheet).props.visible;
beforeEach(() => {
  mockStore.clear();
  notice.mockClear();
  platform('android');
  openURL = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
});
afterEach(async () => {
  await Renderer.act(async () => renderer?.unmount());
  renderer = undefined;
  openURL.mockRestore();
});
test('asks from seven days after first open, twice at most with a month between', async () => {
  expect(await claimFeedbackPrompt(DAY)).toBe(false);
  expect(await claimFeedbackPrompt(8 * DAY - 1)).toBe(false);
  expect(await claimFeedbackPrompt(8 * DAY)).toBe(true);
  expect(await claimFeedbackPrompt(37 * DAY)).toBe(false);
  expect(await claimFeedbackPrompt(38 * DAY)).toBe(true);
  expect(await claimFeedbackPrompt(365 * DAY)).toBe(false);
});
test('a first launch starts the wait without asking', async () => {
  await launch();
  expect(asked()).toBe(false);
  expect(await claimFeedbackPrompt(Date.now() + 7 * DAY)).toBe(true);
});
test('stays quiet until onboarding is finished', async () => {
  await firstOpened(7);
  await launch(false);
  expect(asked()).toBe(false);
});
test('a good answer on Android opens Google Play and ends the asking', async () => {
  await firstOpened(7);
  await launch();
  expect(asked()).toBe(true);
  await answer('Good, rate it on Google Play');
  expect(openURL).toHaveBeenCalledWith('market://details?id=com.llmhub');
  expect(formOpen()).toBe(false);
  expect(await claimFeedbackPrompt(Date.now() + 365 * DAY)).toBe(false);
});
test('without the Play Store app the listing opens in a browser', async () => {
  openURL.mockRejectedValueOnce(new Error('No activity'));
  await firstOpened(7);
  await launch();
  await answer('Good, rate it on Google Play');
  expect(openURL).toHaveBeenLastCalledWith(
    'https://play.google.com/store/apps/details?id=com.llmhub',
  );
  expect(notice).not.toHaveBeenCalled();
});
test('not now opens nothing and allows a later ask', async () => {
  await firstOpened(7);
  await launch();
  await answer('Not now');
  expect(openURL).not.toHaveBeenCalled();
  expect(formOpen()).toBe(false);
  expect(await claimFeedbackPrompt(Date.now() + 31 * DAY)).toBe(true);
});
test('on iOS a good answer opens the form instead of a store', async () => {
  platform('ios');
  await firstOpened(7);
  await launch();
  await answer('Good, share what works');
  expect(openURL).not.toHaveBeenCalled();
  expect(formOpen()).toBe(true);
});
test('a bad answer opens the form, which keeps text on failure and then sends it', async () => {
  const send = jest
    .fn()
    .mockRejectedValueOnce(new Error('Network unavailable'))
    .mockImplementation(async (_url, options) => ({
      ok: true,
      json: async () => ({ id: JSON.parse(options.body).id }),
    }));
  global.fetch = send;
  await firstOpened(7);
  await launch();
  await answer('Not good, send private feedback');
  expect(formOpen()).toBe(true);
  const form = renderer!.root.findByType(FeedbackSheet);
  const press = (label: string) =>
    Renderer.act(async () => {
      form.findByProps({ label }).props.onPress();
      await settle();
    });
  expect(form.findByProps({ label: 'Send feedback' }).props.disabled).toBe(
    true,
  );
  await Renderer.act(async () =>
    form.findByType(TextInput).props.onChangeText('Too slow'),
  );
  await press('Send feedback');
  expect(form.findByType(TextInput).props.value).toBe('Too slow');
  await press('Send feedback');
  const bodies = send.mock.calls.map(call => JSON.parse(call[1].body));
  expect(bodies[1]).toEqual({
    id: bodies[0].id,
    version: 1,
    title: 'App feedback',
    description: 'Too slow',
    steps: '',
  });
  await press('Done');
  expect(formOpen()).toBe(false);
  expect(AsyncStorage.removeItem).toHaveBeenCalledWith(
    '@llmhub/pending-feedback-v1',
  );
});
