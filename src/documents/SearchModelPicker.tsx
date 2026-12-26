import { Pressable, StyleSheet, Text, View } from 'react-native';
import { showDialog } from '../ui/Popups';
import { IconButton } from '../ui/Controls';
import type { Colors } from '../ui/theme';
import { SEARCH_MODELS, type SearchModel } from './searchModels';
import type { SemanticSearch } from './useSemanticSearch';

const megabytes = (bytes: number) => `${Math.round(bytes / 1_000_000)} MB`;

export function SearchModelPicker({
  search,
  colors,
  disabled = false,
}: {
  search: SemanticSearch;
  colors: Colors;
  disabled?: boolean;
}) {
  const locked = disabled || Boolean(search.download);
  function confirmDelete(model: SearchModel) {
    showDialog(
      'Delete search model?',
      `${model.name} (${megabytes(
        model.byteSize,
      )}) and its document index will be deleted. Your documents stay, and word search keeps working.`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete',
          style: 'destructive',
          onPress: () => search.uninstall(model.id),
        },
      ],
    );
  }
  function status(model: SearchModel) {
    if (search.download?.id === model.id)
      return `Downloading ${search.download.percent}%`;
    if (search.installed.includes(model.id))
      return `${model.detail} · Downloaded`;
    return `${model.detail} · ${megabytes(model.byteSize)} download`;
  }
  function option(
    name: string,
    detail: string,
    checked: boolean,
    onPress: () => void,
    model?: SearchModel,
  ) {
    return (
      <View key={name} style={[styles.row, { borderColor: colors.border }]}>
        <Pressable
          accessibilityRole="radio"
          accessibilityLabel={`${name}, ${detail}`}
          accessibilityState={{ checked, disabled: locked }}
          disabled={locked}
          onPress={onPress}
          style={styles.option}
        >
          <View
            style={[
              styles.radio,
              { borderColor: checked ? colors.accent : colors.muted },
            ]}
          >
            {checked ? (
              <View style={[styles.dot, { backgroundColor: colors.accent }]} />
            ) : null}
          </View>
          <View style={styles.label}>
            <Text style={{ color: colors.text }}>{name}</Text>
            <Text style={[styles.meta, { color: colors.muted }]}>{detail}</Text>
          </View>
        </Pressable>
        {model && search.installed.includes(model.id) ? (
          <IconButton
            name="trash"
            label={`Delete ${model.name} search model`}
            colors={colors}
            disabled={locked}
            onPress={() => confirmDelete(model)}
          />
        ) : null}
      </View>
    );
  }
  return (
    <View style={styles.container} accessibilityRole="radiogroup">
      <Text
        accessibilityRole="header"
        style={[styles.title, { color: colors.accent }]}
      >
        Search by meaning
      </Text>
      <Text style={[styles.description, { color: colors.muted }]}>
        Find passages that say the same thing in different words. This needs a
        small extra download and runs on this device.
      </Text>
      {option('Word search only', 'No download', !search.selected, () =>
        search.choose(null),
      )}
      {SEARCH_MODELS.map(model =>
        option(
          model.name,
          status(model),
          search.selected === model.id,
          () =>
            search.installed.includes(model.id)
              ? search.choose(model.id)
              : search.install(model.id),
          model,
        ),
      )}
      {search.indexing ? (
        <Text
          accessibilityLiveRegion="polite"
          style={[styles.description, { color: colors.muted }]}
        >
          Preparing documents: {search.indexing.done} of {search.indexing.total}{' '}
          passages. Word search works in the meantime.
        </Text>
      ) : null}
      {search.error ? (
        <Text accessibilityLiveRegion="polite" style={{ color: colors.danger }}>
          {search.error}
        </Text>
      ) : null}
    </View>
  );
}
const styles = StyleSheet.create({
  container: { gap: 12, marginTop: 24 },
  title: { fontSize: 16, fontWeight: '600' },
  description: { fontSize: 14, lineHeight: 21 },
  row: {
    alignItems: 'center',
    borderBottomWidth: StyleSheet.hairlineWidth,
    flexDirection: 'row',
  },
  option: {
    alignItems: 'center',
    flex: 1,
    flexDirection: 'row',
    gap: 12,
    minHeight: 56,
    paddingVertical: 8,
  },
  radio: {
    alignItems: 'center',
    borderRadius: 11,
    borderWidth: 2,
    height: 22,
    justifyContent: 'center',
    width: 22,
  },
  dot: { borderRadius: 5, height: 10, width: 10 },
  label: { flex: 1, gap: 3 },
  meta: { fontSize: 12 },
});
