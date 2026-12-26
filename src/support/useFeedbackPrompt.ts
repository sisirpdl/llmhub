import { useEffect, useRef, useState } from 'react';
import { Platform } from 'react-native';
import { showActionMenu } from '../ui/Popups';
import {
  claimFeedbackPrompt,
  finishFeedbackPrompt,
  openPlayListing,
} from './feedbackPrompt';
// There is no App Store listing yet, so on iOS both answers open the form.
const goodAnswer = () =>
  Platform.OS === 'android'
    ? 'Good, rate it on Google Play'
    : 'Good, share what works';
const BAD_ANSWER = 'Not good, send private feedback';
/** Asks at most once per launch, when the app opens rather than over a reply. */
export function useFeedbackPrompt({
  ready,
  setNotice,
}: {
  ready: boolean;
  setNotice: (notice: string) => void;
}) {
  const [feedbackVisible, setFeedbackVisible] = useState(false);
  const checked = useRef(false);
  useEffect(() => {
    if (!ready || checked.current) return;
    checked.current = true;
    claimFeedbackPrompt()
      .then(ask => {
        if (!ask) return;
        showActionMenu(
          {
            title: 'How is LLMHub working for you?',
            options: ['Not now', goodAnswer(), BAD_ANSWER],
            cancelButtonIndex: 0,
          },
          index => {
            if (index === 0) return;
            finishFeedbackPrompt().catch(() => {});
            if (index === 1 && Platform.OS === 'android')
              openPlayListing().catch(() =>
                setNotice('Google Play could not be opened.'),
              );
            else setFeedbackVisible(true);
          },
        );
      })
      .catch(() => {
        /* Without saved state, skip asking rather than risk repeating it. */
      });
  }, [ready, setNotice]);
  return { feedbackVisible, setFeedbackVisible };
}
