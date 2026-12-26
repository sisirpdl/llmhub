# Platform UI redesign

## Presentation

Android follows the supplied PocketPal references: near-black canvas, black top app bar, drawer navigation with local conversation history, lavender section headings, green offload action, floating catalog button, model-picker and discovery sheets, and an anchored multiline composer. iOS uses a separate shell with Chat, Models and Settings bottom tabs, large navigation titles, safe-area spacing, and padding-based keyboard avoidance. Inside the pages both platforms share one look: the same card, button, composer and segmented-filter styles. Only navigation (header, drawer, tabs, floating catalog button, chat menu) differs by platform.

Dark appearance is the first-run default; Dark, Light and Follow system are persisted locally. LLMHub keeps its name and supported catalog. Discovery browses Hugging Face GGUF repositories with Trending/Most downloaded/Browse, Text/Vision/All and phone-size filters. Local GGUF and direct HTTPS file imports are also implemented. Variants default to Likely fits: model plus selected vision projector files up to 80% of the app RAM budget, without GGUF metadata requests. All exposes larger or unknown files. A listed model is not a guarantee of engine compatibility. Voice, Pals, and benchmarking were not implemented as decorative controls.

## Shared behavior

- `AppController.tsx` owns navigation and preferences.
- `useModelController.ts` owns catalog states, downloads, verification, loading, offloading, and native lifecycle handling.
- `useChatController.ts` owns streaming, native message/context selection, retrieval context and saved conversations. Model sampling profiles are handled by `modelSettings.ts`.
- Metro resolves `AppShell.android.tsx` and `AppShell.ios.tsx` from the extensionless AppShell import.
- Existing single-chat and v2 history migrate into the v3 store with native OpenAI messages and separate UI metadata. Existing generation settings and onboarding state are preserved.
- Switching models releases the previous context before allocating another. Backgrounding during loading invalidates the result; backgrounding with a loaded model stops and releases it. A load failure offers Retry load rather than redownloading the model.
- Vision downloads use the projector's actual URL, size and checksum; total progress includes both artifacts. Startup checks both the model and projector before offering Load.

## Chat actions and settings

Settings begins with a masked Hugging Face token field, Apply/Remove controls and a token-creation link. It shares one in-memory credential with model discovery/downloads and clears on app restart.

Android's header ⋮ opens Export chat, Ask your documents, and Delete chat; Import chat is in Settings → General. iOS uses a themed action sheet with Export chat, Ask your documents, and destructive Delete chat and a themed navigation menu for Conversations, Documents, Nearby sharing, and Report an issue. Export/import uses one portable JSON chat document, with supported images embedded for transfer. See [CHAT_IMPORT_EXPORT.md](CHAT_IMPORT_EXPORT.md).

The composer uses a gallery icon for Camera/Gallery selection, a switch icon for the model picker, and a settings control. Camera/Gallery requires a loaded compatible vision model; otherwise vision setup guides downloading/loading first. “Ask your documents · N connected” occupies the chat status row. Document rows toggle green joined-link/muted broken-link connectors. The Android drawer footer shows “On device · No cloud” in local mode and explicit local Wi-Fi hosting/remote inference labels in LAN mode. Settings → Host & Connect contains separate Local Wi-Fi host/client cards, inline connection errors, masked keys, shared-details paste, and connection checks; chat status discloses remote inference and hosting pauses local chat. Settings has a horizontal, scrollable selector for General, Host & Connect, Model defaults, and About app. General is selected initially; only the selected section appears. General includes Hugging Face token controls and Appearance. About app includes device and inference details. Documents in the main navigation opens the shared PDF/Markdown/TXT library. The chat's document control selects attachments for that conversation. Latest-response passage labels include PDF page numbers and open the extracted passage; full PDF navigation and verified citations remain planned.

The current shells use custom React Native navigation. Native-stack migration, iOS collapsing large titles/swipe-back and Android new-chat FAB refinement remain planned. Native inference, persistence and validation stay shared; platform layouts/navigation use separate files.

## Run

```sh
npm ci
npm run android
# On macOS, install/update pods after native dependency changes:
cd ios
bundle exec pod install
cd ..
npm run ios
```

`react-native-svg` supplies vector icons. Other runtime dependencies include the system document picker, image picker, filesystem/checksum libraries, AsyncStorage, safe-area support and the browser-compatible GGUF parser; `package.json` is the authoritative list. No web-preview dependencies are included in the app.

## Verification

Type checking, lint and Jest cover shared chat streaming, legacy history migration, concurrent-send prevention, stopped partial output, model switching, background release, interrupted loading, projector download metadata, Android drawer navigation and iOS tabs/history. Browser presentation previews use mocked native inference and filesystem APIs and cannot certify native behavior.

Physical-device checks still required:

- Build on Android and iOS, including SVG autolinking and iOS pods.
- Check light/dark/system appearance, font scaling and screen-reader labels.
- Test composer with the keyboard open, portrait/landscape and safe-area insets.
- Download, validate, load and delete a text model; verify progress and storage recovery.
- Stream a long answer; scroll away from the bottom and use Scroll to latest.
- Open Models or Settings during generation, then return to the same chat; stopping should preserve partial output.
- Start a new chat, reopen the old chat from history, restart the app and verify both survive.
- Export/import text and image chats with Android document providers and iOS Files; cancellation must retain the current chat.
- Import PDF/Markdown/TXT documents, attach them to one chat, verify isolation from another chat, inspect page labels and cancel during import/retrieval. See [PDF_RAG.md](PDF_RAG.md).
- Check the header export action, import navigation, composer settings and About app at the end of Settings.
- Background while loading, generating and idle; return and reload.
- Verify the vision preview separately on a compatible physical device.

Do not treat a simulator or web preview as evidence that local native inference passed on a phone.


## Icons and status colors

The shared icon wrapper uses Lucide React Native with consistent 1.75-pixel outline strokes and individual icon imports. Existing icon names and touch targets are preserved. Green indicates loaded/downloaded models, connected documents or LAN sessions, and completed transfers or submissions. Red indicates errors, blocked downloads due to insufficient storage, and delete actions. File-size guidance remains neutral because it is not proof that a model can load. Links and selected navigation controls use the existing accent color.

Variant browsing reads device memory once on entry and refreshes it when the app returns to the foreground. It filters repository file sizes at 80% of the app RAM budget, with no GGUF-header requests or staged metadata updates. Only the Likely fits / All controls appear above the variants; the info icon explains the cutoff and that the filter uses file size, not measured RAM usage. Context controls do not change this size filter.


## App-owned popups

`src/ui/Popups.tsx` provides themed confirmation/information dialogs, action menus and scrollable reference-passage sheets. Models, document deletion, report-discard confirmation, vision-to-text switching and the legacy clear-chat action use these dialogs. Android's image-source chooser and iOS navigation/chat/image-source menus use themed action sheets. They follow the app appearance rather than system alert styling. Camera permissions, file selection and gallery interfaces remain native.

A popup is hosted by the visible parent sheet when one is open, otherwise by the main screen. iOS menu callbacks run after native modal dismissal so another sheet or camera can open safely. Async confirmation disables repeat taps and dismissal; rejected actions stay open with an error. Cancel/backdrop/Back does not invoke destructive callbacks. Long passages are selectable and scrollable, with a close control in the header.
