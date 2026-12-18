/**
 * The keyboard's Done toolbar has no equivalent off iOS: Android and the web draw
 * none, and there the Send bar stays above the keyboard while the system's back
 * gesture puts it away. The iOS file (`keyboard-done-bar.ios.tsx`) draws it.
 *
 * A PLATFORM FILE, NOT A `Platform.OS` BRANCH: `InputAccessoryView` is not exported
 * by react-native-web, so a top-level import of it breaks the web export (the
 * evidence build caught exactly that) even when the branch never runs.
 */
export const KeyboardDoneBar = () => null;
