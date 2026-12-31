// A file dropped on a part of the page that doesn't take files makes the browser open the file in place of
// the app, which loses the whole workspace (issue #70: missing the photo box by a few pixels). The guard
// cancels such drops at the document. Targets that take files, such as the photo box, cancel the event
// themselves first, and the guard leaves those alone. Dragging text (into the query editor, say) is not a
// file drag and is not touched.

export function isFileDrag(dataTransfer) {
  return Array.from(dataTransfer?.types ?? []).includes('Files');
}

// A file input takes a dropped file natively, so a drop on one is left to the browser.
const takesFiles = target => target?.tagName === 'INPUT' && target.type === 'file';

// `onMiss(event)` runs for a file drop that nothing took, after the browser's default is cancelled.
export function guardFileDrops(target, onMiss = () => {}) {
  target.addEventListener('dragover', event => {
    if (event.defaultPrevented || takesFiles(event.target) || !isFileDrag(event.dataTransfer)) return;
    // Cancelling dragover lets the drop event fire, so the drop itself can be cancelled and explained. (A
    // dropEffect of 'none' would show a no-entry cursor but skip the drop event, and with it the note.)
    event.preventDefault();
  });
  target.addEventListener('drop', event => {
    if (event.defaultPrevented || takesFiles(event.target) || !isFileDrag(event.dataTransfer)) return;
    event.preventDefault();
    onMiss(event);
  });
}
