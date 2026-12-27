import { useEffect, useRef, useState } from 'react';
import {
  Platform,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native';
import { version } from '../../package.json';
import { Button, Sheet } from '../ui/Controls';
import { showDialog } from '../ui/Popups';
import type { Colors } from '../ui/theme';
import { buildIssueReport } from './issueReport';
import {
  clearPendingIssueSubmission,
  PENDING_FEEDBACK_KEY,
  reportSubmissionConfigured,
  submitIssueReport,
} from './submitIssueReport';
// Feedback is stored with issue reports; this title tells them apart.
export const FEEDBACK_TITLE = 'App feedback';
export function FeedbackSheet({
  visible,
  onClose,
  colors,
}: {
  visible: boolean;
  onClose: () => void;
  colors: Colors;
}) {
  const [text, setText] = useState('');
  const [includeDiagnostics, setIncludeDiagnostics] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [reference, setReference] = useState('');
  const lock = useRef(false);
  useEffect(() => {
    if (!visible) return;
    setText('');
    setIncludeDiagnostics(false);
    setError('');
    setReference('');
  }, [visible]);
  async function submit() {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError('');
    try {
      const report = buildIssueReport(
        {
          title: FEEDBACK_TITLE,
          description: text,
          steps: '',
          includeDiagnostics,
        },
        {
          appVersion: version,
          platform: Platform.OS,
          osVersion: String(Platform.Version),
        },
      );
      const id = await submitIssueReport(report, PENDING_FEEDBACK_KEY);
      setText('');
      setReference(id);
      clearPendingIssueSubmission(PENDING_FEEDBACK_KEY).catch(() => {});
    } catch (e) {
      setError(
        e instanceof Error
          ? e.message
          : 'Unable to send your feedback. Please try again.',
      );
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  function close() {
    if (lock.current) return;
    if (!text.trim()) {
      onClose();
      return;
    }
    showDialog('Discard your feedback?', 'It has not been sent.', [
      { text: 'Keep editing', style: 'cancel' },
      { text: 'Discard', style: 'destructive', onPress: onClose },
    ]);
  }
  return (
    <Sheet
      visible={visible}
      title="Send private feedback"
      colors={colors}
      onClose={close}
    >
      {reference ? (
        <>
          <Text
            accessibilityLiveRegion="polite"
            style={{ color: colors.green }}
          >
            Thank you. Your feedback was sent. Reference: {reference}
          </Text>
          <Button label="Done" icon="check" colors={colors} onPress={onClose} />
        </>
      ) : (
        <>
          <Text style={{ color: colors.muted }}>
            This goes to LLMHub support and is not posted publicly. Your chats,
            documents and images are not included. Please leave out personal
            information.
          </Text>
          <TextInput
            accessibilityLabel="Your feedback"
            placeholder="What works well, and what could be better?"
            placeholderTextColor={colors.muted}
            value={text}
            onChangeText={setText}
            maxLength={4000}
            multiline
            textAlignVertical="top"
            editable={!busy}
            style={[
              styles.input,
              {
                color: colors.text,
                backgroundColor: colors.input,
                borderColor: colors.border,
              },
            ]}
          />
          <View style={styles.diagnostics}>
            <View style={styles.fill}>
              <Text style={{ color: colors.text }}>
                Include basic app details
              </Text>
              <Text style={{ color: colors.muted }}>
                LLMHub {version} · {Platform.OS} {String(Platform.Version)}
              </Text>
            </View>
            <Switch
              accessibilityLabel="Include basic app details"
              value={includeDiagnostics}
              onValueChange={setIncludeDiagnostics}
              disabled={busy}
              trackColor={{ true: colors.accent }}
            />
          </View>
          {error ? (
            <Text
              accessibilityLiveRegion="polite"
              style={{ color: colors.danger }}
            >
              {error}
            </Text>
          ) : null}
          <Button
            label={busy ? 'Sending…' : 'Send feedback'}
            icon="send"
            colors={colors}
            onPress={submit}
            disabled={busy || !text.trim() || !reportSubmissionConfigured()}
          />
        </>
      )}
    </Sheet>
  );
}
const styles = StyleSheet.create({
  input: {
    minHeight: 140,
    padding: 14,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    fontSize: 16,
  },
  diagnostics: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  fill: { flex: 1 },
});
