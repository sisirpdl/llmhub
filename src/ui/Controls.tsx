import { PopupHost } from './Popups';
import type { ReactNode } from 'react';
import {
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Icon, type IconName } from './Icon';
import type { Colors } from './theme';
export function IconButton({
  name,
  label,
  onPress,
  colors,
  color,
  disabled = false,
}: {
  name: IconName;
  label: string;
  onPress: () => void;
  colors: Colors;
  color?: string;
  disabled?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={disabled}
      onPress={onPress}
      android_ripple={{ color: colors.border, borderless: true }}
      style={({ pressed }) => [
        s.iconButton,
        pressed && Platform.OS === 'ios' && s.pressed,
        disabled && s.disabled,
      ]}
    >
      <Icon
        name={name}
        color={color || (name === 'trash' ? colors.danger : colors.text)}
      />
    </Pressable>
  );
}
export function Button({
  label,
  icon,
  onPress,
  colors,
  disabled = false,
  green = false,
  destructive = false,
  secondary = false,
}: {
  label: string;
  icon?: IconName;
  onPress: () => void;
  colors: Colors;
  disabled?: boolean;
  green?: boolean;
  destructive?: boolean;
  secondary?: boolean;
}) {
  const foreground = destructive
    ? colors.danger
    : green
    ? colors.green
    : secondary
    ? colors.accent
    : colors.onPrimary;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      android_ripple={{ color: colors.border }}
      style={({ pressed }) => [
        s.button,
        {
          backgroundColor: destructive
            ? colors.dangerSurface
            : green
            ? colors.greenSurface
            : secondary
            ? colors.elevated
            : colors.primary,
          borderColor: destructive
            ? colors.danger
            : green
            ? colors.green
            : secondary
            ? colors.border
            : colors.primary,
        },
        pressed && Platform.OS === 'ios' && s.pressed,
        disabled && s.disabled,
      ]}
    >
      {icon ? <Icon name={icon} color={foreground} size={20} /> : null}
      <Text style={[s.buttonText, { color: foreground }]}>{label}</Text>
    </Pressable>
  );
}
export function Sheet({
  visible,
  onClose,
  title,
  colors,
  children,
  scroll = true,
  onShow,
  onDismiss,
}: {
  visible: boolean;
  onClose: () => void;
  title: string;
  colors: Colors;
  children: ReactNode;
  scroll?: boolean;
  onShow?: () => void;
  onDismiss?: () => void;
}) {
  const insets = useSafeAreaInsets();
  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      onRequestClose={onClose}
      onShow={onShow}
      onDismiss={onDismiss}
      statusBarTranslucent
    >
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        style={[s.modal, { backgroundColor: colors.scrim }]}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Close ${title}`}
          onPress={onClose}
          style={s.backdrop}
        />
        <View
          accessibilityViewIsModal
          style={[
            s.sheet,
            {
              backgroundColor: colors.surface,
              paddingBottom: Math.max(insets.bottom, 16),
            },
          ]}
        >
          <View style={[s.handle, { backgroundColor: colors.muted }]} />
          <View style={s.sheetHeader}>
            <Text
              accessibilityRole="header"
              style={[s.sheetTitle, { color: colors.text }]}
            >
              {title}
            </Text>
            <IconButton
              name="close"
              label={`Close ${title}`}
              onPress={onClose}
              colors={colors}
            />
          </View>
          <PopupHost colors={colors} active={visible} priority={1} />
          {scroll ? (
            <ScrollView
              keyboardShouldPersistTaps="handled"
              contentContainerStyle={s.sheetContent}
            >
              {children}
            </ScrollView>
          ) : (
            <View style={[s.sheetContent, s.shrink]}>{children}</View>
          )}
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}
export const s = StyleSheet.create({
  iconButton: {
    width: 48,
    height: 48,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 24,
  },
  disabled: { opacity: 0.4 },
  pressed: { opacity: 0.6 },
  button: {
    minHeight: 48,
    borderRadius: Platform.OS === 'ios' ? 14 : 18,
    borderWidth: 1,
    flexDirection: 'row',
    gap: 10,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
  buttonText: {
    fontSize: 16,
    fontWeight: '600',
    flexShrink: 1,
    textAlign: 'center',
  },
  modal: { flex: 1, justifyContent: 'flex-end' },
  backdrop: { flex: 1 },
  sheet: {
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    maxHeight: '90%',
  },
  handle: {
    height: 4,
    width: 32,
    borderRadius: 3,
    alignSelf: 'center',
    marginTop: 12,
  },
  sheetHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingLeft: 20,
    paddingRight: 8,
    paddingVertical: 12,
  },
  sheetTitle: { fontSize: 20, fontWeight: '600', flexShrink: 1 },
  shrink: { flexShrink: 1 },
  sheetContent: { paddingHorizontal: 20, paddingBottom: 16, gap: 16 },
});
