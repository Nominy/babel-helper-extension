export const NATIVE_COMPATIBILITY_CHANGE_EVENT = 'babel-helper:native-compatibility-change';
export const NATIVE_MERGE_GAPS_ATTRIBUTE = 'data-babel-helper-native-merge-across-gaps';
export const NATIVE_FIND_REPLACE_ATTRIBUTE = 'data-babel-helper-native-find-replace';
/** Request/response events of the recovered-editor bridge (MAIN), used by Helper's popup tools. */
export const RECOVERED_EDITOR_REQUEST_EVENT = 'babel-helper-recovered-editor-request';
export const RECOVERED_EDITOR_RESPONSE_EVENT = 'babel-helper-recovered-editor-response';

/** Publishes a native compatibility switch to the recovered-editor bridge, which reconciles on the change event. */
export function setNativeCompatibilityAttribute(attribute: string, enabled: boolean): void {
  if (enabled) document.documentElement.setAttribute(attribute, 'true');
  else document.documentElement.removeAttribute(attribute);
  window.dispatchEvent(new Event(NATIVE_COMPATIBILITY_CHANGE_EVENT));
}

/** Creates or refreshes Helper's `<style id>` in the document head; a missing head installs nothing. */
export function upsertStyleElement(id: string, css: string): void {
  if (!(document.head instanceof HTMLHeadElement)) return;
  let style = document.getElementById(id);
  if (!(style instanceof HTMLStyleElement)) {
    style = document.createElement('style');
    style.id = id;
    document.head.appendChild(style);
  }
  style.textContent = css;
}
