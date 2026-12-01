import { Extension } from "@tiptap/core";

type Options = {
  /** Escape inside the editor. Return true when handled (otherwise the key behaves normally). */
  onEscape: () => boolean;
  /** Mod-Enter inside the editor. Return true when handled. */
  onAcceptAll: () => boolean;
};

/**
 * Editor-scoped shortcuts for reviewing AI suggestions. They are keymap
 * handlers of the editor (not window listeners), so they never fire while the
 * user types in the composer or any other field. The composer handles its own keys.
 */
export const AiShortcuts = Extension.create<Options>({
  name: "aiShortcuts",
  priority: 1000,
  addOptions() {
    return { onEscape: () => false, onAcceptAll: () => false };
  },
  addKeyboardShortcuts() {
    return {
      Escape: () => this.options.onEscape(),
      "Mod-Enter": () => this.options.onAcceptAll(),
    };
  },
});
