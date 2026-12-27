import AsyncStorage from '@react-native-async-storage/async-storage';
import { Linking } from 'react-native';
const PROMPT_KEY = '@llmhub/feedback-prompt-v1';
const DAY_MS = 24 * 60 * 60 * 1000;
const WAIT_AFTER_FIRST_OPEN_MS = 7 * DAY_MS;
const MAX_ASKS = 2;
const ASK_AGAIN_AFTER_MS = 30 * DAY_MS;
// The published listing, also when running a preview build with another id.
const PLAY_PACKAGE = 'com.llmhub';
type PromptState = {
  firstOpenedAt: number;
  asks: number;
  lastAskedAt: number;
  done: boolean;
};
async function readState(): Promise<PromptState> {
  const initial = { firstOpenedAt: 0, asks: 0, lastAskedAt: 0, done: false };
  const saved = await AsyncStorage.getItem(PROMPT_KEY);
  try {
    return saved ? { ...initial, ...JSON.parse(saved) } : initial;
  } catch {
    return initial;
  }
}
const writeState = (state: PromptState) =>
  AsyncStorage.setItem(PROMPT_KEY, JSON.stringify(state));
/**
 * Call when the app opens. The first call starts the seven-day wait. An ask is
 * recorded before it is shown, so a crash cannot make it repeat.
 */
export async function claimFeedbackPrompt(now = Date.now()): Promise<boolean> {
  const state = await readState();
  if (!state.firstOpenedAt) {
    await writeState({ ...state, firstOpenedAt: now });
    return false;
  }
  if (
    state.done ||
    now - state.firstOpenedAt < WAIT_AFTER_FIRST_OPEN_MS ||
    state.asks >= MAX_ASKS ||
    (state.asks > 0 && now - state.lastAskedAt < ASK_AGAIN_AFTER_MS)
  )
    return false;
  await writeState({ ...state, asks: state.asks + 1, lastAskedAt: now });
  return true;
}
export async function finishFeedbackPrompt() {
  await writeState({ ...(await readState()), done: true });
}
export async function openPlayListing() {
  try {
    await Linking.openURL(`market://details?id=${PLAY_PACKAGE}`);
  } catch {
    await Linking.openURL(
      `https://play.google.com/store/apps/details?id=${PLAY_PACKAGE}`,
    );
  }
}
