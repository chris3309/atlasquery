import { hasMetadata, readPhotoMetadata, readsMetadata } from './photo-metadata.js';

const maxEdge = 1600;
const maxFileBytes = 40 * 1024 * 1024;

const photoName = file => file.name || 'Pasted image';

// An error from preparePhoto that says why: 'size' for a file over the limit, 'format' for one this browser can't decode.
function unreadable(message, reason) {
  return Object.assign(new Error(message), { reason });
}

// Why a kept photo can't be analyzed. A photo is kept without an image when it still gave metadata.
export function unreadableNote(photo) {
  return photo?.unreadable === 'size'
    ? 'This photo is over 40 MB, so it can’t be analyzed. Save a smaller copy to analyze it.'
    : 'This browser can’t open the image itself, so it can’t be analyzed. Save it as JPEG to analyze it.';
}

function readDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error('The photo could not be read.'));
    reader.readAsDataURL(blob);
  });
}

// Some systems give HEIC photos no MIME type, so the file name counts too.
export function isPhotoFile(file) {
  return Boolean(file) && (file.type.startsWith('image/') || /\.(heic|heif)$/i.test(file.name ?? ''));
}

// Re-encoding through a canvas resizes the upload and drops EXIF metadata such as GPS tags, so
// createPhotoInput reads the metadata from the original file first, in the browser.
export async function preparePhoto(file) {
  if (!isPhotoFile(file)) throw new Error('Choose an image file.');
  if (file.size > maxFileBytes) throw unreadable('Choose an image under 40 MB.', 'size');
  let bitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    throw unreadable('This browser cannot read that image. Use a JPEG, PNG, or WebP photo.', 'format');
  }
  const scale = Math.min(1, maxEdge / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const context = canvas.getContext('2d');
  context.fillStyle = '#fff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.86));
  if (!blob) throw new Error('The photo could not be prepared.');
  return { name: photoName(file), dataUrl: await readDataUrl(blob), previewUrl: URL.createObjectURL(blob) };
}

export function createPhotoInput(container, onChange, onStatus) {
  const input = container.querySelector('#photo-file');
  const drop = container.querySelector('#photo-drop');
  const preview = container.querySelector('#photo-preview');
  const thumb = container.querySelector('#photo-thumb');
  const name = container.querySelector('#photo-name');
  const remove = container.querySelector('#photo-remove');
  let photo = null;
  let version = 0;

  function show(next) {
    if (photo?.previewUrl) URL.revokeObjectURL(photo.previewUrl);
    photo = next;
    preview.hidden = !photo;
    drop.hidden = Boolean(photo);
    thumb.hidden = !photo?.previewUrl;
    if (photo) {
      if (photo.previewUrl) thumb.src = photo.previewUrl;
      else thumb.removeAttribute('src');
      name.textContent = photo.name;
    } else {
      thumb.removeAttribute('src');
      name.textContent = '';
    }
    onChange(photo);
  }

  // Metadata comes from the original file, read in the browser. A photo the browser can't decode, such
  // as HEIC in most browsers, is still kept for its GPS position and capture time, without a preview or
  // an image to analyze.
  async function attach(file) {
    const current = ++version;
    onStatus('Preparing the photo…');
    const [prepared, metadata] = await Promise.all([
      preparePhoto(file).then(value => ({ value }), error => ({ error })),
      readPhotoMetadata(file)
    ]);
    if (current !== version) {
      if (prepared.value) URL.revokeObjectURL(prepared.value.previewUrl);
      return;
    }
    const metadataRead = readsMetadata(file);
    if (prepared.value) show({ ...prepared.value, metadata, metadataRead });
    else if (hasMetadata(metadata)) {
      show({ name: photoName(file), dataUrl: null, previewUrl: null, metadata, metadataRead, unreadable: prepared.error.reason ?? 'format' });
    }
    else onStatus(prepared.error.message, true);
  }

  const imageFile = files => Array.from(files ?? []).find(isPhotoFile);
  drop.addEventListener('click', () => input.click());
  input.addEventListener('change', () => {
    const file = input.files[0];
    input.value = '';
    if (file) attach(file);
  });
  container.addEventListener('dragover', event => {
    if (!event.dataTransfer?.types.includes('Files')) return;
    event.preventDefault();
    container.classList.add('dragging');
  });
  container.addEventListener('dragleave', event => {
    if (!container.contains(event.relatedTarget)) container.classList.remove('dragging');
  });
  container.addEventListener('drop', event => {
    event.preventDefault();
    container.classList.remove('dragging');
    const file = imageFile(event.dataTransfer?.files);
    if (file) attach(file);
    else onStatus('Drop an image file.', true);
  });
  remove.addEventListener('click', () => {
    version++;
    show(null);
    drop.focus();
  });

  return {
    get: () => photo,
    pasted(event) {
      const file = imageFile(event.clipboardData?.files);
      if (!file) return false;
      event.preventDefault();
      attach(file);
      return true;
    }
  };
}
